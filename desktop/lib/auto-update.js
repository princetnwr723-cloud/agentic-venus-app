"use strict";
// App updates (Prince 29 Dec automatic + 30 Dec Settings button):
// checks GitHub Releases on start and every 4 hours, downloads in the
// background, installs on quit — AND the Settings "Check for update"
// button can check / download / restart-and-install on demand, because
// automatic alone was not reaching Prince. Status is pushed to the
// window so the button shows Checking / Downloading % / Restart.
function setupAutoUpdate(app, log, send) {
  const state = { status: "idle", version: null, percent: null, current: null };
  try { state.current = app && app.getVersion ? app.getVersion() : null; } catch {}
  const emit = () => { try { send && send({ ...state }); } catch {} };
  const set = (patch) => { Object.assign(state, patch); emit(); };
  const dead = (status) => ({
    state: () => ({ ...state, status }),
    check: async () => ({ ...state, status }),
    install: () => ({ ok: false, status }),
  });

  if (!app || !app.isPackaged) return dead("dev");
  let autoUpdater;
  try {
    ({ autoUpdater } = require("electron-updater"));
  } catch (e) {
    log("auto-update unavailable: " + (e && e.message));
    return dead("unavailable");
  }
  try {
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.allowDowngrade = false;
    autoUpdater.on("checking-for-update", () => { log("auto-update: checking"); set({ status: "checking", percent: null }); });
    autoUpdater.on("update-available", (info) => {
      log("auto-update: available " + (info && info.version));
      set({ status: "downloading", version: (info && info.version) || null, percent: 0 });
    });
    autoUpdater.on("update-not-available", () => { log("auto-update: up to date"); set({ status: "uptodate", version: null, percent: null }); });
    autoUpdater.on("download-progress", (p) => {
      set({ status: "downloading", percent: Math.max(0, Math.min(100, Math.round((p && p.percent) || 0))) });
    });
    autoUpdater.on("update-downloaded", (info) => {
      log("auto-update: downloaded " + (info && info.version) + " — installs on quit");
      set({ status: "ready", version: (info && info.version) || state.version, percent: 100 });
    });
    autoUpdater.on("error", (e) => {
      log("auto-update error: " + String(e && e.message || e).slice(0, 300));
      set({ status: "error", percent: null });
    });
    const check = async () => {
      if (state.status === "downloading" || state.status === "ready") return { ...state };
      try {
        set({ status: "checking", percent: null });
        await autoUpdater.checkForUpdates();
      } catch (e) {
        log("auto-update check failed: " + (e && e.message));
        set({ status: "error", percent: null });
      }
      return { ...state };
    };
    const install = () => {
      if (state.status !== "ready") return { ok: false, status: state.status };
      setImmediate(() => { try { autoUpdater.quitAndInstall(false, true); } catch (e) { log("quitAndInstall failed: " + (e && e.message)); } });
      return { ok: true };
    };
    setTimeout(() => { void check(); }, 15000);
    setInterval(() => { void check(); }, 4 * 60 * 60 * 1000);
    return { state: () => ({ ...state }), check, install };
  } catch (e) {
    log("auto-update setup failed: " + (e && e.message));
    return dead("unavailable");
  }
}
module.exports = { setupAutoUpdate };
