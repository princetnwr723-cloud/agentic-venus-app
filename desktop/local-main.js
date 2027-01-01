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
const { app, BrowserWindow, Tray, Menu, shell, nativeImage, ipcMain, screen, session, desktopCapturer, globalShortcut, systemPreferences, dialog } = require("electron");
const path = require("path");
const fs = require("fs");
const net = require("net");
const http = require("http");
const { spawn } = require("child_process");
const { setupAutoUpdate } = require("./lib/auto-update");
const { ensureWindowsShortcuts } = require("./lib/shortcuts");
const { createDive } = require("./lib/dive-main");
const { VenusHarness } = require("./lib/venus-harness");
const opencodeEngine = require("./lib/opencode-engine");

let win = null, tray = null, server = null, quitting = false, updater = null;
// Old Windows GPU drivers black-screen Electron when a second window (the
// Google sign-in popup) opens, then the whole app vanishes to the desktop
// (Prince's video, 27 Dec night). Software rendering is plenty for chat.
try { app.disableHardwareAcceleration(); } catch {}
// Firebase redirect sign-in result was lost (Prince video 28 Dec night,
// 1.0.6): the auth handler on firebaseapp.com writes the result to its
// storage, but the helper iframe inside our localhost page is
// third-party, so Chromium's storage partitioning made it read a
// different, empty partition — login returned with no result and the
// app bounced back to the login screen in a loop. Turning third-party
// storage partitioning (and partitioned cookies) off in our own app
// profile lets the handler's result reach the app. Login stays inside
// the app window; Edge/Chrome outside still never opens.
try {
  app.commandLine.appendSwitch(
    "disable-features",
    "ThirdPartyStoragePartitioning,PartitionedCookies,ThirdPartyCookiePhaseout"
  );
} catch {}
// A stray error in the main process must never take the app down with it.
process.on("uncaughtException", (e) => { try { log("uncaught: " + (e && e.stack || e)); } catch {} });
process.on("unhandledRejection", (e) => { try { log("unhandled rejection: " + (e && e.stack || e)); } catch {} });
let origin = null, booting = false;
// Reopen-loop guard (27 Dec night video): crash/reload/reopen may each
// rescue the app ONCE, then the calm start screen with Retry shows.
// Never Opening -> black -> Opening forever.
const rescueAt = { reload: 0, reopen: 0, boot: 0 };
function rescueOnce(kind, ms = 60000) {
  const now = Date.now();
  if (now - rescueAt[kind] < ms) { log(`rescue ${kind} suppressed (loop guard)`); return false; }
  rescueAt[kind] = now;
  return true;
}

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
// Venus Dive engine (overlay pill + live capture + executor). The page
// pushes its Firebase ID token + public Supabase config in memory only
// (venus:setDiveAuth); steps go to the Supabase postman, never /api.
let harness = null;
function getHarness() {
  if (!harness) {
    harness = new VenusHarness({
      stateFile: path.join(app.getPath("userData"), "venus-harness-state.json"),
      log,
    });
  }
  return harness;
}
const dive = createDive({
  BrowserWindow, screen, shell, desktopCapturer, globalShortcut, systemPreferences,
  getMainWindow: () => win, log,
  // Venus Dive on a free model (Prince 1 Jan): exact chat model, local
  // OpenCode engine, frame as a temp JPEG that is deleted right after.
  freeDiveStep: async ({ model, prompt, imageBase64, timeoutMs, signal }) => {
    const userData = app.getPath("userData");
    if (!opencodeEngine.status(userData).installed) {
      const ready = await ensureOpencodeInstalled("dive");
      if (!ready?.installed) return { ok: false, error: ready?.error || "Free models are installing automatically. Check your internet and dive again." };
    }
    const framePath = path.join(userData, "venus-dive-frame.jpg");
    try {
      if (!imageBase64) return await opencodeEngine.chat(userData, { model, prompt, timeoutMs, variant: "low", signal });
      fs.writeFileSync(framePath, Buffer.from(String(imageBase64 || ""), "base64"));
      return await opencodeEngine.chat(userData, { model, prompt, imagePath: framePath, timeoutMs, variant: "low", signal });
    } finally {
      try { fs.unlinkSync(framePath); } catch { /* frame kabhi disk par nahi rukta */ }
    }
  },
});

function serverDir() {
  const packaged = path.join(process.resourcesPath || "", "app-server");
  if (fs.existsSync(path.join(packaged, "server.js"))) return packaged;
  return path.join(__dirname, "..", ".next", "standalone"); // dev build
}
// The same port on every start: the saved login (IndexedDB / localStorage)
// belongs to the address http://localhost:<port>, so a random port signed the
// person out on every open. Another port is used only if these are all busy.
const PREFERRED_PORTS = [47831, 47832, 47833, 47834, 47835];
function tryPort(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once("error", () => resolve(0));
    s.listen(port, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}
async function freePort() {
  for (const port of PREFERRED_PORTS) {
    if (await tryPort(port)) return port;
  }
  return (await tryPort(0)) || PREFERRED_PORTS[0];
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
      try {
        if (server && server.exitCode === null) {
          // wait for the old server to let go of its port
          const gone = new Promise((r) => { server.once("exit", r); setTimeout(r, 3000); });
          server.kill();
          await gone;
        }
      } catch {}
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


// ---- sign-in inside the app window (28 Dec, Prince) ----
// System-browser login (1.0.3) looped in Edge and never finished, so it
// is gone. The in-app popup (1.0.4/1.0.5) also never finished: Google
// and Firebase sever window.opener (COOP) and Google refuses embedded
// windows, so the answer never reached the app and the 90-second
// watchdog fired (Prince's 1.0.5 photo, 28 Dec night). So sign-in is
// now a full page in this same app window (redirect): Continue with
// Google shows Google's page inside the app, then returns here signed
// in, straight to the chats. No popup, no Edge/Chrome outside, and
// the session persists in the app profile on the fixed port.
const AUTH_POPUP_HOSTS = [
  /(^|\.)firebaseapp\.com$/i,
  /(^|\.)web\.app$/i,
  // Every Google host the sign-in journey can pass through. The old
  // list had only accounts.google.com: a hop via www.google.com or
  // accounts.youtube.com was silently stopped and the sign-in sat
  // stuck until the 90-second watchdog (Prince's 1.0.5 photo).
  /(^|\.)google\.com$/i,
  /(^|\.)googleapis\.com$/i,
  /(^|\.)gstatic\.com$/i,
  /^accounts\.youtube\.com$/i,
  /^appleid\.apple\.com$/i,
  /(^|\.)github\.com$/i,
  // Composio's connect journey (backend/connect.composio.dev) may pass
  // through a child window from older renderer code: let it navigate
  // instead of silently stopping on a black blank page (29 Dec).
  /(^|\.)composio\.dev$/i,
];
function isAuthPopupUrl(url) {
  try {
    if (url === "about:blank") return true;
    const u = new URL(url);
    if (origin && u.origin === origin) return true;
    return u.protocol === "https:" && AUTH_POPUP_HOSTS.some((re) => re.test(u.hostname));
  } catch { return false; }
}

// The preload bridge promises these channels to the page. Every one must
// answer — a missing handler makes the button throw a raw IPC error.
// Venus Dive is wired for real below (lib/dive-main.js); features that
// still live only in the full desktop main (ChatGPT loopback sign-in,
// local coding agents) answer honestly here instead.

// Prince (1 Jan): "paheli baar install me bina kuch click kiya automatic
// install hona chahie." So the desktop app itself starts the OpenCode
// download on first open — no Settings visit, no Install button. It runs
// in the background beside boot(), so the window/login never wait for it.
// If the first try fails (offline etc.), it retries by itself in this
// session and again on the next app open; chat also waits on the same
// shared install promise through the engine.
let opencodeAutoInstall = null;
function ensureOpencodeInstalled(reason = "startup") {
  if (opencodeAutoInstall) return opencodeAutoInstall;
  const userData = app.getPath("userData");
  const sendProgress = (p) => {
    if (win && !win.isDestroyed()) win.webContents.send("venus:opencodeProgress", p);
  };
  opencodeAutoInstall = (async () => {
    const delays = [0, 30000, 120000];
    for (let attempt = 0; attempt < delays.length; attempt++) {
      if (delays[attempt]) await new Promise((r) => setTimeout(r, delays[attempt]));
      try {
        const before = opencodeEngine.status(userData);
        if (before.installed) {
          log(`OpenCode already installed v${before.version} (${reason})`);
          sendProgress({ phase: "ready", percent: 100, version: before.version, automatic: true });
          return { ok: true, ...before };
        }
        log(`OpenCode automatic install starting (${reason}, attempt ${attempt + 1})`);
        sendProgress({ phase: "downloading", percent: 0, automatic: true });
        const st = await opencodeEngine.install(userData, (p) => sendProgress({ ...p, automatic: true }));
        log(`OpenCode automatic install ready v${st.version}`);
        return { ok: true, ...st };
      } catch (err) {
        log(`OpenCode automatic install attempt ${attempt + 1} failed: ${err && err.message ? err.message : err}`);
        sendProgress({ phase: "retrying", percent: null, automatic: true });
      }
    }
    // Leave it uninstalled rather than blocking the app; next open (and
    // any free-model chat) starts the same automatic install again.
    sendProgress({ phase: "failed", percent: null, automatic: true });
    return { ok: false, installed: false, error: "OpenCode could not install automatically. Check your internet; it will retry by itself." };
  })().finally(() => { opencodeAutoInstall = null; });
  return opencodeAutoInstall;
}

function registerBridge() {
  ipcMain.on("venus:localKey", (e) => { e.returnValue = null; });
  ipcMain.handle("venus:takeLoginToken", () => null);
  ipcMain.handle("venus:retryStart", () => boot());
  // Connector sign-in goes to the system browser (Google refuses OAuth
  // in embedded windows, and a pre-opened blank child window pointed at
  // Composio was silently navigation-blocked into a black window —
  // Prince's 29 Dec photo). https only, own page only.
  ipcMain.handle("venus:openExternal", async (e, url) => {
    if (!win || win.isDestroyed() || e.sender !== win.webContents) return { ok: false };
    try {
      const u = new URL(String(url || ""));
      if (u.protocol !== "https:") return { ok: false };
      log("connector sign-in opened in system browser: " + u.hostname);
      await shell.openExternal(u.href);
      return { ok: true };
    } catch { return { ok: false }; }
  });
  ipcMain.handle("venus:chatgptSignIn", () => ({ ok: false, fallback: true, error: "ChatGPT sign-in is not available in this build yet. Use an API key, or sign in on the website." }));
  ipcMain.handle("venus:chatgptCancel", () => ({ ok: true }));
  ipcMain.handle("venus:openAgents", () => ({ ok: false, error: "Local coding agents are not available in this build yet." }));
  // Settings Update button (Prince 30 Dec): check / status / restart-install.
  const own = (e) => Boolean(win && !win.isDestroyed() && e.sender === win.webContents);
  ipcMain.handle("venus:updateState", (e) => (own(e) && updater ? updater.state() : { status: "unavailable" }));
  ipcMain.handle("venus:checkUpdate", async (e) => (own(e) && updater ? updater.check() : { status: "unavailable" }));
  ipcMain.handle("venus:installUpdate", (e) => (own(e) && updater ? updater.install() : { ok: false }));
  // Venus Harness (Prince, 31 Dec): local folder coding from the chat box.
  // Own page only; folder trust + every tool rule live in lib/venus-harness.js.
  ipcMain.handle("venus:harnessChooseFolder", async (e, chatId) => {
    if (!own(e)) return { ok: false, error: "Venus Harness is available in the AgenticVenus app window." };
    const picked = await dialog.showOpenDialog(win, {
      title: "Choose a folder for Venus Harness",
      properties: ["openDirectory", "createDirectory"],
    });
    if (picked.canceled || !picked.filePaths?.[0]) return getHarness().info(String(chatId || "main"));
    try {
      return await getHarness().setSession(String(chatId || "main"), picked.filePaths[0]);
    } catch (err) {
      return { ok: false, error: err?.message || "That folder could not be opened." };
    }
  });
  ipcMain.handle("venus:harnessUseWholePc", async (e, chatId) => {
    if (!own(e)) return { ok: false, error: "Venus Harness is available in the AgenticVenus app window." };
    try { return await getHarness().useWholePc(String(chatId || "main")); }
    catch (err) { return { ok: false, error: err?.message || "Whole-PC work could not start." }; }
  });
  ipcMain.handle("venus:harnessTrust", async (e, chatId, root) => {
    if (!own(e)) return { ok: false, error: "Venus Harness is available in the AgenticVenus app window." };
    try {
      const h = getHarness();
      const trustedRoot = h.trust(String(root || ""));
      return await h.setSession(String(chatId || "main"), trustedRoot);
    } catch (err) {
      return { ok: false, error: err?.message || "That folder could not be trusted." };
    }
  });
  ipcMain.handle("venus:harnessInfo", async (e, chatId) => {
    if (!own(e)) return { ok: false, chosen: false, trusted: false };
    try { return await getHarness().info(String(chatId || "main")); }
    catch (err) { return { ok: false, chosen: false, trusted: false, error: err?.message || "Workspace could not be read." }; }
  });
  ipcMain.handle("venus:harnessTool", async (e, payload) => {
    if (!own(e)) return { ok: false, error: "Venus Harness is available in the AgenticVenus app window." };
    const p = payload && typeof payload === "object" ? payload : {};
    try {
      return await getHarness().tool(String(p.chatId || "main"), String(p.tool || ""), p.args || {}, {
        approved: Boolean(p.approved),
        mode: ["smart", "manual", "accept-edits", "plan", "auto", "beast"].includes(p.mode) ? p.mode : "manual",
      });
    } catch (err) {
      return { ok: false, error: err?.message || "Venus Harness could not finish that step." };
    }
  });
  ipcMain.handle("venus:harnessStop", (e, chatId) => {
    if (!own(e)) return { ok: false };
    return getHarness().stop(String(chatId || "main"));
  });
  // OpenCode free engine (Prince 1 Jan, AppuBot pattern): first app open
  // downloads the official OpenCode CLI into the app folder automatically,
  // then free models run on this PC with no account and no API key.
  ipcMain.handle("venus:opencodeStatus", (e) => (own(e) ? { ...opencodeEngine.status(app.getPath("userData")), models: opencodeEngine.liveModels(app.getPath("userData")) } : { installed: false }));
  ipcMain.handle("venus:opencodeInstall", async (e) => {
    if (!own(e)) return { ok: false, error: "Free models install from the AgenticVenus app window." };
    try {
      const before = opencodeEngine.status(app.getPath("userData"));
      const st = before.installed
        ? await opencodeEngine.install(app.getPath("userData"), (p) => {
            if (win && !win.isDestroyed()) win.webContents.send("venus:opencodeProgress", p);
          })
        : await ensureOpencodeInstalled("settings");
      if (!st?.ok && !st?.installed) return { ok: false, ...st, error: st?.error || "OpenCode could not install. Check your internet; it will retry by itself." };
      return { ok: true, ...st, models: opencodeEngine.liveModels(app.getPath("userData")) };
    } catch (err) { return { ok: false, error: err?.message || "OpenCode could not install. Check your internet; it will retry by itself." }; }
  });
  ipcMain.handle("venus:opencodeChat", async (e, payload) => {
    if (!own(e)) return { ok: false, error: "Free models run in the AgenticVenus app window." };
    const p = payload && typeof payload === "object" ? payload : {};
    if (!opencodeEngine.status(app.getPath("userData")).installed) {
      const ready = await ensureOpencodeInstalled("chat");
      if (!ready?.installed) return { ok: false, error: ready?.error || "Free models are installing automatically. Check your internet and try again." };
    }
    return opencodeEngine.chat(app.getPath("userData"), { model: String(p.model || ""), prompt: String(p.prompt || "") });
  });
  // Venus Dive engine stays dormant: Prince removed its button on 31 Dec and
  // replaced it with Venus Harness in the chat box.
  dive.register(ipcMain, (e) => Boolean(win && !win.isDestroyed() && e.sender === win.webContents));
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
function registerMediaPermissions() {
  try {
    const ownOrigin = (url) => {
      try {
        const u = new URL(String(url || ""));
        return u.protocol === "file:" || u.hostname === "localhost" || u.hostname === "127.0.0.1";
      } catch { return false; }
    };
    const allowed = new Set(["media", "display-capture", "notifications", "clipboard-sanitized-write", "fullscreen"]);
    session.defaultSession.setPermissionRequestHandler((wc, permission, callback) => {
      callback(Boolean(wc && ownOrigin(wc.getURL()) && allowed.has(permission)));
    });
    session.defaultSession.setPermissionCheckHandler((wc, permission, requestingOrigin) =>
      Boolean(allowed.has(permission) && ownOrigin(requestingOrigin || (wc && wc.getURL()))));
    if (typeof session.defaultSession.setDisplayMediaRequestHandler === "function") {
      session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
        try {
          if (!ownOrigin(request.securityOrigin || request.frame?.url)) return callback({});
          const sources = await desktopCapturer.getSources({ types: ["screen"] });
          const primaryId = String(screen.getPrimaryDisplay().id);
          const source = sources.find((x) => String(x.display_id) === primaryId) || sources[0];
          callback(source ? { video: source } : {});
        } catch (e) {
          log("display media request failed: " + (e && e.message));
          callback({});
        }
      });
    }
  } catch (e) { log("media permissions setup failed: " + (e && e.message)); }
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
  // X dabana matlab sach me band (Prince, 30 Dec). Pehle window tray me
  // chhup jata tha — taskbar se gayab, Prince ko laga app hai hi nahi aur
  // exe dobara install karni padi. Abb band matlab band; dobara desktop /
  // Start menu shortcut se khulega, aur auto-update bhi quit par lagega.
  win.on("close", () => { quitting = true; app.quit(); });
  // Login popup inside the app: Firebase/provider pages open in their
  // own app window, never in Edge/Chrome. Other external pages (checkout
  // etc.) still go to the system browser; our own pages stay.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isAuthPopupUrl(url)) {
      log("sign-in popup requested");
      return { action: "allow", overrideBrowserWindowOptions: {
        width: 520, height: 680, minWidth: 380, minHeight: 480,
        // White, not black: sign-in pages are white, so a loading or
        // blocked page must never read as a black window (29 Dec).
        title: "Sign in — AgenticVenus", backgroundColor: "#ffffff", autoHideMenuBar: true,
        icon: path.join(__dirname, "build", "icon.png"),
        webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
      } };
    }
    log("window blocked or sent to browser: " + String(url).split("?")[0]);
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
  // Sign-in problems are invisible without this: keep the page's errors and
  // failed sign-in requests in logs/main.log (no query strings, no tokens).
  const logErrors = (contents, name) => {
    contents.on("console-message", (_e, level, message) => {
      if (level >= 3) log(`${name} console: ${String(message).replace(/\?\S*/g, "?…").slice(0, 300)}`);
    });
    contents.on("did-fail-load", (_e, code, desc, url) => {
      if (code !== -3) log(`${name} load failed code=${code} ${desc} ${String(url).split("?")[0]}`);
    });
  };
  logErrors(win.webContents, "main");
  win.webContents.on("will-navigate", (e, url) => {
    if ((origin && url.startsWith(origin)) || url.startsWith("file://")) return;
    // Sign-in is a full page inside this same app window (1.0.6): the
    // popup's answer never reached the app, so there is no popup any
    // more. Auth hosts may navigate here; the provider page shows in
    // the app, then returns to our origin signed in. Edge/Chrome
    // outside never opens for login. Anything else external still
    // goes to the system browser.
    if (isAuthPopupUrl(url)) {
      try { log("auth page inside app window: " + new URL(url).hostname); } catch {}
      return;
    }
    e.preventDefault();
    if (/^https:\/\//i.test(url)) void shell.openExternal(url);
  });
  win.webContents.on("will-redirect", (_e, url) => {
    try { log("redirect: " + new URL(url).hostname); } catch {}
  });
  // The sign-in popup: same clean Chrome identity, auth pages stay inside
  // it, closing it just returns focus to the app — never quit, never loop.
  win.webContents.on("did-create-window", (child) => {
    chromeUA(child.webContents);
    logErrors(child.webContents, "sign-in popup");
    log("sign-in popup opened");
    child.show();
    child.focus();
    child.on("page-title-updated", (e) => e.preventDefault());
    child.webContents.setWindowOpenHandler(({ url }) => {
      if (isAuthPopupUrl(url)) return { action: "allow" };
      // Never a silent dead end: anything else https continues in the
      // system browser, where provider OAuth actually works.
      if (/^https:\/\//i.test(url)) void shell.openExternal(url);
      return { action: "deny" };
    });
    child.webContents.on("will-navigate", (e, url) => {
      if (!isAuthPopupUrl(url)) {
        e.preventDefault();
        log("popup navigation outside auth sent to system browser");
        if (/^https:\/\//i.test(url)) void shell.openExternal(url);
      }
    });
    child.webContents.on("render-process-gone", (_e, d) => {
      log(`sign-in popup renderer gone: ${d && d.reason}`);
      try { if (!child.isDestroyed()) child.close(); } catch {}
    });
    child.on("closed", () => {
      log("sign-in popup closed — back to the app, no quit, no loop");
      if (win && !win.isDestroyed()) { win.show(); win.focus(); }
    });
  });
  // Never a black screen: if our own page fails to load, start again.
  win.webContents.on("did-fail-load", (_e, code, desc, url, isMainFrame) => {
    if (!isMainFrame || code === -3) return; // -3 = aborted by a newer navigation
    log(`page failed to load code=${code} ${desc} url=${url}`);
    if (origin && url.startsWith(origin)) {
      if (rescueOnce("boot")) void boot(); else showStart("error");
    }
  });
  // Renderer crash/GPU death: reload the login screen, never vanish.
  win.webContents.on("render-process-gone", (_e, d) => {
    log(`main renderer gone: ${d && d.reason}`);
    if (quitting) return;
    setTimeout(() => {
      if (!rescueOnce("reload")) { if (win && !win.isDestroyed()) { win.show(); showStart("error"); } return; }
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
    try { app.setAppUserModelId("app.agenticvenus.desktop"); } catch {}
    ensureWindowsShortcuts(app, shell, log);
    updater = setupAutoUpdate(app, log, (st) => {
      if (win && !win.isDestroyed()) win.webContents.send("venus:updateStatus", st);
    });
    registerBridge();
    registerMediaPermissions();
    openMain();
    void boot();
    // First install/open: OpenCode installs by itself, bina click.
    void ensureOpencodeInstalled("first-open");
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
app.on("before-quit", () => { quitting = true; try { dive.dispose(); } catch {} try { server && server.kill(); } catch {} });
app.on("child-process-gone", (_e, d) => log(`child process gone: ${d && d.type} ${d && d.reason}`));
app.on("window-all-closed", () => {
  // Never quit silently to the desktop. Only the tray Quit (quitting)
  // closes the app; anything else brings the login screen back.
  if (quitting) return;
  if (!rescueOnce("reopen")) { log("all windows closed again — loop guard, staying in tray"); return; }
  log("all windows closed without quit — reopening once");
  openMain();
  if (!origin) void boot();
});
