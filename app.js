/* Download video/music — frontend application */
(() => {
  "use strict";

  const CFG = window.APP_CONFIG || {};
  const LS_KEY = "dvm_api_base";
  const DEMO_URLS = {
    youtube: "https://www.youtube.com/watch?v=aqz-KE-bpKQ",
    tiktok: "https://www.tiktok.com/@tiktok/video/7106594312292450350",
    instagram: "https://www.instagram.com/reel/CxAiA1sOGqP/",
    soundcloud: "https://soundcloud.com/odesza/say-my-name",
    direct: "https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4"
  };
  const DIRECT_EXT = /\.(mp4|m4v|mov|webm|mkv|mp3|m4a|aac|wav|ogg|opus|png|jpe?g|webp|gif)(\?.*)?(#.*)?$/i;

  const $ = (id) => document.getElementById(id);
  const el = {
    urlForm: $("urlForm"), urlInput: $("urlInput"), analyzeBtn: $("analyzeBtn"),
    apiBadge: $("apiBadge"), dropZone: $("dropZone"), resultCard: $("resultCard"),
    thumb: $("thumb"), duration: $("duration"), sourceTag: $("sourceTag"),
    mediaTitle: $("mediaTitle"), mediaUploader: $("mediaUploader"), metaPills: $("metaPills"),
    formatTabs: $("formatTabs"), videoControls: $("videoControls"), qualitySelect: $("qualitySelect"),
    fpsSelect: $("fpsSelect"), audioInfo: $("audioInfo"), imageInfo: $("imageInfo"),
    advancedBox: $("advancedBox"), streamList: $("streamList"),
    progressWrap: $("progressWrap"), progressText: $("progressText"), progressPct: $("progressPct"),
    progressBar: $("progressBar"), progressSub: $("progressSub"),
    downloadBtn: $("downloadBtn"), downloadBtnText: $("downloadBtnText"),
    cancelBtn: $("cancelBtn"), refreshBtn: $("refreshBtn"),
    settingsModal: $("settingsModal"), settingsBtn: $("settingsBtn"), openSettingsBtn: $("openSettingsBtn"),
    closeSettingsBtn: $("closeSettingsBtn"), settingsForm: $("settingsForm"),
    apiInput: $("apiInput"), testApiBtn: $("testApiBtn"), clearApiBtn: $("clearApiBtn"), testResult: $("testResult"),
    connectCard: $("connectCard"), connectText: $("connectText"), toast: $("toast")
  };

  const state = {
    apiBase: (localStorage.getItem(LS_KEY) ?? CFG.apiBase ?? "").replace(/\/+$/, ""),
    directOnly: localStorage.getItem("dvm_direct_only") === "1",
    engineOnline: false,
    url: "",
    info: null,        // probe result from backend
    direct: false,     // direct-link mode
    ext: "mp4",
    formatId: null,    // exact stream override
    busy: false,
    jobId: null,
    pollTimer: null,
    abort: null
  };

  /* ---------- helpers ---------- */
  function toast(msg, type = "") {
    el.toast.textContent = msg;
    el.toast.className = "toast show " + type;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.toast.classList.remove("show"), 3800);
  }
  function esc(s) {
    return String(s ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]));
  }
  function apiUrl(path) { return state.apiBase + path; }
  function hasApi() { return Boolean(state.apiBase); }

  function formatBytes(n) {
    if (!n || !isFinite(n)) return "—";
    const u = ["B", "KB", "MB", "GB", "TB"];
    let i = 0; while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return `${n.toFixed(n >= 100 || i === 0 ? 0 : 1)} ${u[i]}`;
  }
  function formatDuration(sec) {
    if (!sec || !isFinite(sec)) return "";
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = Math.floor(sec % 60);
    return h ? `${h}:${String(m).padStart(2,"0")}:${String(s).padStart(2,"0")}`
             : `${m}:${String(s).padStart(2,"0")}`;
  }
  function hostOf(url) {
    try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return "link"; }
  }
  function fileBase(url) {
    try { return decodeURIComponent(new URL(url).pathname.split("/").pop() || "download"); }
    catch { return "download"; }
  }
  function normalizeUrl(raw) {
    const v = raw.trim();
    if (!/^https?:\/\//i.test(v)) throw new Error("Please paste a full http:// or https:// link.");
    const u = new URL(v);
    if (!["http:", "https:"].includes(u.protocol)) throw new Error("Only http and https links are supported.");
    return u.href;
  }

  async function fetchJson(path, options = {}) {
    const controller = new AbortController();
    state.abort = controller;
    const timer = setTimeout(() => controller.abort(), CFG.requestTimeoutMs || 60000);
    try {
      const res = await fetch(apiUrl(path), { ...options, signal: controller.signal });
      const text = await res.text();
      let data;
      try { data = JSON.parse(text); } catch { throw new Error(`Server returned: ${text.slice(0, 160)}`); }
      if (!res.ok) throw new Error(data.detail || data.error || `Request failed (${res.status})`);
      return data;
    } catch (err) {
      if (err.name === "AbortError") throw new Error("Request timed out. Check your backend URL.");
      if (err instanceof TypeError) throw new Error("Cannot reach the backend. Open Settings and check the API URL.");
      throw err;
    } finally {
      clearTimeout(timer);
      state.abort = null;
    }
  }

  /* ---------- backend status ---------- */
  async function checkApi() {
    const stored = state.apiBase;
    const bases = [];
    if (hasApi()) bases.push(stored);
    if (!state.directOnly && !bases.includes("")) bases.push("");
    if (!bases.length) {
      state.engineOnline = false;
      el.apiBadge.className = "badge-live offline";
      el.apiBadge.querySelector("span").textContent = "Direct links";
      el.connectCard.classList.remove("hidden");
      return false;
    }
    el.apiBadge.querySelector("span").textContent = "Connecting…";
    for (const base of bases) {
      state.apiBase = base;
      try {
        const d = await fetch(apiUrl("/api/health"));
        if (d.ok) {
          state.engineOnline = true;
          el.apiBadge.className = "badge-live online";
          el.apiBadge.querySelector("span").textContent = "Engine online";
          el.connectCard.classList.add("hidden");
          return true;
        }
      } catch {}
    }
    state.apiBase = stored;
    state.engineOnline = false;
    el.apiBadge.className = "badge-live offline";
    el.apiBadge.querySelector("span").textContent = state.directOnly ? "Direct links" : "Engine offline";
    el.connectCard.classList.remove("hidden");
    return false;
  }

  /* ---------- analyze ---------- */
  async function analyze(rawUrl, autoDownload = false) {
    let url;
    try { url = normalizeUrl(rawUrl); } catch (e) { toast(e.message, "error"); return; }
    state.url = url;
    state.formatId = null;
    stopPolling();
    el.resultCard.classList.add("hidden");
    setBusy(true);
    el.analyzeBtn.querySelector(".btn-label").textContent = "Analyzing…";

    try {
      if (state.engineOnline) {
        try {
          state.info = await fetchJson("/api/probe", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ url })
          });
          state.direct = false;
          renderInfo(state.info);
          el.resultCard.classList.remove("hidden");
          el.resultCard.scrollIntoView({ behavior: "smooth", block: "nearest" });
          if (autoDownload) {
            selectFormat("mp4");
            el.qualitySelect.value = "best";
            el.fpsSelect.value = "max";
            startDownload();
          }
          return;
        } catch (err) {
          // If backend fails on an obvious direct media link, still offer direct mode.
          if (!DIRECT_EXT.test(url)) throw err;
          toast("Backend unavailable — using direct link mode.", "");
        }
      }
      // Direct-link mode (no backend needed)
      if (!DIRECT_EXT.test(url)) {
        throw new Error("A backend is required for this platform. Click 'Set API URL' to connect the included engine.");
      }
      state.direct = true;
      state.info = null;
      renderDirect(url);
      el.resultCard.classList.remove("hidden");
      el.resultCard.scrollIntoView({ behavior: "smooth", block: "nearest" });
    } catch (err) {
      toast(err.message || "Could not analyze this link.", "error");
    } finally {
      setBusy(false);
      el.analyzeBtn.querySelector(".btn-label").textContent = "Analyze";
    }
  }

  function renderDirect(url) {
    const name = fileBase(url);
    const ext = (name.match(/\.([a-z0-9]+)$/i) || [,"mp4"])[1].toLowerCase();
    el.sourceTag.textContent = hostOf(url) + " · direct file";
    el.mediaTitle.textContent = name;
    el.mediaUploader.textContent = "Direct media link — original file, no re-encoding";
    el.thumb.removeAttribute("src");
    el.thumb.style.display = "none";
    if (["png","jpg","jpeg","webp","gif"].includes(ext)) {
      el.thumb.src = url; el.thumb.style.display = "block";
    }
    el.duration.textContent = "";
    el.metaPills.innerHTML = `<span class="pill accent">Original file</span><span class="pill">${esc(ext.toUpperCase())}</span>`;
    el.streamList.innerHTML = `<div class="info-note">Direct files are downloaded at their original quality from the source server.</div>`;
    const allowed = ["mp4", "mp3", "mov", "png", "jpg"];
    document.querySelectorAll(".fmt-tab").forEach(b => b.classList.toggle("hidden", !allowed.includes(b.dataset.ext)));
    selectFormat(ext === "jpeg" ? "jpg" : ext);
    updateDownloadLabel();
  }

  function renderInfo(info) {
    document.querySelectorAll(".fmt-tab").forEach(b => b.classList.remove("hidden"));
    el.thumb.style.display = "block";
    if (info.thumbnail) el.thumb.src = info.thumbnail;
    else el.thumb.removeAttribute("src");
    el.duration.textContent = formatDuration(info.duration);
    el.sourceTag.textContent = (info.extractor || hostOf(state.url)) + (info.is_playlist ? " · playlist" : "");
    el.mediaTitle.textContent = (info.title || "Untitled").slice(0, CFG.maxTitleLength || 120);
    el.mediaUploader.textContent = info.uploader || info.channel || "";
    const best = info.best || {};
    const pills = [];
    if (best.height) pills.push(`<span class="pill accent">${best.height}p${best.fps ? " · " + Math.round(best.fps) + " FPS" : ""}</span>`);
    if (best.vcodec && best.vcodec !== "none") pills.push(`<span class="pill">${esc(best.vcodec)}</span>`);
    if (best.acodec && best.acodec !== "none") pills.push(`<span class="pill">${esc(best.acodec)}</span>`);
    if (best.filesize || best.filesize_approx) pills.push(`<span class="pill">~${formatBytes(best.filesize || best.filesize_approx)}</span>`);
    if (info.audio_best && info.audio_best.acodec) pills.push(`<span class="pill">Audio: ${esc(info.audio_best.acodec)}</span>`);
    el.metaPills.innerHTML = pills.join("");
    renderStreams(info.formats || []);
    selectFormat(state.ext);
    updateDownloadLabel();
  }

  function renderStreams(formats) {
    const max = state.info && state.info.best && state.info.best.format_id;
    const rows = formats.slice(0, 80).map(f => {
      const label = f.vcodec !== "none" && f.vcodec
        ? `${f.height ? f.height + "p" : "video"}${f.fps ? " · " + Math.round(f.fps) + "fps" : ""} · ${f.ext.toUpperCase()} · ${f.vcodec}${f.acodec && f.acodec !== "none" ? "+" + f.acodec : ""}`
        : `Audio · ${f.acodec || f.ext} · ${f.abr ? Math.round(f.abr) + "kbps" : ""} · ${f.ext.toUpperCase()}`;
      const size = (f.filesize || f.filesize_approx) ? formatBytes(f.filesize || f.filesize_approx) : "";
      return `<button type="button" class="stream-row ${f.format_id === state.formatId ? "selected" : ""}" data-fid="${esc(f.format_id)}">
        <span class="s-tag">${f.format_id === max ? "BEST" : (f.acodec === "none" ? "VIDEO" : f.vcodec === "none" ? "AUDIO" : "AV")}</span>
        <span class="s-desc">${esc(label)}</span>
        <span class="s-size">${esc(size)}</span></button>`;
    }).join("");
    el.streamList.innerHTML = rows || `<div class="muted">No individual streams reported; auto-selection will be used.</div>`;
    el.streamList.querySelectorAll(".stream-row").forEach(btn => btn.addEventListener("click", () => {
      state.formatId = state.formatId === btn.dataset.fid ? null : btn.dataset.fid;
      el.streamList.querySelectorAll(".stream-row").forEach(x => x.classList.toggle("selected", x.dataset.fid === state.formatId));
      updateDownloadLabel();
    }));
  }

  function selectFormat(ext) {
    state.ext = ext;
    document.querySelectorAll(".fmt-tab").forEach(b => {
      const on = b.dataset.ext === ext;
      b.classList.toggle("active", on);
      b.setAttribute("aria-selected", String(on));
    });
    const isVideo = ext === "mp4" || ext === "mov";
    const isAudio = ext === "mp3";
    const isImage = ext === "png" || ext === "jpg";
    el.videoControls.classList.toggle("hidden", !isVideo);
    el.audioInfo.classList.toggle("hidden", !isAudio);
    el.imageInfo.classList.toggle("hidden", !isImage);
    el.advancedBox.classList.toggle("hidden", isImage || state.direct);
    updateDownloadLabel();
  }

  function updateDownloadLabel() {
    const ext = state.ext.toUpperCase();
    if (ext === "PNG" || ext === "JPG") el.downloadBtnText.textContent = `Download ${ext} Cover`;
    else if (ext === "MP3") el.downloadBtnText.textContent = "Download MP3 · 320 kbps";
    else {
      const q = el.qualitySelect.options[el.qualitySelect.selectedIndex].text;
      const f = el.fpsSelect.options[el.fpsSelect.selectedIndex].text;
      const tag = state.formatId ? `Stream ${state.formatId}` : (q.startsWith("MAX") ? "Full Quality" : q.split(" · ")[0]);
      el.downloadBtnText.textContent = `Download ${ext} · ${tag} · ${f.startsWith("MAX") ? "Max FPS" : f.split(" ")[0]}`;
    }
  }

  /* ---------- download ---------- */
  function setBusy(b) {
    state.busy = b;
    el.downloadBtn.disabled = b;
    el.analyzeBtn.disabled = b;
    el.cancelBtn.classList.toggle("hidden", !b);
    el.refreshBtn.classList.toggle("hidden", b);
  }
  function stopPolling() {
    if (state.pollTimer) clearTimeout(state.pollTimer);
    state.pollTimer = null;
    state.jobId = null;
  }

  async function startDownload() {
    if (state.busy || !state.url) return;
    el.progressWrap.classList.remove("hidden");
    el.progressBar.style.width = "5%";
    el.progressPct.textContent = "0%";
    el.progressText.textContent = "Preparing…";
    el.progressSub.textContent = "";
    setBusy(true);

    try {
      if (state.direct) {
        await directDownload();
        return;
      }
      const payload = {
        url: state.url,
        ext: state.ext,
        quality: el.qualitySelect.value,
        fps: el.fpsSelect.value,
        format_id: state.formatId
      };
      const job = await fetchJson("/api/download", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      state.jobId = job.id;
      el.progressText.textContent = "Downloading & processing…";
      pollStatus(job.id);
    } catch (err) {
      fail(err.message || "Download failed.");
    }
  }

  async function pollStatus(id) {
    if (state.jobId !== id) return;
    try {
      const s = await fetchJson(`/api/status/${encodeURIComponent(id)}`);
      const pct = Math.max(2, Math.min(100, Math.round(s.progress || 0)));
      el.progressBar.style.width = pct + "%";
      el.progressPct.textContent = pct + "%";
      el.progressText.textContent = s.status === "done" ? "Ready — saving file…" : (s.stage || s.status || "Working…");
      const bits = [];
      if (s.speed) bits.push(formatBytes(s.speed) + "/s");
      if (s.eta != null && isFinite(s.eta)) bits.push("ETA " + formatDuration(s.eta));
      if (s.downloaded && s.total) bits.push(formatBytes(s.downloaded) + " / " + formatBytes(s.total));
      el.progressSub.textContent = bits.join("  ·  ");

      if (s.status === "done") {
        const fileUrl = apiUrl(`/api/file/${encodeURIComponent(id)}`);
        el.progressText.textContent = "Done — download started";
        el.progressSub.innerHTML = `If it didn't start automatically, <a href="${esc(fileUrl)}" style="color:#7c6cff;font-weight:700">click here to save the file</a>.`;
        triggerDownload(fileUrl);
        setBusy(false);
        stopPolling();
        toast("Download ready!", "success");
        return;
      }
      if (s.status === "error") { fail(s.error || "Processing failed."); return; }
      if (!s.status || s.status === "queued" || s.status === "downloading" || s.status === "processing") {
        state.pollTimer = setTimeout(() => pollStatus(id), CFG.pollIntervalMs || 1200);
        return;
      }
      fail("Unexpected job status: " + s.status);
    } catch (err) {
      fail(err.message || "Lost connection to backend.");
    }
  }

  function fail(msg) {
    stopPolling();
    setBusy(false);
    el.progressText.textContent = "Failed";
    el.progressPct.textContent = "";
    el.progressBar.style.width = "0%";
    el.progressSub.textContent = msg;
    toast(msg, "error");
  }

  async function cancelJob() {
    if (state.jobId) {
      try { await fetchJson(`/api/jobs/${encodeURIComponent(state.jobId)}`, { method: "DELETE" }); } catch {}
    }
    if (state.abort) state.abort.abort();
    stopPolling();
    setBusy(false);
    el.progressText.textContent = "Cancelled";
    el.progressSub.textContent = "";
    toast("Cancelled.");
  }

  function triggerDownload(url) {
    const a = document.createElement("a");
    a.href = url;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  async function directDownload() {
    const url = state.url;
    const base = fileBase(url).replace(/\.[^.]+$/, "") || "download";
    const sourceExt = (fileBase(url).match(/\.([a-z0-9]+)$/i) || [,"mp4"])[1].toLowerCase();
    const ext = state.ext;
    el.progressText.textContent = "Fetching original file…";
    el.progressBar.style.width = "30%";

    // Same-format direct download via blob when CORS allows, else plain link.
    const same = (ext === sourceExt) || (ext === "jpg" && sourceExt === "jpeg");
    if (same || ["mp4","mp3","mov","png","jpg"].includes(ext)) {
      try {
        const res = await fetch(url, { mode: "cors" });
        if (!res.ok) throw new Error("HTTP " + res.status);
        const blob = await res.blob();
        let out = blob;
        if (!same && ["png","jpg"].includes(ext) && ["png","jpg","jpeg","webp","gif"].includes(sourceExt)) {
          out = await convertImage(blob, ext);
        }
        const obj = URL.createObjectURL(out);
        triggerDownload(obj);
        setTimeout(() => URL.revokeObjectURL(obj), 60000);
        el.progressBar.style.width = "100%";
        el.progressPct.textContent = "100%";
        el.progressText.textContent = "Done — download started";
        el.progressSub.textContent = formatBytes(out.size) + " · original quality";
        toast("Download ready!", "success");
        setBusy(false);
        return;
      } catch {
        // CORS-blocked: hand off to the browser (server's Content-Disposition applies).
        triggerDownload(url);
        el.progressBar.style.width = "100%";
        el.progressPct.textContent = "100%";
        el.progressText.textContent = "Opened direct link";
        el.progressSub.textContent = "Your browser is saving the original file.";
        setBusy(false);
        return;
      }
    }
    fail("Cannot convert this direct file without a backend.");
  }

  function convertImage(blob, ext) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      const tmp = URL.createObjectURL(blob);
      img.onload = () => {
        const c = document.createElement("canvas");
        c.width = img.naturalWidth; c.height = img.naturalHeight;
        c.getContext("2d").drawImage(img, 0, 0);
        URL.revokeObjectURL(tmp);
        c.toBlob(b => b ? resolve(b) : reject(new Error("Conversion failed")), "image/" + (ext === "jpg" ? "jpeg" : "png"));
      };
      img.onerror = () => { URL.revokeObjectURL(tmp); reject(new Error("Image load failed")); };
      img.src = tmp;
    });
  }

  /* ---------- settings ---------- */
  function openSettings() {
    el.apiInput.value = state.apiBase;
    el.testResult.textContent = "";
    el.settingsModal.showModal();
  }
  function saveApi() {
    state.apiBase = el.apiInput.value.trim().replace(/\/+$/, "");
    localStorage.setItem(LS_KEY, state.apiBase);
    state.directOnly = !state.apiBase;
    localStorage.setItem("dvm_direct_only", state.directOnly ? "1" : "0");
    el.settingsModal.close();
    checkApi();
    toast(state.apiBase ? "Backend URL saved." : "Direct-link mode enabled.");
  }

  /* ---------- events ---------- */
  el.urlForm.addEventListener("submit", e => { e.preventDefault(); analyze(el.urlInput.value); });
  el.downloadBtn.addEventListener("click", startDownload);
  el.cancelBtn.addEventListener("click", cancelJob);
  el.refreshBtn.addEventListener("click", () => {
    el.resultCard.classList.add("hidden");
    el.progressWrap.classList.add("hidden");
    el.urlInput.value = "";
    el.urlInput.focus();
  });
  el.formatTabs.addEventListener("click", e => {
    const tab = e.target.closest(".fmt-tab");
    if (tab) selectFormat(tab.dataset.ext);
  });
  el.qualitySelect.addEventListener("change", updateDownloadLabel);
  el.fpsSelect.addEventListener("change", updateDownloadLabel);

  document.querySelectorAll("[data-demo]").forEach(b => b.addEventListener("click", () => {
    el.urlInput.value = DEMO_URLS[b.dataset.demo];
    el.urlInput.focus();
  }));
  $("quickMaxBtn").addEventListener("click", () => {
    if (!state.busy) analyze(el.urlInput.value, true);
  });
  $("pasteBtn").addEventListener("click", async () => {
    try { el.urlInput.value = await navigator.clipboard.readText(); toast("Pasted from clipboard."); }
    catch { toast("Clipboard unavailable — paste manually (Ctrl/Cmd + V).", "error"); }
  });

  ["dragenter", "dragover"].forEach(ev => el.dropZone.addEventListener(ev, e => {
    e.preventDefault(); el.dropZone.classList.add("dragover");
  }));
  ["dragleave", "drop"].forEach(ev => el.dropZone.addEventListener(ev, e => {
    e.preventDefault(); el.dropZone.classList.remove("dragover");
    if (ev === "drop" && e.dataTransfer.files.length) {
      const f = e.dataTransfer.files[0];
      if (f.type.startsWith("text")) f.text().then(t => { el.urlInput.value = t.trim(); analyze(t); });
    }
  }));

  el.settingsBtn.addEventListener("click", openSettings);
  el.openSettingsBtn.addEventListener("click", openSettings);
  el.closeSettingsBtn.addEventListener("click", () => el.settingsModal.close());
  el.settingsForm.addEventListener("submit", e => { e.preventDefault(); saveApi(); });
  el.clearApiBtn.addEventListener("click", () => { el.apiInput.value = ""; saveApi(); });
  el.testApiBtn.addEventListener("click", async () => {
    const prev = state.apiBase;
    const prevDirect = state.directOnly;
    state.apiBase = el.apiInput.value.trim().replace(/\/+$/, "");
    state.directOnly = false;
    el.testResult.textContent = "Testing…";
    const ok = await checkApi();
    el.testResult.textContent = ok ? "✓ Backend is online and ready." : "✗ Could not reach /api/health. Check the URL and CORS.";
    state.apiBase = prev;
    state.directOnly = prevDirect;
    checkApi();
  });

  checkApi();

  if ("serviceWorker" in navigator && /^https?:$/.test(location.protocol)) {
    window.addEventListener("load", () => navigator.serviceWorker.register("./sw.js").catch(() => {}));
  }
})();
