"use strict";
// Runs in the website window. It only hands the page a few harmless things: this PC's local-computer key
// (not a secret on its own: it only works together with the signed-in account), the one-time login token, and the ChatGPT
// sign-in helper (it can only open OpenAI's sign-in address and returns the redirect address; no token passes through here).
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("venusDesktop", {
  isDesktop: true,
  platform: process.platform,
  localKey: ipcRenderer.sendSync("venus:localKey"),
  takeLoginToken: () => ipcRenderer.invoke("venus:takeLoginToken"),
  // Start-up screen Retry: really restarts the bundled local server.
  retryStart: () => ipcRenderer.invoke("venus:retryStart"),
  // "Continue with Google / Apple / GitHub": sign-in in the real system
  // browser; main waits on a loopback listener and answers { ok, code }.
  // The PKCE verifier stays in the page, only the challenge crosses here.
  startLogin: (provider, challenge, state) => ipcRenderer.invoke(
    "venus:startLogin", String(provider || "google"), String(challenge || ""), String(state || "")),
  // Sign in with ChatGPT without copy-paste: the app catches OpenAI's redirect on this PC. Resolves { ok, callback } or { ok:false, error, fallback }.
  chatgptSignIn: (url) => ipcRenderer.invoke("venus:chatgptSignIn", String(url)),
  chatgptCancel: () => ipcRenderer.invoke("venus:chatgptCancel"),
  // Opens the app's own local "Coding agents" window. It takes no input: the page cannot start any tool itself.
  openAgents: () => ipcRenderer.invoke("venus:openAgents"),
  // Venus Dive: minimises this window and drops the pill at the top-centre.
  // In-chat dive passes the same agent + recent chat context so the pill is the
  // same agent with the same task; main re-validates and caps every field.
  startDive: (ctx) => ipcRenderer.invoke("venus:startDive", ctx && typeof ctx === "object" ? {
    bucket: ctx.bucket === "in-chat" ? "in-chat" : "standalone",
    chatId: String(ctx.chatId || "").slice(0, 120),
    agentName: String(ctx.agentName || "").slice(0, 80),
    context: String(ctx.context || "").slice(0, 3000),
    command: String(ctx.command || "").slice(0, 2000),
  } : null),
  // In-chat dive finished/stopped: { chatId, text } summary for the chat.
  onDiveSummary: (cb) => ipcRenderer.on("venus:diveSummary", (_e, ev) => cb(ev)),
});