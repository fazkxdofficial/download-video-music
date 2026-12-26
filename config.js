/**
 * Download video/music — frontend configuration
 *
 * Set `apiBase` to your deployed backend URL (with no trailing slash),
 * for example: "https://download-video-music.onrender.com"
 *
 * Leave it as "" to run in Direct-Link mode (works for direct .mp4/.mp3/.mov/.png/.jpg URLs)
 * and let visitors connect their own backend in Settings.
 */
window.APP_CONFIG = {
  appName: "Download video/music",
  apiBase: "",
  requestTimeoutMs: 60000,
  pollIntervalMs: 1200,
  maxTitleLength: 120
};
