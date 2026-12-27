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
const { app, BrowserWindow, Tray, Menu, shell, nativeImage, ipcMain, screen } = require("electron");
const path = require("path");
const fs = require("fs");
const net = require("net");
const http = require("http");
const { spawn } = require("child_process");

let win = null, tray = null, server = null, quitting = false;
// Old Windows GPU drivers black-screen Electron when a second window (the
// Google sign-in popup) opens, then the whole app vanishes to the desktop
// (Prince's video, 27 Dec night). Software rendering is plenty for chat.
try { app.disableHardwareAcceleration(); } catch {}
// A stray error in the main process must never take the app down with it.
process.on("uncaughtException", (e) => { try { log("uncaught: " + (e && e.stack || e)); } catch {} });
process.on("unhandledRejection", (e) => { try { log("unhandled rejection: " + (e && e.stack || e)); } catch {} });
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
        // localhost, never 127.0.0.1: Firebase Auth only allows sign-in
        // popups from authorized domains. "localhost" is authorized by
        // default; "127.0.0.1" is not, so Continue with Google opened a
        // popup that closed at once and login never finished (Prince's
        // video, 27 Dec). The server still binds 127.0.0.1 only.
        origin = `http://localhost:${port}`;
        log(`server ready at ${origin} (attempt ${attempt})`);
        if (win && !win.isDestroyed()) void win.loadURL(origin + "/app-login?app=1");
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
// The window must fit the screen it opens on. A fixed 1440x900 window on a
// 1366x768 laptop (worse at 125%/150% Windows scaling, where the work area
// is ~1093x614 or ~910x512) hangs off both edges and the layout looks cut.
// So: never bigger than the work area, centred inside it, and maximised
// when the screen is smaller than the ideal size.
function windowBounds(workArea) {
  const width = Math.min(1440, workArea.width);
  const height = Math.min(900, workArea.height);
  return {
    width,
    height,
    x: workArea.x + Math.round((workArea.width - width) / 2),
    y: workArea.y + Math.round((workArea.height - height) / 2),
    maximize: workArea.width < 1440 || workArea.height < 900,
  };
}
function openMain() {
  if (win && !win.isDestroyed()) { win.show(); win.focus(); return; }
  let bounds = { width: 1280, height: 800, maximize: false };
  try { bounds = windowBounds(screen.getPrimaryDisplay().workArea); } catch {}
  win = new BrowserWindow({
    width: bounds.width, height: bounds.height, x: bounds.x, y: bounds.y,
    minWidth: 380, minHeight: 480,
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
    if ((origin && url.startsWith(origin)) || AUTH_POPUP.test(url)) {
      // Sign-in popup: a real window that fits the screen, centred on the
      // app, so the account chooser is never cut or lost behind it.
      let wa = { width: 1024, height: 768 };
      try { wa = screen.getPrimaryDisplay().workArea; } catch {}
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          width: Math.min(520, wa.width),
          height: Math.min(680, wa.height),
          autoHideMenuBar: true,
          title: "Sign in — AgenticVenus",
          backgroundColor: "#ffffff",
          // No parent: a child tied to the main window can take the whole
          // app down with it when Google closes it. Independent window,
          // closing it only ever returns focus to the login screen.
          webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
        },
      };
    }
    if (/^https:\/\//i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  // Google refuses sign-in from an Electron user-agent; present as Chrome.
  // The popup window needs the same treatment or Google closes it.
  const chromeUA = (contents) => {
    // A clean Chrome identity: stripping only "Electron/x" left the app
    // name in the UA, which Google treats as an embedded webview and
    // refuses/closes (disallowed_useragent).
    try {
      const v = process.versions.chrome || "131.0.0.0";
      const os = process.platform === "win32" ? "Windows NT 10.0; Win64; x64"
        : process.platform === "darwin" ? "Macintosh; Intel Mac OS X 10_15_7" : "X11; Linux x86_64";
      contents.setUserAgent(`Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${v} Safari/537.36`);
    } catch {}
  };
  chromeUA(win.webContents);
  win.webContents.on("did-create-window", (child) => {
    chromeUA(child.webContents);
    try { child.center(); child.focus(); } catch {}
    // Popup dies, is cancelled or finishes: login screen comes back to
    // the front, app stays open. Never the desktop.
    child.on("closed", () => { log("sign-in popup closed"); if (win && !win.isDestroyed()) { win.show(); win.focus(); } });
    child.webContents.on("render-process-gone", (_e, d) => {
      log(`sign-in popup renderer gone: ${d && d.reason}`);
      try { if (!child.isDestroyed()) child.close(); } catch {}
      if (win && !win.isDestroyed()) { win.show(); win.focus(); }
    });
    child.webContents.setWindowOpenHandler(({ url }) => {
      if (AUTH_POPUP.test(url) || (origin && url.startsWith(origin))) return { action: "allow" };
      if (/^https:\/\//i.test(url)) void shell.openExternal(url);
      return { action: "deny" };
    });
  });
  win.webContents.on("will-navigate", (e, url) => {
    // Auth pages may also load in this window (redirect fallback when a
    // popup is blocked); Firebase brings the window back to our origin.
    if (!(origin && url.startsWith(origin)) && !url.startsWith("file://") && !AUTH_POPUP.test(url)) {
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
  // Renderer crash/GPU death: reload the login screen, never vanish.
  win.webContents.on("render-process-gone", (_e, d) => {
    log(`main renderer gone: ${d && d.reason}`);
    if (quitting) return;
    setTimeout(() => {
      if (!win || win.isDestroyed()) { openMain(); void boot(); return; }
      win.show();
      if (origin) void win.loadURL(origin + "/app-login?app=1").catch(() => boot());
      else void boot();
    }, 400);
  });
  win.on("unresponsive", () => log("main window unresponsive"));
  if (bounds.maximize) win.maximize();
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
app.on("child-process-gone", (_e, d) => log(`child process gone: ${d && d.type} ${d && d.reason}`));
app.on("window-all-closed", () => {
  // Never quit silently to the desktop. Only the tray Quit (quitting)
  // closes the app; anything else brings the login screen back.
  if (quitting) return;
  log("all windows closed without quit — reopening");
  openMain();
  if (!origin) void boot();
});
