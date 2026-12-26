# Download video/music

A clean, responsive website to download videos and music in **full quality and maximum FPS** — **MP4, MP3, MOV, PNG, JPG** — from **480p to 4K (and beyond)**, **30 → 120 FPS when the source supports it**. Works on **all platforms** (Windows, macOS, Linux, Android, iOS) through any modern browser, and can be installed as a PWA.

## What's in this repo

| Path | Purpose |
| --- | --- |
| `index.html`, `styles.css`, `app.js`, `config.js` | Static frontend — deploy directly to GitHub Pages |
| `manifest.json`, `icon.svg` | PWA support (install on phone/desktop) |
| `backend/server.py` | Optional Python API using `yt-dlp` + `ffmpeg` for 1000+ sites |
| `backend/Dockerfile`, `render.yaml` | One-click free backend hosting |
| `sw.js` | Offline shell cache for PWA |

## Working app in one command (no licence, no API key, no cloud account)

Install `yt-dlp` and `ffmpeg`, then run:

```bash
pip install -r backend/requirements.txt
python3 backend/server.py
```

Open **http://localhost:8000** → paste a link → choose quality & FPS (or hit **⚡ Quick MAX download**) → done. The same server hosts the website **and** the download engine, so everything works immediately with zero configuration. On a phone with Termux, open `http://<phone-ip>:8000` from any browser on the same Wi-Fi.

## Publish the website on GitHub Pages

1. Create a GitHub repository and upload all files from this folder (including `.nojekyll`).
2. Go to **Settings → Pages → Build and deployment → Source: Deploy from a branch**, choose `main` and `/ (root)`, then **Save**.
3. Your site will be live at `https://<username>.github.io/<repo>/` within a minute.

GitHub Pages is static-only, so for platform links (YouTube, TikTok, …) the published site needs a backend — either run `python3 backend/server.py` locally and set **Settings → Backend API URL** to `http://localhost:8000` (or deploy `backend/` free on Render / Hugging Face). Direct media links (`.mp4`, `.mp3`, `.mov`, `.png`, `.jpg`, …) work on the static site with no backend.

## Unlock all platforms (YouTube, TikTok, Instagram, X, SoundCloud, 1000+ sites)

Browsers cannot download cross-origin streaming video on their own, so the site connects to a small backend you control. Pick one free option:

### Option A — Render (Docker, free tier)
1. Push this repo to GitHub.
2. On [render.com](https://render.com) → **New + Web Service → Build from Git repo** → select the repo.
3. Render detects `backend/render.yaml` automatically (or set Dockerfile path `backend/Dockerfile`, Docker context `./backend`).
4. Once live, copy your service URL (e.g. `https://download-video-music.onrender.com`).
5. Open the website → **Settings → Backend API URL** → paste it → **Save**.

### Option B — Hugging Face Space (Docker, free GPU-free CPU)
1. Create a new **Space** with **Docker** SDK on [huggingface.co/spaces](https://huggingface.co/spaces).
2. Upload `backend/server.py`, `backend/requirements.txt`, `backend/Dockerfile`, and `backend/HF-SPACE-README.md` (renamed to `README.md`).
3. Paste the Space URL into the website's **Settings → Backend API URL**.

### Option C — Run locally
```bash
cd backend
python -m venv .venv
source .venv/bin/activate        # Windows: .venv\Scripts\activate
pip install -r requirements.txt
# install ffmpeg: apt install ffmpeg / brew install ffmpeg / pkg install ffmpeg
python3 server.py
```
Then set **Backend API URL** to `http://localhost:8000` in the website settings (or edit `config.js` to hardcode your public API URL before publishing).

## Features

- **Full quality, max FPS by default:** picks the highest resolution (up to 4K/8K) and highest frame rate (30/60/120 FPS) the source actually provides — never fake upscaling.
- **Quality ladder:** 240p, 360p, 480p, 720p, 1080p, 1440p, 2160p (4K), 4320p (8K) · 24 / 30 / 60 / 120 FPS (if supported).
- **5 outputs:** `MP4` (H.264/AAC-compatible remux), `MOV` (QuickTime), `MP3` (320 kbps), `PNG` / `JPG` (highest-res cover art).
- **Exact stream picker:** expand *Advanced* to choose any individual video/audio stream.
- **Live progress:** download %, speed, ETA, and cancel button.
- **Paste / drag & drop** links, clipboard button, keyboard-friendly, mobile-first responsive UI.
- **CORS-enabled API**, configurable endpoint saved per-browser in `localStorage`.

## API reference

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/api/health` | Health check (`ok`, `ffmpeg`) |
| `POST` | `/api/probe` | `{ "url": "..." }` → metadata, thumbnails, sorted streams, best pick |
| `POST` | `/api/download` | `{ "url", "ext", "quality", "fps", "format_id" }` → `{ "id" }` |
| `GET` | `/api/status/{id}` | Progress, speed, ETA, status (`queued`/`downloading`/`processing`/`done`/`error`) |
| `GET` | `/api/file/{id}` | Serves the finished file with `Content-Disposition: attachment` |
| `DELETE` | `/api/jobs/{id}` | Cancel a job and delete temporary files |

## Legal notice

Use this tool only for content you own or have permission to download. Respect copyright laws and the Terms of Service of each platform. This project does not host or distribute any media.

## License

MIT — see [LICENSE](LICENSE).
