"use strict";
// Automatic updates (Prince, 29 Dec): the app updates itself — no
// installer button, no manual download ever again after the first
// updater build is installed once. Checks GitHub Releases on start and
// every 4 hours, downloads in the background, installs on quit.
function setupAutoUpdate(app, log) {
  if (!app || !app.isPackaged) return false;
  let autoUpdater;
  try {
    ({ autoUpdater } = require("electron-updater"));
  } catch (e) {
    log("auto-update unavailable: " + (e && e.message));
    return false;
  }
  try {
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.allowDowngrade = false;
    autoUpdater.on("checking-for-update", () => log("auto-update: checking"));
    autoUpdater.on("update-available", (info) =>
      log("auto-update: available " + (info && info.version)));
    autoUpdater.on("update-not-available", () => log("auto-update: up to date"));
    autoUpdater.on("update-downloaded", (info) =>
      log("auto-update: downloaded " + (info && info.version) + " — installs on quit"));
    autoUpdater.on("error", (e) =>
      log("auto-update error: " + String(e && e.message || e).slice(0, 300)));
    const check = () => {
      try {
        const p = autoUpdater.checkForUpdates();
        if (p && p.catch) p.catch((e) => log("auto-update check failed: " + (e && e.message)));
      } catch (e) {
        log("auto-update check failed: " + (e && e.message));
      }
    };
    setTimeout(check, 15000);
    setInterval(check, 4 * 60 * 60 * 1000);
    return true;
  } catch (e) {
    log("auto-update setup failed: " + (e && e.message));
    return false;
  }
}
module.exports = { setupAutoUpdate };
