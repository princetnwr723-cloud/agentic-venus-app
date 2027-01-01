"use strict";
// Runs in the website window. It only hands the page a few harmless things: this PC's local-computer key
// (not a secret on its own: it only works together with the signed-in account), the one-time login token, and the ChatGPT
// sign-in helper (it can only open OpenAI's sign-in address and returns the redirect address; no token passes through here).
const { contextBridge, ipcRenderer } = require("electron");

// Sign-in now shows the provider page in this same window (1.0.6), and
// this preload runs on every navigation. The bridge belongs to our own
// pages only: Google/Apple/GitHub pages must never see it.
const ownPage = location.protocol === "file:"
  || location.hostname === "localhost" || location.hostname === "127.0.0.1";
if (ownPage) contextBridge.exposeInMainWorld("venusDesktop", {
  isDesktop: true,
  platform: process.platform,
  localKey: ipcRenderer.sendSync("venus:localKey"),
  takeLoginToken: () => ipcRenderer.invoke("venus:takeLoginToken"),
  // Start-up screen Retry: really restarts the bundled local server.
  retryStart: () => ipcRenderer.invoke("venus:retryStart"),
  // Connector sign-in (Gmail etc.): opens the https link in the system
  // browser. Main re-validates https-only; the app polls the connection
  // state, so finishing there turns the connector green here.
  openExternal: (url) => ipcRenderer.invoke("venus:openExternal", String(url)),
  // "Continue with Google / Apple / GitHub" needs no bridge: sign-in
  // is a full page inside the app window (28 Dec), never Edge/Chrome.
  // Sign in with ChatGPT without copy-paste: the app catches OpenAI's redirect on this PC. Resolves { ok, callback } or { ok:false, error, fallback }.
  chatgptSignIn: (url) => ipcRenderer.invoke("venus:chatgptSignIn", String(url)),
  chatgptCancel: () => ipcRenderer.invoke("venus:chatgptCancel"),
  // Opens the app's own local "Coding agents" window. It takes no input: the page cannot start any tool itself.
  openAgents: () => ipcRenderer.invoke("venus:openAgents"),
  // Venus Harness: local folder coding, only after the person chooses
  // Harness in the chat box and trusts a folder. Main validates every call.
  harnessChooseFolder: (chatId) => ipcRenderer.invoke("venus:harnessChooseFolder", String(chatId || "").slice(0, 160)),
  harnessUseWholePc: (chatId) => ipcRenderer.invoke("venus:harnessUseWholePc", String(chatId || "").slice(0, 160)),
  harnessTrust: (chatId, root) => ipcRenderer.invoke("venus:harnessTrust", String(chatId || "").slice(0, 160), String(root || "").slice(0, 2000)),
  harnessInfo: (chatId) => ipcRenderer.invoke("venus:harnessInfo", String(chatId || "").slice(0, 160)),
  harnessTool: (chatId, tool, args, opts) => ipcRenderer.invoke("venus:harnessTool", {
    chatId: String(chatId || "").slice(0, 160),
    tool: String(tool || "").slice(0, 80),
    args: args && typeof args === "object" ? args : {},
    approved: Boolean(opts && opts.approved),
    mode: ["smart", "manual", "accept-edits", "plan", "auto", "beast"].includes(opts && opts.mode) ? opts.mode : "manual",
  }),
  harnessStop: (chatId) => ipcRenderer.invoke("venus:harnessStop", String(chatId || "").slice(0, 160)),
  // Venus Dive: minimises this window and drops the pill at the top-centre.
  // In-chat dive passes the same agent + recent chat context so the pill is the
  // same agent with the same task; main re-validates and caps every field.
  startDive: (ctx) => ipcRenderer.invoke("venus:startDive", ctx && typeof ctx === "object" ? {
    bucket: ctx.bucket === "in-chat" ? "in-chat" : "standalone",
    chatId: String(ctx.chatId || "").slice(0, 120),
    agentName: String(ctx.agentName || "").slice(0, 80),
    context: String(ctx.context || "").slice(0, 3000),
    command: String(ctx.command || "").slice(0, 2000),
    // Chat ka exact model/provider (Prince 29 Dec + 1 Jan free models):
    // ye gir jaye to server dusri chat ka model utha leta tha.
    model: String(ctx.model || "").slice(0, 120),
    provider: String(ctx.provider || "").toLowerCase().slice(0, 40),
    ...(ctx.apiKey && ctx.customBaseUrl ? {
      apiKey: String(ctx.apiKey).slice(0, 500),
      customBaseUrl: String(ctx.customBaseUrl).slice(0, 500),
      customName: String(ctx.customName || "").slice(0, 40),
    } : {}),
  } : null),
  // Venus Dive auth push: current Firebase ID token + public Supabase
  // config. Main keeps it in memory only (never logged/persisted) and
  // re-validates every field; steps go to the postman with this token.
  setDiveAuth: (auth) => ipcRenderer.invoke("venus:setDiveAuth", auth && typeof auth === "object" ? {
    token: String(auth.token || "").slice(0, 4096),
    supabaseUrl: String(auth.supabaseUrl || "").slice(0, 200),
    anonKey: String(auth.anonKey || "").slice(0, 1024),
  } : null),
  // In-chat dive finished/stopped: { chatId, text } summary for the chat.
  // Settings Update button: check now, live status, restart & install.
  // OpenCode free engine: status / first-use install / free chat, no key.
  opencodeStatus: () => ipcRenderer.invoke("venus:opencodeStatus"),
  opencodeInstall: () => ipcRenderer.invoke("venus:opencodeInstall"),
  opencodeChat: (model, prompt) => ipcRenderer.invoke("venus:opencodeChat", { model: String(model || "").slice(0, 120), prompt: String(prompt || "").slice(0, 120000) }),
  onOpencodeProgress: (cb) => ipcRenderer.on("venus:opencodeProgress", (_e, p) => cb(p)),
  updateState: () => ipcRenderer.invoke("venus:updateState"),
  checkUpdate: () => ipcRenderer.invoke("venus:checkUpdate"),
  installUpdate: () => ipcRenderer.invoke("venus:installUpdate"),
  onUpdateStatus: (cb) => ipcRenderer.on("venus:updateStatus", (_e, st) => cb(st)),
  onDiveSummary: (cb) => ipcRenderer.on("venus:diveSummary", (_e, ev) => cb(ev)),
});