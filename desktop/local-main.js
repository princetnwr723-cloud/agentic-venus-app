"use strict";
// Separate AgenticVenus app (Mac / Windows / Linux).
// UI is the exact main repo UI, bundled inside the app. It runs on a
// local-only server (127.0.0.1) inside the app process tree.
// The website is never opened.
const { app, BrowserWindow, Tray, Menu, shell, nativeImage, ipcMain } = require("electron");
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
    try { const r = await fetch(ORIGIN + "/login"); if (r.ok) return true; } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

// The preload bridge promises these channels to the page. Every one must
// answer — a missing handler makes the button throw a raw IPC error.
// Features that live in the full desktop main (Venus Dive pill, ChatGPT
// loopback sign-in, local coding agents) answer honestly here instead.
function registerBridge() {
  ipcMain.on("venus:localKey", (e) => { e.returnValue = null; });
  ipcMain.handle("venus:takeLoginToken", () => null);
  ipcMain.handle("venus:startLogin", () => ({ ok: false, error: "Use the sign-in buttons on this screen — they open right here in the app." }));
  ipcMain.handle("venus:chatgptSignIn", () => ({ ok: false, fallback: true, error: "ChatGPT sign-in is not available in this build yet. Use an API key, or sign in on the website." }));
  ipcMain.handle("venus:chatgptCancel", () => ({ ok: true }));
  ipcMain.handle("venus:openAgents", () => ({ ok: false, error: "Local coding agents are not available in this build yet." }));
  ipcMain.handle("venus:startDive", () => ({ ok: false, error: "Venus Dive is not available in this build yet. It comes with the next desktop update." }));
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
  // Login card first: signed out it stays here, signed in the login screen
  // itself moves to the Main chat. (Not ?app=1 — that flag means the bundled
  // phone app and would route to .html files this server does not have.
  // NativeBridge keeps the PC app off the landing page after sign-out too.)
  void win.loadURL(ORIGIN + "/app-login");
}
app.whenReady().then(async () => {
  registerBridge();
  startLocalServer();
  const ready = await waitReady();
  openMain();
  if (!ready && win && !win.isDestroyed()) {
    // Never a black screen: if the bundled server did not come up, say so
    // plainly and offer one retry that restarts it.
    const page = "<body style='margin:0;font-family:system-ui;background:#0e0e0e;color:#f2f2f5;display:grid;place-items:center;min-height:100vh'><div style='text-align:center;max-width:360px;padding:24px'><p style='font-size:16px;font-weight:600'>AgenticVenus could not start.</p><p style='font-size:13px;opacity:.75'>Your chats and work are safe. Press retry — if it keeps happening, reinstall the app.</p><button onclick='location.href=\"" + ORIGIN + "/app-login\"' style='margin-top:12px;border:0;border-radius:999px;padding:8px 20px;font-size:14px;font-weight:600;background:#e8c15a;color:#000;cursor:pointer'>Retry</button></div></body>";
    void win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(page));
  }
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
