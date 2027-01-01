"use strict";
// OpenCode engine (Prince 1 Jan, AppuBot pattern): the app installs the
// official OpenCode CLI by itself on first use, then free models run on
// THIS PC with no account and no API key. OpenCode is MIT licensed; the
// binary is downloaded from its official GitHub release, never bundled
// (installer stays light), and kept in the app's own folder.
const fs = require("fs");
const path = require("path");
const https = require("https");
const crypto = require("crypto");
const { spawn, spawnSync } = require("child_process");

const PINNED_VERSION = "2.7.0";
const FREE_MODELS = [
  "big-pickle", "deepseek-v4.1-flash-free", "hy4-flash-free",
  "mimo-v2.6-flash-free", "nemotron-3.5-lightning-free",
];

function assetFor(platform, arch) {
  if (platform === "win32") return arch === "arm64" ? "opencode-windows-arm64.zip" : "opencode-windows-x64.zip";
  if (platform === "darwin") return arch === "arm64" ? "opencode-darwin-arm64.zip" : "opencode-darwin-x64.zip";
  return arch === "arm64" ? "opencode-linux-arm64.zip" : "opencode-linux-x64.zip";
}
function downloadUrl(version, platform, arch) {
  return `https://github.com/anomalyco/opencode/releases/download/v${version}/${assetFor(platform, arch)}`;
}

function engineDir(userData) { return path.join(userData, "engines", "opencode"); }
function binName(platform) { return platform === "win32" ? "opencode.exe" : "opencode"; }
function findInstalled(userData, platform = process.platform) {
  const dir = engineDir(userData);
  const direct = path.join(dir, binName(platform));
  if (fs.existsSync(direct)) return direct;
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const p = path.join(dir, e.name, binName(platform));
      if (fs.existsSync(p)) return p;
    }
  } catch { /* not installed yet */ }
  return null;
}
function versionOf(bin) {
  try {
    const r = spawnSync(bin, ["--version"], { encoding: "utf8", timeout: 15000, windowsHide: true });
    const v = String(r.stdout || r.stderr || "").trim().split(/\s+/).pop();
    return r.status === 0 && v ? v.replace(/^v/, "") : null;
  } catch { return null; }
}
let installing = null;
function status(userData) {
  const bin = findInstalled(userData);
  const version = bin ? versionOf(bin) : null;
  return {
    installed: Boolean(bin && version),
    installing: Boolean(installing),
    version,
    pinned: PINNED_VERSION,
    updateAvailable: Boolean(version && version !== PINNED_VERSION),
    freeModels: FREE_MODELS,
    platform: process.platform,
  };
}

function download(url, dest, onProgress, redirects = 0) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { "User-Agent": "AgenticVenus" } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects < 6) {
        res.resume();
        return resolve(download(res.headers.location, dest, onProgress, redirects + 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`Download failed (${res.statusCode}). Check your internet and try again.`)); }
      const total = Number(res.headers["content-length"] || 0);
      let got = 0;
      const hash = crypto.createHash("sha256");
      const out = fs.createWriteStream(dest);
      res.on("data", (c) => { got += c.length; hash.update(c); onProgress?.({ got, total, percent: total ? Math.round((got / total) * 100) : null }); });
      res.pipe(out);
      out.on("finish", () => out.close(() => resolve({ bytes: got, sha256: hash.digest("hex") })));
      out.on("error", reject);
      res.on("error", reject);
    }).on("error", reject);
  });
}

function extract(zip, dir, platform = process.platform) {
  fs.mkdirSync(dir, { recursive: true });
  const r = platform === "win32"
    ? spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command",
        `Expand-Archive -LiteralPath '${zip.replace(/'/g, "''")}' -DestinationPath '${dir.replace(/'/g, "''")}' -Force`],
        { encoding: "utf8", timeout: 180000, windowsHide: true })
    : spawnSync("unzip", ["-o", zip, "-d", dir], { encoding: "utf8", timeout: 180000 });
  if (r.status !== 0) throw new Error("OpenCode download finished but could not be opened. Try again.");
}

async function install(userData, onProgress) {
  if (installing) return installing;
  installing = (async () => {
    const dir = engineDir(userData);
    fs.mkdirSync(dir, { recursive: true });
    const zip = path.join(dir, "opencode-download.zip");
    onProgress?.({ phase: "downloading", percent: 0 });
    const { sha256 } = await download(downloadUrl(PINNED_VERSION, process.platform, process.arch), zip,
      (p) => onProgress?.({ phase: "downloading", ...p }));
    onProgress?.({ phase: "installing", percent: 100 });
    extract(zip, dir);
    try { fs.unlinkSync(zip); } catch { /* keep */ }
    const bin = findInstalled(userData);
    if (bin && process.platform !== "win32") { try { fs.chmodSync(bin, 0o755); } catch { /* best effort */ } }
    const st = status(userData);
    if (!st.installed) throw new Error("OpenCode installed but did not start. Try again, or add your own API key in Settings.");
    fs.writeFileSync(path.join(dir, "installed.json"), JSON.stringify({ version: st.version, sha256, at: Date.now() }, null, 2));
    onProgress?.({ phase: "ready", percent: 100, version: st.version });
    return st;
  })().finally(() => { installing = null; });
  return installing;
}

/** Live free-model list from the installed engine; falls back to the known list. */
function liveModels(userData) {
  const bin = findInstalled(userData);
  if (!bin) return FREE_MODELS;
  try {
    const r = spawnSync(bin, ["models", "opencode"], { encoding: "utf8", timeout: 30000, windowsHide: true });
    const ids = String(r.stdout || "").split(/\r?\n/).map((l) => l.trim().replace(/^opencode\//, ""))
      .filter((l) => /^[a-z0-9][a-z0-9._-]*$/i.test(l) && !/jev/i.test(l));
    const free = ids.filter((id) => id === "big-pickle" || /-free$/i.test(id));
    return free.length ? [...new Set(free)] : FREE_MODELS;
  } catch { return FREE_MODELS; }
}

/** Text out of one NDJSON event line from `opencode run --format json`. */
function textOfEvent(o) {
  if (!o || typeof o !== "object") return "";
  const part = o.part || o.properties?.part || o;
  if (part && part.type === "text" && typeof part.text === "string") return part.text;
  if (o.type === "text" && typeof o.text === "string") return o.text;
  return "";
}
function errorOfOutput(stdout) {
  for (const line of String(stdout || "").split(/\r?\n/)) {
    try { const o = JSON.parse(line.trim());
      const e = o && (o.error || o.part?.error || o.part?.state?.error || o.properties?.error);
      if (e) return typeof e === "string" ? e : String(e.message || e.data?.message || JSON.stringify(e));
      if (o && o.type === "error" && o.message) return String(o.message);
    } catch { /* not json */ }
  }
  return "";
}
/** One NDJSON event object from `opencode run --format json` — never chat text. */
function isEventObject(o) {
  if (!o || typeof o !== "object" || Array.isArray(o)) return false;
  if (o.sessionID || o.part || o.properties?.part) return true;
  // NB: bare {"type":"tool"} is a Harness answer, not an event — keep it.
  return ["step_start", "step_finish", "step-start", "step-finish", "tool_use", "reasoning"].includes(o.type);
}
function parseRunOutput(stdout) {
  let text = "";
  const plain = [];
  for (const line of String(stdout || "").split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    let parsed;
    try { parsed = JSON.parse(t); } catch { parsed = undefined; }
    if (parsed !== undefined) {
      // Event lines (step_start / tool_use / …) are engine plumbing.
      // Prince 1 Jan photo: a hotel search whose websearch tool was
      // cancelled produced NO text part, and the old plain fallback
      // dumped the whole NDJSON event stream into chat as raw code.
      // Events are never a reply; a harness JSON answer ({"type":"tool"})
      // has no sessionID/part, so it still passes through below.
      if (isEventObject(parsed)) { text += textOfEvent(parsed); continue; }
      plain.push(t);
      continue;
    }
    // Unparseable fragment that still looks like an event dump: drop it.
    if (/^\{\s*"(type|sessionID|part|timestamp)"/.test(t)) continue;
    plain.push(line);
  }
  if (text.trim()) return text.trim();
  // Plain (non-JSON) output fallback: drop obvious log lines.
  return plain.filter((l) => l.trim() && !/^\s*(>|info|warn|error)\b/i.test(l)).join("\n").trim();
}

function friendlyError(raw) {
  const s = String(raw || "");
  if (/free usage exceeded|today'?s free|rate limit|too many requests|429/i.test(s))
    return "Today's free OpenCode limit is used up. Add your own API key in Settings to keep going, or try again tomorrow.";
  if (/image|vision|multimodal|attachment|not supported for vision|does not support/i.test(s))
    return "This free model cannot see the screen. Pick a vision model in the chat, then dive again.";
  if (/model.*not found|unknown model|no such model/i.test(s))
    return "That free model is not available any more. Pick another free model, or add your own API key in Settings.";
  if (/network|fetch failed|ECONN|ENOTFOUND|timed? ?out/i.test(s))
    return "Could not reach the free model. Check your internet and try again.";
  if (/search cancelled|tool.*cancel|permission.*denied|denied.*permission/i.test(s))
    return "That search could not finish on this free model. Try again, or add your own API key in Settings.";
  return "The free model could not answer right now. Try again, or add your own API key in Settings.";
}

/**
 * One chat turn on a free OpenCode model, no key. History is sent as a
 * transcript (the CLI run is one-shot); the working folder is an empty
 * app folder so the model answers as a chat, not as a coder in a repo.
 */
function chat(userData, { model, prompt, imagePath, timeoutMs, variant, signal }) {
  return new Promise((resolve) => {
    const bin = findInstalled(userData);
    if (!bin) return resolve({ ok: false, error: "Free models are installing automatically. Please wait a moment and try again." });
    const id = /^[a-z0-9][a-z0-9._-]*$/i.test(String(model || "")) ? String(model) : FREE_MODELS[0];
    const work = path.join(engineDir(userData), "chat-workspace");
    fs.mkdirSync(work, { recursive: true });
    // Venus Dive (1 Jan): frame ek temp JPEG file bankar --file se jata hai,
    // taaki free model screen dekh sake. File caller delete karta hai.
    // Message arg PEHLE, --file baad me: --file variadic hai, bina message
    // ke prompt filename ban sakta hai / image judta hi nahi (research 1 Jan).
    // Poora prompt stdin se jata hai (Windows arg limit), message sirf stub.
    const args = ["run", "--format", "json", "--model", `opencode/${id}`];
    if (variant) args.push("--variant", String(variant));
    args.push(imagePath ? "Look at the attached screen image and follow the instructions given on stdin exactly." : "Follow the instructions given on stdin exactly.");
    if (imagePath && fs.existsSync(imagePath)) args.push("--file", imagePath);
    const child = spawn(bin, args, {
      cwd: work, windowsHide: true,
      // Read-only web is allowed: hotel/news/price compare on a free model
      // needs search (Prince 1 Jan task 4 — websearch was denied, the tool
      // cancelled, and no answer ever came). Files/commands stay denied;
      // local work goes through Venus Harness, not the chat engine.
      env: { ...process.env, OPENCODE_PERMISSION: JSON.stringify({ edit: "deny", bash: "deny", external_directory: "deny", webfetch: "allow", websearch: "allow" }) },
    });
    let out = "", err = "";
    const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } }, Math.max(15000, Math.min(240000, Number(timeoutMs) || 240000)));
    // Voice redirect/stop: chal raha free-model process turant band,
    // follow-up command purane step ke peeche nahi atkega (Prince 1 Jan).
    const onAbort = () => { try { child.kill(); } catch { /* gone */ } };
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    }
    child.stdout.on("data", (c) => { out += c; if (out.length > 4_000_000) child.kill(); });
    child.stderr.on("data", (c) => { err += c; });
    child.on("error", () => { clearTimeout(timer); resolve({ ok: false, error: friendlyError(err) }); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (signal) { try { signal.removeEventListener("abort", onAbort); } catch { /* old runtime */ } }
      const text = parseRunOutput(out);
      if (text) return resolve({ ok: true, text, model: id });
      resolve({ ok: false, error: friendlyError(errorOfOutput(out) || err || out || `exit ${code}`) });
    });
    child.stdin.end(String(prompt || "").slice(0, 120000));
  });
}

module.exports = { PINNED_VERSION, FREE_MODELS, assetFor, downloadUrl, engineDir, findInstalled, status, install, liveModels, chat, parseRunOutput, textOfEvent, friendlyError, errorOfOutput, isEventObject };
