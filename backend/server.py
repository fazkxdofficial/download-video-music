"""
Download video/music — backend engine
Zero web-framework dependencies: Python stdlib HTTP server + yt-dlp + ffmpeg.

Start locally:
    python3 server.py
    # or: HOST=0.0.0.0 PORT=8000 python3 server.py
"""

from __future__ import annotations

import concurrent.futures
import json
import mimetypes
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
import urllib.parse
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.request import Request, urlopen

from yt_dlp import YoutubeDL
from yt_dlp.utils import DownloadError

APP_TITLE = "Download video/music API"
ROOT = Path(__file__).resolve().parent.parent  # project root (website files)
HOST = os.getenv("HOST", "0.0.0.0")
PORT = int(os.getenv("PORT", "8000"))
JOBS_DIR = Path(os.getenv("JOBS_DIR", str(Path(tempfile.gettempdir()) / "dvm_jobs")))
JOB_TTL = int(os.getenv("JOB_TTL", "1800"))  # 30 minutes
MAX_URL_LEN = 4096
MAX_BODY = 16384
USER_AGENT = "Mozilla/5.0 (compatible; DownloadVideoMusic/1.0)"
VIDEO_EXTS = {"mp4", "mov"}
IMAGE_EXTS = {"png", "jpg"}
ALLOWED_EXTS = VIDEO_EXTS | IMAGE_EXTS | {"mp3"}
MEDIA_TYPES = {
    "mp4": "video/mp4", "mov": "video/quicktime", "mp3": "audio/mpeg",
    "png": "image/png", "jpg": "image/jpeg",
}

JOBS_DIR.mkdir(parents=True, exist_ok=True)
jobs: dict[str, dict[str, Any]] = {}
lock = threading.Lock()
executor = concurrent.futures.ThreadPoolExecutor(max_workers=int(os.getenv("WORKERS", "4")))


# ----------------------------- yt-dlp helpers -----------------------------

def validate_url(raw: Any) -> str:
    if not isinstance(raw, str):
        raise ValueError("URL must be a string.")
    url = raw.strip()
    if len(url) < 8 or len(url) > MAX_URL_LEN:
        raise ValueError("Invalid URL length.")
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ValueError("Only http:// and https:// links are supported.")
    return url


def ydl_options(**extra: Any) -> dict[str, Any]:
    opts: dict[str, Any] = {
        "quiet": True,
        "no_warnings": True,
        "noprogress": True,
        "noplaylist": True,
        "skip_download": True,
        "http_header": {"User-Agent": USER_AGENT},
        "socket_timeout": 20,
        "retries": 2,
    }
    opts.update(extra)
    return opts


def fmt_dict(f: dict[str, Any]) -> dict[str, Any]:
    return {
        "format_id": str(f.get("format_id") or ""),
        "ext": f.get("ext") or "",
        "height": f.get("height"),
        "width": f.get("width"),
        "fps": f.get("fps"),
        "vcodec": f.get("vcodec") or "none",
        "acodec": f.get("acodec") or "none",
        "abr": f.get("abr"),
        "vbr": f.get("vbr"),
        "tbr": f.get("tbr"),
        "filesize": f.get("filesize"),
        "filesize_approx": f.get("filesize_approx"),
        "protocol": f.get("protocol"),
        "format_note": f.get("format_note"),
        "dynamic_range": f.get("dynamic_range"),
    }


def format_key(f: dict[str, Any]) -> tuple:
    return (
        f.get("height") or 0,
        f.get("fps") or 0,
        f.get("tbr") or 0,
        f.get("abr") or 0,
    )


def pick_video(formats: list[dict[str, Any]], max_height: int | None, max_fps: int | None) -> dict[str, Any] | None:
    vids = [f for f in formats if f["vcodec"] != "none" and f["height"]]
    if not vids:
        # Generic/direct media links often don't advertise codec or resolution.
        return max(formats, key=format_key) if formats else None
    if max_height:
        capped = [f for f in vids if f["height"] <= max_height]
        if capped:
            vids = capped
    if max_fps:
        capped = [f for f in vids if (f["fps"] or 0) <= max_fps + 0.01]
        if capped:
            vids = capped
    return max(vids, key=format_key)


def pick_audio(formats: list[dict[str, Any]]) -> dict[str, Any] | None:
    auds = [f for f in formats if f["acodec"] != "none" and f["vcodec"] == "none"]
    if not auds:
        auds = [f for f in formats if f["acodec"] != "none"]
    if auds:
        return max(
            auds,
            key=lambda f: (
                f.get("abr") or 0,
                0 if "drc" in f["format_id"].lower() else 1,
                f.get("tbr") or 0,
            ),
        )
    # Direct media links may not advertise audio streams; let ffmpeg extract from the file.
    return max(formats, key=format_key) if formats else None


def extract(url: str) -> dict[str, Any]:
    try:
        with YoutubeDL(ydl_options()) as ydl:
            info = ydl.extract_info(url, download=False)
    except DownloadError as e:
        raise RuntimeError(f"Could not read this link: {str(e).splitlines()[-1][:300]}")
    if not info:
        raise RuntimeError("No media found at this link.")
    if info.get("_type") == "playlist":
        entries = [e for e in (info.get("entries") or []) if e]
        if not entries:
            raise RuntimeError("This playlist has no available videos.")
        info = entries[0]
    return info


def thumb_of(info: dict[str, Any]) -> str | None:
    thumbs = info.get("thumbnails") or []
    if thumbs:
        best = max(thumbs, key=lambda t: (t.get("width") or 0) * (t.get("height") or 0))
        if best.get("url"):
            return best["url"]
    return info.get("thumbnail")


def safe_filename(name: str, ext: str, limit: int = 110) -> str:
    name = re.sub(r"[\\/:*?\"<>|\x00-\x1f]", "_", name or "download").strip(" ._")
    name = re.sub(r"\s+", " ", name)[:limit] or "download"
    return f"{name}.{ext}"


def run_ffmpeg(args: list[str]) -> None:
    proc = subprocess.run(
        ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", *args],
        capture_output=True,
        text=True,
        timeout=1800,
    )
    if proc.returncode != 0:
        raise RuntimeError((proc.stderr or "ffmpeg failed").strip()[-400:])


def download_thumbnail(info: dict[str, Any], dest: Path, ext: str) -> None:
    url = thumb_of(info)
    if not url:
        raise RuntimeError("No cover art / thumbnail is available for this link.")
    src = dest.with_suffix(".src")
    req = Request(url, headers={"User-Agent": USER_AGENT})
    with urlopen(req, timeout=30) as r, open(src, "wb") as f:
        shutil.copyfileobj(r, f)
    try:
        run_ffmpeg(["-i", str(src), "-frames:v", "1", "-f", "image2", str(dest)])
    finally:
        src.unlink(missing_ok=True)
    if not dest.exists():
        raise RuntimeError("Could not convert the cover image.")


def normalize_video(path: Path, ext: str) -> Path:
    """Ensure final container is valid and web-friendly, preserving original quality."""
    final = path.with_name("final." + ext)
    if path.resolve() == final.resolve():
        return final
    try:
        run_ffmpeg(["-i", str(path), "-map", "0", "-c", "copy", "-movflags", "+faststart", str(final)])
        return final
    except RuntimeError:
        run_ffmpeg([
            "-i", str(path), "-map", "0",
            "-c:v", "libx264", "-crf", "18", "-preset", "veryfast",
            "-c:a", "aac", "-b:a", "320k",
            "-movflags", "+faststart", str(final),
        ])
        return final


# ----------------------------- job management -----------------------------

def job_update(job_id: str, **fields: Any) -> None:
    with lock:
        if job_id in jobs:
            jobs[job_id].update(fields)


def run_job(job_id: str, url: str, ext: str, quality: str, fps: str, format_id: str | None) -> None:
    folder = JOBS_DIR / job_id
    folder.mkdir(parents=True, exist_ok=True)
    try:
        job_update(job_id, status="processing", stage="Reading media info", progress=3)
        info = extract(url)
        title = info.get("title") or "download"
        formats = [fmt_dict(f) for f in (info.get("formats") or [])]
        formats.sort(key=format_key, reverse=True)

        if ext in IMAGE_EXTS:
            job_update(job_id, stage=f"Getting {ext.upper()} cover art", progress=40)
            final = folder / safe_filename(title, ext)
            download_thumbnail(info, final, ext)
        else:
            max_h = int(quality) if quality.isdigit() else None
            max_f = int(fps) if fps.isdigit() else None

            if format_id:
                chosen = next((f for f in formats if f["format_id"] == format_id), None)
                if not chosen:
                    raise RuntimeError("Selected stream is no longer available.")
                if ext in VIDEO_EXTS and chosen["acodec"] == "none":
                    aud = pick_audio(formats)
                    selector = f"{chosen['format_id']}+{aud['format_id']}" if aud else chosen["format_id"]
                elif ext == "mp3" and chosen["vcodec"] != "none" and chosen["acodec"] == "none":
                    aud = pick_audio(formats)
                    selector = aud["format_id"] if aud else chosen["format_id"]
                else:
                    selector = chosen["format_id"]
            elif ext == "mp3":
                aud = pick_audio(formats)
                if not aud:
                    raise RuntimeError("No audio track found for this link.")
                selector = aud["format_id"]
            else:
                vid = pick_video(formats, max_h, max_f)
                if not vid:
                    raise RuntimeError("No video stream found for this link.")
                aud = pick_audio(formats)
                selector = f"{vid['format_id']}+{aud['format_id']}" if (aud and vid["acodec"] == "none") else vid["format_id"]

            outtmpl = str(folder / "source.%(ext)s")

            def hook(d: dict[str, Any]) -> None:
                if d.get("status") == "downloading":
                    total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
                    done = d.get("downloaded_bytes") or 0
                    pct = min(94, int(done / total * 94)) if total else 25
                    job_update(
                        job_id,
                        status="downloading",
                        stage="Downloading",
                        progress=max(4, pct),
                        downloaded=done,
                        total=total,
                        speed=d.get("speed"),
                        eta=d.get("eta"),
                    )
                elif d.get("status") == "postprocessing":
                    job_update(job_id, status="processing", stage="Converting / merging", progress=96, speed=None, eta=None)

            opts = ydl_options(
                skip_download=False,
                format=selector,
                outtmpl=outtmpl,
                progress_hooks=[hook],
                merge_output_format=ext if ext in VIDEO_EXTS else None,
                postprocessors=(
                    [{"key": "FFmpegExtractAudio", "preferredcodec": "mp3", "preferredquality": "320"}]
                    if ext == "mp3" else
                    ([{"key": "FFmpegVideoConvertor", "preferedformat": ext}] if ext in VIDEO_EXTS else [])
                ),
            )
            with YoutubeDL(opts) as ydl:
                ydl.download([url])

            candidates = [p for p in folder.glob("source.*") if p.is_file() and not p.name.endswith(".part")]
            if not candidates:
                raise RuntimeError("Download finished but no file was produced.")
            produced = max(candidates, key=lambda p: p.stat().st_mtime)

            job_update(job_id, stage=f"Finalizing {ext.upper()}", progress=98)
            final = folder / safe_filename(title, ext)
            if ext in VIDEO_EXTS:
                normalized = normalize_video(produced, ext)
                if normalized != produced:
                    produced.unlink(missing_ok=True)
                if normalized != final:
                    normalized.replace(final)
            elif produced != final:
                produced.replace(final)

        if not final.exists() or final.stat().st_size == 0:
            raise RuntimeError("Output file is empty.")
        job_update(
            job_id,
            status="done",
            stage="Done",
            progress=100,
            filename=final.name,
            size=final.stat().st_size,
            speed=None,
            eta=None,
        )
    except Exception as e:
        job_update(job_id, status="error", error=str(e)[:500], speed=None, eta=None)


def cleanup_loop() -> None:
    while True:
        time.sleep(300)
        now = time.time()
        with lock:
            stale = [
                jid for jid, j in jobs.items()
                if now - j["created"] > JOB_TTL and j["status"] in ("done", "error")
            ]
            for jid in stale:
                jobs.pop(jid, None)
        for jid in stale:
            shutil.rmtree(JOBS_DIR / jid, ignore_errors=True)


threading.Thread(target=cleanup_loop, daemon=True).start()


# ----------------------------- HTTP API -----------------------------

class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "DownloadVideoMusic/1.0"

    def log_message(self, fmt: str, *args: Any) -> None:
        print(f"[{self.address_string()}] {fmt % args}")

    def _cors(self) -> None:
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Expose-Headers", "Content-Disposition, Content-Length")
        self.send_header("Cache-Control", "no-store")

    def send_json(self, code: int, obj: dict[str, Any]) -> None:
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self._cors()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def send_error_json(self, code: int, msg: str) -> None:
        self.send_json(code, {"detail": msg})

    def read_json(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length") or "0")
        if length <= 0 or length > MAX_BODY:
            raise ValueError("Invalid request body size.")
        try:
            data = json.loads(self.rfile.read(length).decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise ValueError("Invalid JSON body.")
        if not isinstance(data, dict):
            raise ValueError("JSON object expected.")
        return data

    def do_OPTIONS(self) -> None:
        self.send_response(204)
        self._cors()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def serve_static(self, raw_path: str) -> None:
        """Serve the website from the project root so one command runs the whole app."""
        path = urllib.parse.unquote(urllib.parse.urlparse(raw_path).path).lstrip("/")
        if not path or path.endswith("/"):
            path += "index.html"
        root = ROOT.resolve()
        target = (root / path).resolve()
        if not str(target).startswith(str(root) + os.sep) or not target.is_file():
            self.send_error(404, "Not found")
            return
        body = target.read_bytes()
        ctype = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript", "application/json", "image/svg+xml"):
            ctype += "; charset=utf-8"
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def do_GET(self) -> None:
        path = urllib.parse.urlparse(self.path).path
        parts = [p for p in path.split("/") if p]
        try:
            if not parts or parts[0] != "api":
                self.serve_static(path)
                return
            if parts == ["api", "health"]:
                self.send_json(200, {
                    "ok": True, "name": APP_TITLE,
                    "ffmpeg": shutil.which("ffmpeg") is not None,
                    "workers": executor._max_workers,
                })
                return
            if len(parts) == 3 and parts[:2] == ["api", "status"]:
                with lock:
                    job = jobs.get(parts[2])
                    if not job:
                        self.send_error_json(404, "Job not found or expired.")
                        return
                    self.send_json(200, {k: v for k, v in job.items() if k not in ("created", "url")})
                return
            if len(parts) == 3 and parts[:2] == ["api", "file"]:
                self.serve_file(parts[2])
                return
            self.send_error_json(404, "Not found.")
        except (BrokenPipeError, ConnectionResetError):
            pass

    def serve_file(self, job_id: str) -> None:
        with lock:
            job = jobs.get(job_id)
        if not job or job.get("status") != "done" or not job.get("filename"):
            self.send_error_json(404, "File not ready or expired.")
            return
        path = JOBS_DIR / job_id / job["filename"]
        if not path.is_file():
            self.send_error_json(404, "File expired.")
            return
        filename = job["filename"]
        ext = path.suffix.lstrip(".").lower()
        media = MEDIA_TYPES.get(ext, "application/octet-stream")
        ascii_name = re.sub(r"[^\x20-\x7e]", "_", filename).replace('"', "'")
        self.send_response(200)
        self._cors()
        self.send_header("Content-Type", media)
        self.send_header("Content-Length", str(path.stat().st_size))
        self.send_header("Content-Disposition", f"attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{urllib.parse.quote(filename)}")
        self.end_headers()
        if self.command != "HEAD":
            with open(path, "rb") as f:
                shutil.copyfileobj(f, self.wfile, 65536)

    def do_POST(self) -> None:
        path = urllib.parse.urlparse(self.path).path
        parts = [p for p in path.split("/") if p]
        try:
            body = self.read_json()
            if parts == ["api", "probe"]:
                url = validate_url(body.get("url"))
                try:
                    info = extract(url)
                except Exception as e:
                    self.send_error_json(400, str(e))
                    return
                formats = [fmt_dict(f) for f in (info.get("formats") or [])]
                formats.sort(key=format_key, reverse=True)
                self.send_json(200, {
                    "id": str(info.get("id") or ""),
                    "title": info.get("title"),
                    "uploader": info.get("uploader") or info.get("channel"),
                    "duration": info.get("duration"),
                    "thumbnail": thumb_of(info),
                    "extractor": info.get("extractor_key") or info.get("extractor"),
                    "webpage_url": info.get("webpage_url") or url,
                    "is_playlist": bool(info.get("_type") == "playlist"),
                    "formats": formats,
                    "best": pick_video(formats, None, None),
                    "audio_best": pick_audio(formats),
                })
                return
            if parts == ["api", "download"]:
                url = validate_url(body.get("url"))
                ext = str(body.get("ext") or "mp4").lower().strip()
                if ext not in ALLOWED_EXTS:
                    self.send_error_json(400, f"Unsupported output format. Use one of: {', '.join(sorted(ALLOWED_EXTS))}")
                    return
                quality = str(body.get("quality") or "best").strip()
                fps = str(body.get("fps") or "max").strip()
                if quality != "best" and not (quality.isdigit() and 144 <= int(quality) <= 4320):
                    self.send_error_json(400, "Invalid quality value.")
                    return
                if fps != "max" and not (fps.isdigit() and 12 <= int(fps) <= 240):
                    self.send_error_json(400, "Invalid FPS value.")
                    return
                format_id = body.get("format_id")
                format_id = str(format_id).strip()[:80] if format_id else None
                job_id = uuid.uuid4().hex
                with lock:
                    jobs[job_id] = {
                        "id": job_id, "status": "queued", "stage": "Queued",
                        "progress": 0, "created": time.time(),
                    }
                executor.submit(run_job, job_id, url, ext, quality, fps, format_id)
                self.send_json(200, {"id": job_id, "status": "queued"})
                return
            self.send_error_json(404, "Not found.")
        except ValueError as e:
            self.send_error_json(400, str(e))
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_DELETE(self) -> None:
        parts = [p for p in urllib.parse.urlparse(self.path).path.split("/") if p]
        if len(parts) == 3 and parts[:2] == ["api", "jobs"]:
            job_id = parts[2]
            with lock:
                jobs.pop(job_id, None)
            shutil.rmtree(JOBS_DIR / job_id, ignore_errors=True)
            self.send_json(200, {"status": "cancelled"})
        else:
            self.send_error_json(404, "Not found.")


def main() -> None:
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"Download video/music API listening on http://{HOST}:{PORT}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
