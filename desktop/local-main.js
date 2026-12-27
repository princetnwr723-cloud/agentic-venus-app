"use strict";
// Separate AgenticVenus app (Mac / Windows / Linux).
// UI is the exact main repo UI, bundled inside the app. It runs on a
// local-only server (127.0.0.1) inside the app process tree.
// The website is never opened.
//
// Start-up is built for a slow first open (Windows Defender scanning the
// bundled server can take a minute): the window opens at once with the
// logo loading screen, the server gets a free port (never a clash with an
// older copy in the tray), we wait up to 3 minutes, restart by ourselves
// if it dies, and every failure is written to a log file. Retry really
// restarts the server — it never sends the window to a dead page.
const { app, BrowserWindow, Tray, Menu, shell, nativeImage, ipcMain } = require("electron");
const path = require("path");
const fs = require("fs");
const net = require("net");
const http = require("http");
const { spawn } = require("child_process");

let win = null, tray = null, server = null, quitting = false;
let origin = null, booting = false;

function logFile() {
  try {
    const dir = path.join(app.getPath("userData"), "logs");
    fs.mkdirSync(dir, { recursive: true });
    return path.join(dir, "main.log");
  } catch { return null; }
}
function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}\n`;
  try { const f = logFile(); if (f) fs.appendFileSync(f, line); } catch {}
}
function serverDir() {
  const packaged = path.join(process.resourcesPath || "", "app-server");
  if (fs.existsSync(path.join(packaged, "server.js"))) return packaged;
  return path.join(__dirname, "..", ".next", "standalone"); // dev build
}
function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once("error", () => resolve(17321));
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}
function startLocalServer(port) {
  const dir = serverDir();
  const entry = path.join(dir, "server.js");
  if (!fs.existsSync(entry)) {
    log(`server.js missing at ${entry} — installer package incomplete`);
    return null;
  }
  log(`starting server: ${process.execPath} ${entry} port=${port}`);
  const child = spawn(process.execPath, [entry], {
    cwd: dir,
    windowsHide: true,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      NODE_ENV: "production",
      NEXT_TELEMETRY_DISABLED: "1",
      PORT: String(port),
      HOSTNAME: "127.0.0.1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (d) => log("server: " + String(d).trim().slice(0, 500)));
  child.stderr.on("data", (d) => log("server-error: " + String(d).trim().slice(0, 500)));
  child.on("error", (e) => log("server spawn error: " + e.message));
  child.on("exit", (code, signal) => log(`server exited code=${code} signal=${signal}`));
  return child;
}
function probe(port) {
  return new Promise((resolve) => {
    const req = http.get({ host: "127.0.0.1", port, path: "/app-login", timeout: 4000 }, (res) => {
      res.resume();
      resolve(res.statusCode > 0 && res.statusCode < 500);
    });
    req.on("timeout", () => { req.destroy(); resolve(false); });
    req.on("error", () => resolve(false));
  });
}
async function waitReady(port, child, timeoutMs) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (child && child.exitCode !== null) return false; // died — restart, don't wait
    if (await probe(port)) return true;
    await new Promise((r) => setTimeout(r, 700));
  }
  return false;
}
function showStart(state) {
  if (!win || win.isDestroyed()) return;
  void win.loadFile(path.join(__dirname, "renderer", "start.html"), { query: { state } });
}
async function boot() {
  if (booting) return false;
  booting = true;
  try {
    showStart("loading");
    for (let attempt = 1; attempt <= 3; attempt++) {
      try { if (server) server.kill(); } catch {}
      const port = await freePort();
      server = startLocalServer(port);
      if (!server) break;
      const ready = await waitReady(port, server, 180000);
      if (ready) {
        origin = `http://127.0.0.1:${port}`;
        log(`server ready at ${origin} (attempt ${attempt})`);
        if (win && !win.isDestroyed()) void win.loadURL(origin + "/app-login");
        return true;
      }
      log(`attempt ${attempt} did not come up`);
    }
    showStart("error");
    return false;
  } finally {
    booting = false;
  }
}

// The preload bridge promises these channels to the page. Every one must
// answer — a missing handler makes the button throw a raw IPC error.
// Features that live in the full desktop main (Venus Dive pill, ChatGPT
// loopback sign-in, local coding agents) answer honestly here instead.
function registerBridge() {
  ipcMain.on("venus:localKey", (e) => { e.returnValue = null; });
  ipcMain.handle("venus:takeLoginToken", () => null);
  ipcMain.handle("venus:retryStart", () => boot());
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
    icon: path.join(__dirname, "build", "icon.png"),
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.on("page-title-updated", (e) => e.preventDefault());
  win.on("close", (e) => { if (!quitting) { e.preventDefault(); win.hide(); } });
  // Direct Firebase login portal inside the app window (no postman, no
  // browser hand-off): Firebase's auth handler and the provider pages it
  // opens may pop up here; everything else external goes to the system browser.
  const AUTH_POPUP = /^https:\/\/([a-z0-9-]+\.firebaseapp\.com|accounts\.google\.com|appleid\.apple\.com|github\.com)\//i;
  win.webContents.setWindowOpenHandler(({ url }) => {
    if ((origin && url.startsWith(origin)) || AUTH_POPUP.test(url)) return { action: "allow" };
    if (/^https:\/\//i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  // Google refuses sign-in from an Electron user-agent; present as Chrome.
  win.webContents.setUserAgent(win.webContents.getUserAgent().replace(/\sElectron\/[\d.]+/, ""));
  win.webContents.on("will-navigate", (e, url) => {
    if (!(origin && url.startsWith(origin)) && !url.startsWith("file://")) {
      e.preventDefault();
      if (/^https:\/\//i.test(url)) void shell.openExternal(url);
    }
  });
  // Never a black screen: if our own page fails to load, start again.
  win.webContents.on("did-fail-load", (_e, code, desc, url, isMainFrame) => {
    if (!isMainFrame || code === -3) return; // -3 = aborted by a newer navigation
    log(`page failed to load code=${code} ${desc} url=${url}`);
    if (origin && url.startsWith(origin)) void boot();
  });
  showStart("loading");
}
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", openMain);
  app.whenReady().then(async () => {
    log(`AgenticVenus desktop starting, platform=${process.platform}, packaged=${app.isPackaged}`);
    registerBridge();
    openMain();
    void boot();
    try {
      const icon = nativeImage.createFromPath(path.join(__dirname, "build", "icon.png"));
      tray = new Tray(icon.resize({ width: 18, height: 18 }));
      tray.setToolTip("AgenticVenus");
      tray.setContextMenu(Menu.buildFromTemplate([
        { label: "Open AgenticVenus", click: openMain },
        { label: "Quit", click: () => { quitting = true; app.quit(); } },
      ]));
      tray.on("click", openMain);
    } catch (e) { log("tray failed: " + e.message); }
    app.on("activate", openMain);
  });
}
app.on("before-quit", () => { quitting = true; try { server && server.kill(); } catch {} });
app.on("window-all-closed", () => { if (process.platform !== "darwin") { /* tray keeps app alive */ } });
