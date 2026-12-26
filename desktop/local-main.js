"use strict";
// Separate AgenticVenus app (Mac / Windows / Linux).
// UI is the exact main repo UI, bundled inside the app. It runs on a
// local-only server (127.0.0.1) inside the app process tree.
// The website is never opened.
const { app, BrowserWindow, Tray, Menu, shell, nativeImage } = require("electron");
const path = require("path");
const fs = require("fs");
const { spawn } = require("child_process");

const PORT = 17321;
const ORIGIN = `http://127.0.0.1:${PORT}`;
let win = null, tray = null, server = null, quitting = false;

function serverDir() {
  const packaged = path.join(process.resourcesPath || "", "app-server");
  if (fs.existsSync(path.join(packaged, "server.js"))) return packaged;
  return path.join(__dirname, "..", ".next", "standalone"); // dev build
}
function startLocalServer() {
  const dir = serverDir();
  server = spawn(process.execPath, [path.join(dir, "server.js")], {
    cwd: dir,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", PORT: String(PORT), HOSTNAME: "127.0.0.1" },
    stdio: "ignore",
  });
}
async function waitReady() {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(ORIGIN + "/login"); if (r.ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
}
function openMain() {
  if (win && !win.isDestroyed()) { win.show(); win.focus(); return; }
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 800, minHeight: 560,
    title: "AgenticVenus", backgroundColor: "#0e0e0e", autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.on("page-title-updated", (e) => e.preventDefault());
  win.on("close", (e) => { if (!quitting) { e.preventDefault(); win.hide(); } });
  // Direct Firebase login portal inside the app window (no postman, no
  // browser hand-off): Firebase's auth handler and the provider pages it
  // opens may pop up here; everything else external goes to the system browser.
  const AUTH_POPUP = /^https:\/\/([a-z0-9-]+\.firebaseapp\.com|accounts\.google\.com|appleid\.apple\.com|github\.com)\//i;
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(ORIGIN) || AUTH_POPUP.test(url)) return { action: "allow" };
    if (/^https:\/\//i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  // Google refuses sign-in from an Electron user-agent; present as Chrome.
  win.webContents.setUserAgent(win.webContents.getUserAgent().replace(/\sElectron\/[\d.]+/, ""));
  win.webContents.on("will-navigate", (e, url) => {
    if (!url.startsWith(ORIGIN) && !url.startsWith("file://")) {
      e.preventDefault();
      if (/^https:\/\//i.test(url)) void shell.openExternal(url);
    }
  });
  void win.loadURL(ORIGIN + "/dashboard"); // same first screen as main app; signed out -> login card first
}
app.whenReady().then(async () => {
  startLocalServer();
  await waitReady();
  openMain();
  try {
    const icon = nativeImage.createFromPath(path.join(__dirname, "build", "icon.png"));
    tray = new Tray(icon.resize({ width: 18, height: 18 }));
    tray.setToolTip("AgenticVenus");
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: "Open AgenticVenus", click: openMain },
      { label: "Quit", click: () => { quitting = true; app.quit(); } },
    ]));
    tray.on("click", openMain);
  } catch {}
  app.on("activate", openMain);
});
app.on("before-quit", () => { quitting = true; try { server && server.kill(); } catch {} });
app.on("window-all-closed", () => { if (process.platform !== "darwin") { /* tray keeps app alive */ } });
