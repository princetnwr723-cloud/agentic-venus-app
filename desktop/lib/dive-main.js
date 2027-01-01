"use strict";
// Venus Dive engine for the shipped desktop app (local-main.js).
// Extracted 29 Dec 2026 from desktop/main.js (the old website-window main,
// which is not shipped: desktop/package.json files[] has local-main.js +
// lib/** + renderer/**, so this file under lib/ DOES ship). Adaptations:
//  - Auth: no website Session/refresh token. The signed-in page pushes its
//    current Firebase ID token + public Supabase config through
//    venus:setDiveAuth (preload setDiveAuth); it lives in memory only here,
//    never logged, never written to disk, and is replaced on refresh.
//  - Brain: POSTs go to the Supabase postman (/venus-dive/step|end), not
//    the website /api — the bundled local server has no owner secrets.
//  - In-chat click auto-runs the chat command (pill opens AND runs);
//    summary/errors return to the chat so it never sits stuck "diving".
// Everything else (overlay pill, live capture loop, frame-diff, prep,
// safety gate, confirm card, executor) is the original engine unchanged.
const path = require("path");
const { execFile, spawn } = require("child_process");
const diveCore = require("./venus-dive");
const { createExecutor, validateOpenTarget } = require("./dive-executor");

const PREP_TTL_MS = 30000;

/** Validate the renderer -> main auth push. Pure; token is never echoed. */
function validateDiveAuth(input) {
  const o = input && typeof input === "object" ? input : {};
  const token = typeof o.token === "string" ? o.token.trim() : "";
  const supabaseUrl = typeof o.supabaseUrl === "string" ? o.supabaseUrl.trim().replace(/\/+$/, "") : "";
  const anonKey = typeof o.anonKey === "string" ? o.anonKey.trim() : "";
  if (!token || token.length > 4096 || /\s/.test(token))
    return { ok: false, error: "Sign in to AgenticVenus first, then dive again." };
  let host = "";
  try { const u = new URL(supabaseUrl); host = u.hostname; if (u.protocol !== "https:" && host !== "localhost" && host !== "127.0.0.1") throw new Error("scheme"); }
  catch { return { ok: false, error: "Venus Dive is not set up in this app build yet. Owner: finish the Supabase postman setup, then reopen the app." }; }
  if (!/(^|\.)supabase\.co$/i.test(host) && host !== "localhost" && host !== "127.0.0.1")
    return { ok: false, error: "Venus Dive is not set up in this app build yet. Owner: finish the Supabase postman setup, then reopen the app." };
  if (!anonKey || anonKey.length > 1024 || /\s/.test(anonKey))
    return { ok: false, error: "Venus Dive is not set up in this app build yet. Owner: finish the Supabase postman setup, then reopen the app." };
  return { ok: true, auth: { token, supabaseUrl, anonKey } };
}

function createDive(deps = {}) {
  let electron = deps.electron || null;
  if (!electron) { try { electron = require("electron"); } catch { electron = {}; } }
  const BrowserWindow = deps.BrowserWindow || electron.BrowserWindow;
  const screen = deps.screen || electron.screen;
  const shell = deps.shell || electron.shell;
  const desktopCapturer = deps.desktopCapturer || electron.desktopCapturer;
  const systemPreferences = deps.systemPreferences || electron.systemPreferences;
  const globalShortcut = deps.globalShortcut || electron.globalShortcut;
  const fetchFn = deps.fetch || globalThis.fetch;
  const log = typeof deps.log === "function" ? deps.log : () => {};
  const mainWin = () => { try { return deps.getMainWindow ? deps.getMainWindow() : null; } catch { return null; } };

  let diveWin = null;
  let auth = null; // memory only: { token, supabaseUrl, anonKey }
  const postmanBase = () => (auth ? auth.supabaseUrl + "/functions/v1/postman" : "");
  const dive = {
    running: false, stopFlag: false, executor: null, confirmResolve: null, shortcut: null, shortcutAccel: null, lastEsc: 0,
    abortCtrl: null, redirectText: null, generation: 0,
    prepHistory: [], prepKeys: new Set(), prepExecutor: null, prepChain: null, prepGeneration: 0,
    inChat: null, inChatCustom: null, lastInChat: null, sessionId: null, startedAt: 0, lastError: null,
    workedActions: 0, summarySentFor: null, pendingFast: null, lastRun: null,
  };

  // ---- Venus Dive: overlay pill at the top-centre that sees the screen and works on it ----
  // Clicking Venus Dive (sidebar via preload startDive, tray, or the global shortcut) minimises the
  // AgenticVenus window and drops the logo pill at the top-centre. The loop: capture -> frame-diff
  // (unchanged frames are skipped, never re-sent) -> POST postman /venus-dive/step -> validated actions
  // -> safety gate (send/delete/pay/submit pause for the person's OK) -> real clicks/keys.
  // Esc twice or the big STOP interrupts at any point. Every failure lands in the overlay as a
  // plain message; this loop must never crash the app.
  const sendDive = (ev) => { if (diveWin && !diveWin.isDestroyed()) diveWin.webContents.send("dive:event", ev); };
  const diveSleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function divePermissionNote() {
    if (process.platform !== "darwin") return null;
    try {
      if (systemPreferences.getMediaAccessStatus("screen") !== "granted") return "Venus Dive cannot see the screen yet. Allow Screen Recording for AgenticVenus in System Settings > Privacy & Security, then reopen the app.";
      if (!systemPreferences.isTrustedAccessibilityClient(false)) return "Venus Dive cannot click or type yet. Allow Accessibility for AgenticVenus in System Settings > Privacy & Security.";
    } catch { /* older macOS: the executor error will explain instead */ }
    return null;
  }

  // In-chat click opens AND runs: the chat command starts at once in the
  // pill (STOP/voice redirect still interrupt). Standalone pill waits for
  // a typed/spoken command, as before.
  function autoRunInChat() {
    if (!dive.inChat || dive.running) return;
    const command = String(dive.inChat.command || "").trim();
    if (!command) return;
    // Chat model hi chalega (Prince, 29 Dec): recommended model sirf salah
    // hai, rok nahi. Chat ne model nahi bheja to hi purana default.
    void runDive({ command, model: dive.inChat.model || diveCore.MODELS[0].id, provider: dive.inChat.provider || "", speed: "fast", prepHistory: takePrepHistory(), custom: dive.inChatCustom, fromChat: true });
  }

  function openDive(ctx) {
    if (ctx && ctx.bucket === "in-chat") {
      dive.inChat = {
        chatId: String(ctx.chatId || "").slice(0, 120),
        agentName: String(ctx.agentName || "").slice(0, 80),
        context: String(ctx.context || "").slice(0, 3000),
        command: String(ctx.command || "").slice(0, 2000),
        model: String(ctx.model || "").slice(0, 120),
        provider: String(ctx.provider || "").toLowerCase().slice(0, 40),
      };
      // Custom provider config lives OUTSIDE dive.inChat: inChat is spread
      // to the overlay renderer, and the key must never reach it. Memory
      // only, cleared with the in-chat session below.
      // Yaad rakho: pill par voice/typed command baad me aaye to wahi chat
      // model+provider+chatId chale (30 Dec jad: provider gir gaya, server
      // ne dusri chat ka model utha liya).
      dive.lastInChat = { ...dive.inChat };
      dive.inChatCustom = ctx.apiKey && ctx.customBaseUrl ? {
        apiKey: String(ctx.apiKey).slice(0, 512),
        customBaseUrl: String(ctx.customBaseUrl).slice(0, 500),
        customName: String(ctx.customName || "").slice(0, 40),
      } : null;
    }
    if (mainWin() && !mainWin().isDestroyed() && mainWin().isVisible()) mainWin().minimize(); // chat minimises, pill takes the screen
    if (diveWin && !diveWin.isDestroyed()) {
      diveWin.show(); diveWin.focus();
      if (dive.inChat) {
        sendDive({ type: "in-chat", ...dive.inChat });
        autoRunInChat();
      }
      return { ok: true, shortcut: dive.shortcut };
    }
    const wa = screen.getPrimaryDisplay().workArea;
    // Prince reference (29 Dec): bas buddy + "Listening" pill + stop, upar beech me.
    const width = Math.min(240, wa.width - 24);
    diveWin = new BrowserWindow({
      width, height: 132, x: Math.round(wa.x + (wa.width - width) / 2), y: wa.y + 10,
      frame: false, transparent: true, alwaysOnTop: true, resizable: false, skipTaskbar: true,
      hasShadow: false, title: "Venus Dive",
      webPreferences: { preload: path.join(__dirname, "..", "renderer", "dive-preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    diveWin.setAlwaysOnTop(true, "screen-saver");
    diveWin.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    diveWin.webContents.on("will-navigate", (e) => e.preventDefault());
    // Esc twice = full stop (works even while a confirm card is up).
    diveWin.webContents.on("before-input-event", (_e, input) => {
      if (input.type === "keyDown" && input.key === "Escape") {
        const now = Date.now();
        if (now - dive.lastEsc < 600) stopDive();
        dive.lastEsc = now;
      }
    });
    diveWin.on("closed", () => {
      const wasRunning = dive.running;
      stopDive();
      if (!wasRunning) diveSummaryToChat("stopped", "The Venus Dive pill was closed before it started.");
      diveWin = null;
    });
    diveWin.webContents.once("did-finish-load", () => {
      if (dive.inChat) {
        sendDive({ type: "in-chat", ...dive.inChat });
        autoRunInChat();
      }
      if (dive.shortcut) sendDive({ type: "shortcut", label: dive.shortcut });
      const note = divePermissionNote();
      if (note) sendDive({ type: "permission", text: note });
    });
    void diveWin.loadFile(path.join(__dirname, "..", "renderer", "dive.html"));
    return { ok: true, shortcut: dive.shortcut };
  }

  function clearPrep() {
    dive.prepHistory = [];
    dive.prepKeys = new Set();
    dive.prepGeneration += 1; // queued prep from before the stop must not run after it
    if (dive.prepExecutor) { dive.prepExecutor.stop(); dive.prepExecutor = null; }
  }
  // In-chat dive ended: post the short summary back into the chat and restore it.
  function diveSummaryToChat(outcome, detail, opts = {}) {
    if (!dive.inChat) return;
    // Ek dive = chat me ek hi summary (30 Dec: bade fail message ki bheed).
    const summaryKey = dive.sessionId || dive.inChat.chatId;
    if (summaryKey && dive.summarySentFor === summaryKey) { dive.inChat = null; dive.inChatCustom = null; return; }
    dive.summarySentFor = summaryKey;
    // Minute sirf asal kaam par: koi action execute hi nahi hua to minute
    // ka zikr hi nahi (pehle Math.max(1,...) har 5-second fail par bhi
    // "1 dive minute used" bolta tha).
    const elapsedMin = dive.startedAt ? (Date.now() - dive.startedAt) / 60000 : 0;
    const mins = dive.workedActions > 0 && elapsedMin >= 0.5 ? Math.round(elapsedMin) : 0;
    const clean = String(detail || "").replace(/\s+/g, " ").trim().slice(0, 260);
    const text = outcome === "done"
      ? `Venus Dive finished${mins ? ` (${mins} dive minute${mins === 1 ? "" : "s"} used)` : ""}. ${clean || "Done."}`
      : outcome === "error"
        ? `Venus Dive could not finish${mins ? ` (${mins} dive minute${mins === 1 ? "" : "s"} used)` : ""}. ${clean || "Something went wrong."} Tell me here if you want me to try again.`
        : `Venus Dive stopped${mins ? ` (${mins} dive minute${mins === 1 ? "" : "s"} used)` : ""}. ${clean || "Nothing else was changed."} Tell me here if you want me to continue.`;
    if (mainWin() && !mainWin().isDestroyed()) {
      mainWin().webContents.send("venus:diveSummary", { chatId: dive.inChat.chatId, text });
      // Instant open (Chrome/YouTube) ke baad chat ko saamne mat lao —
      // khula app hi dikhna chahie, pill Listening par rahega (Prince 1 Jan).
      if (opts.restore !== false) {
        if (mainWin().isMinimized && mainWin().isMinimized()) mainWin().restore();
        mainWin().show(); mainWin().focus();
      }
    }
    dive.inChat = null;
    dive.inChatCustom = null;
  }

  // Terminal failure: overlay shows it AND the chat gets the summary, so the
  // chat never sits stuck in "diving" with no explanation.
  function failDive(text, permission) {
    if (dive.lastError === text && dive.summarySentFor === (dive.sessionId || (dive.inChat && dive.inChat.chatId))) return;
    dive.lastError = text;
    sendDive({ type: "error", text, permission: permission || null });
    diveSummaryToChat("error", text);
  }

  async function endDiveSessionServer() {
    if (!dive.sessionId || !auth || !auth.supabaseUrl) { dive.sessionId = null; return; }
    const sessionId = dive.sessionId;
    dive.sessionId = null;
    try {
      const token = auth && auth.token;
      await fetchFn(postmanBase() + "/venus-dive/end", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token, apikey: auth.anonKey },
        body: JSON.stringify({ sessionId }),
      });
    } catch { /* server session expires on its own */ }
  }

  function stopDive() {
    dive.stopFlag = true;
    dive.pendingFast = null;
    dive.redirectText = null;
    dive.generation += 1;
    clearPrep();
    if (dive.abortCtrl) { try { dive.abortCtrl.abort(); } catch { /* already done */ } dive.abortCtrl = null; }
    if (dive.executor) dive.executor.stop();
    if (dive.confirmResolve) { dive.confirmResolve(false); dive.confirmResolve = null; }
    if (dive.running) sendDive({ type: "stopped" });
  }
  // Live mic redirect: the person spoke mid-task. Cancel the in-flight step request and the
  // current action batch, remember the new instruction, and let the loop re-look immediately
  // with a forced fresh frame. The dive itself keeps running.
  function redirectDive(text) {
    const clean = String(text || "").trim().slice(0, 500);
    if (!clean || !dive.running) return { ok: false };
    // Follow-up bhi bolte hi: "open YouTube" model step ka wait nahi karega.
    // Chal raha model call abort hoga, loop pendingFast turant chalayega.
    const fast = diveCore.fastDivePlan(clean);
    dive.pendingFast = fast ? { plan: fast, text: clean } : null;
    dive.redirectText = fast ? null : clean;
    dive.generation += 1;
    if (dive.abortCtrl) { try { dive.abortCtrl.abort(); } catch { /* already done */ } }
    if (dive.executor) dive.executor.interrupt();
    if (dive.confirmResolve) { dive.confirmResolve(false); dive.confirmResolve = null; }
    sendDive({ type: "status", text: fast ? fast.status : "Got it — " + clean, state: "working" });
    return { ok: true, fast: Boolean(fast) };
  }
  // Streaming prep from interim speech (overlay only — enforced at the IPC handler). Only the
  // deterministic safe opens from diveCore.streamingPrep run here: a known app, a known site, an
  // explicit https address, or a web-search URL. No send/delete/pay/submit/typing/password step
  // can prep. Sign-in is NOT required: opening an app/site is local and reversible, uses no
  // server or credits, and the overlay being open is the person's explicit action; the dive
  // itself still requires sign-in. Prep never runs while a dive is working (it would race the
  // action batch on screen) — a mid-task redirect still goes through the final utterance.
  function prepDive(text) {
    const generation = dive.prepGeneration; // captured at enqueue: queued prep from before STOP/final must not run after it
    const run = async () => {
      if (generation !== dive.prepGeneration) return { ok: true, prep: null, skipped: "stopped" };
      if (dive.running) return { ok: true, prep: null, skipped: "running" };
      if (dive.prepHistory.length && Date.now() - dive.prepHistory[dive.prepHistory.length - 1].at > PREP_TTL_MS) clearPrep();
      const prep = diveCore.streamingPrep(String(text || "").slice(0, 500), dive.prepKeys);
      if (!prep) return { ok: true, prep: null };
      if (diveCore.safetyGate([prep.action], "").needsConfirm) return { ok: true, prep: null };
      dive.prepKeys.add(prep.key); // record first: a repeated interim must never open it twice
      const display = screen.getPrimaryDisplay();
      const sf = process.platform === "win32" ? display.scaleFactor || 1 : 1;
      const bounds = { x: Math.round(display.bounds.x * sf), y: Math.round(display.bounds.y * sf), width: Math.round(display.bounds.width * sf), height: Math.round(display.bounds.height * sf) };
      dive.prepExecutor = createExecutor({ platform: process.platform, bounds, shell });
      const startedAt = Date.now();
      const r = await dive.prepExecutor.execute(prep.action);
      const latencyMs = Date.now() - startedAt;
      if (generation !== dive.prepGeneration) return { ok: true, prep: null, skipped: "stopped" };
      if (!r.ok) {
        // Keep the dedupe key (no retry spam on every interim word) but do not tell the model
        // it opened — it did not.
        sendDive({ type: "prep", ok: false, label: prep.label, latencyMs, text: "Could not start " + prep.label + " yet — Venus Dive will try again with your full command." });
        return { ok: false, prep: null, error: r.error || "Prep failed." };
      }
      const entry = { key: prep.key, kind: prep.kind, label: prep.label, actionName: prep.action.name, at: Date.now(), latencyMs };
      dive.prepHistory.push(entry);
      sendDive({ type: "prep", ok: true, label: prep.label, latencyMs, text: prep.status });
      return { ok: true, prep: { key: prep.key, kind: prep.kind, label: prep.label, status: prep.status, latencyMs } };
    };
    // Serialise: interim updates can arrive while an open is still spawning.
    dive.prepChain = (dive.prepChain || Promise.resolve()).then(run, run).catch(() => ({ ok: false, prep: null }));
    return dive.prepChain;
  }
  // Hand pending prep to the final command (fresh entries only), then start a clean ledger.
  function takePrepHistory() {
    const fresh = dive.prepHistory.filter((e) => Date.now() - e.at <= PREP_TTL_MS);
    dive.prepHistory = [];
    dive.prepKeys = new Set();
    dive.prepGeneration += 1; // interim prep still queued belongs to the finished utterance
    return fresh;
  }
  // Windows native speech (System.Speech): Electron ke webkitSpeechRecognition
  // ka koi backend nahi, isliye voice command kabhi final hota hi nahi tha.
  let voiceProc = null;
  let voiceWanted = false;
  function stopNativeVoice() { voiceWanted = false; if (voiceProc) { try { voiceProc.kill(); } catch { /* gone */ } voiceProc = null; } }
  function startNativeVoice() {
    voiceWanted = true;
    if (voiceProc) return { ok: true, native: true };
    if (process.platform !== "win32") return { ok: false, error: "Native voice is Windows-only in this build." };
    const ps = [
      "try {",
      "Add-Type -AssemblyName System.Speech;",
      // en-IN recognizer har PC par installed nahi hota: jo hai wahi chuno,
      // warna engine banta hi nahi aur voice chup-chaap mar jata tha (1 Jan video).
      "$installed = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers();",
      "$info = $installed | Where-Object { $_.Culture.Name -eq 'en-IN' } | Select-Object -First 1;",
      "if (-not $info) { $info = $installed | Where-Object { $_.Culture.Name -eq 'en-US' } | Select-Object -First 1 }",
      "if (-not $info) { $info = $installed | Select-Object -First 1 }",
      "if (-not $info) { [Console]::Out.WriteLine('ERROR\tNo Windows speech recognizer is installed. Type instead — it is just as fast.'); [Console]::Out.Flush(); exit 1 }",
      "$rec = New-Object System.Speech.Recognition.SpeechRecognitionEngine($info);",
      "$rec.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar));",
      "$rec.SetInputToDefaultAudioDevice();",
      "$rec.InitialSilenceTimeout = [TimeSpan]::FromSeconds(30);",
      "$rec.BabbleTimeout = [TimeSpan]::FromSeconds(2);",
      "$rec.EndSilenceTimeout = [TimeSpan]::FromMilliseconds(600);",
      "$rec.EndSilenceTimeoutAmbiguous = [TimeSpan]::FromMilliseconds(900);",
      "Register-ObjectEvent -InputObject $rec -EventName SpeechHypothesized -Action { if ($EventArgs.Result.Text) { [Console]::Out.WriteLine('INTERIM\t' + $EventArgs.Result.Text); [Console]::Out.Flush() } } | Out-Null;",
      "Register-ObjectEvent -InputObject $rec -EventName SpeechRecognized -Action { if ($EventArgs.Result.Text) { [Console]::Out.WriteLine('FINAL\t' + $EventArgs.Result.Text); [Console]::Out.Flush() } } | Out-Null;",
      "$rec.RecognizeAsync([System.Speech.Recognition.RecognizeMode]::Multiple);",
      "[Console]::Out.WriteLine('READY'); [Console]::Out.Flush();",
      "while ($true) { Start-Sleep -Milliseconds 200 }",
      "} catch { [Console]::Out.WriteLine('ERROR\tWindows voice could not start. Type instead — it is just as fast.'); [Console]::Out.Flush(); exit 1 }",
    ].join(" ");
    try {
      voiceProc = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", ps], { windowsHide: true });
    } catch { return { ok: false, error: "Windows voice could not start. Type instead." }; }
    let buf = "";
    voiceProc.stdout.on("data", (c) => {
      buf += c;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (line.startsWith("FINAL\t")) sendDive({ type: "voice", final: line.slice(6).trim() });
        else if (line.startsWith("INTERIM\t")) sendDive({ type: "voice", interim: line.slice(8).trim() });
        else if (line.startsWith("ERROR\t")) sendDive({ type: "voiceError", text: line.slice(6).trim() });
      }
    });
    const thisProc = voiceProc;
    voiceProc.on("exit", () => {
      if (voiceProc === thisProc) voiceProc = null;
      // Overlay abhi khula hai aur voice mar gaya: Listening ke peeche
      // chup mat raho, type card dikhao (1 Jan video jad).
      if (voiceWanted && diveWin && !diveWin.isDestroyed() && diveWin.isVisible())
        sendDive({ type: "voiceError", text: "Windows voice stopped. Type instead — it is just as fast, or reopen Venus Dive." });
    });
    voiceProc.on("error", () => { voiceProc = null; sendDive({ type: "voiceError", text: "Windows voice could not start. Type instead — it is just as fast." }); });
    return { ok: true, native: true };
  }
  function closeDive() {
    stopNativeVoice();
    stopDive();
    if (diveWin && !diveWin.isDestroyed()) diveWin.close();
  }

  function askDiveConfirm(reasons) {
    if (dive.confirmResolve) { const old = dive.confirmResolve; dive.confirmResolve = null; old(false); }
    sendDive({ type: "confirm", reasons });
    return new Promise((resolve) => {
      const timer = setTimeout(() => { dive.confirmResolve = null; resolve(false); }, 90000);
      dive.confirmResolve = (approved) => { clearTimeout(timer); resolve(Boolean(approved)); };
    });
  }

  // Screen element map hook: accessibility tree where the OS offers one
  // (macOS AX via System Events, Windows UI Automation), best-effort with a
  // hard timeout and a 3s cache. Failure = empty map; the vision frame still
  // drives the dive. Coordinates are normalised to 0..1000. Untested on real
  // Windows/Mac hardware in this build — see the release notes.
  let elementCache = { at: 0, elements: [] };
  function collectElementMap(display) {
    if (Date.now() - elementCache.at < 3000) return Promise.resolve(elementCache.elements);
    const finish = (elements) => {
      elementCache = { at: Date.now(), elements: diveCore.normaliseElements(elements) };
      return elementCache.elements;
    };
    const parse = (out) => {
      const els = [];
      for (const line of String(out || "").split("\n")) {
        const parts = line.split("\t");
        if (parts.length < 3) continue;
        const x = Number(parts[1]), y = Number(parts[2]);
        if (!parts[0] || !Number.isFinite(x) || !Number.isFinite(y)) continue;
        els.push({
          label: parts[0], role: parts[3] || "",
          x: Math.round(((x - display.bounds.x) / Math.max(1, display.bounds.width)) * 1000),
          y: Math.round(((y - display.bounds.y) / Math.max(1, display.bounds.height)) * 1000),
        });
      }
      return els;
    };
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(finish(elementCache.elements)), 900);
      const done = (err, stdout) => { clearTimeout(timer); resolve(finish(err ? [] : parse(stdout))); };
      try {
        if (process.platform === "darwin") {
          const script = [
            'tell application "System Events"',
            'set p to first process whose frontmost is true',
            'set out to ""',
            'repeat with w in windows of p',
            'repeat with e in UI elements of w',
            'try',
            'set out to out & (name of e as text) & "\t" & (item 1 of position of e) & "\t" & (item 2 of position of e) & "\t" & (role of e as text) & "\n"',
            'end try',
            'end repeat',
            'end repeat',
            'return out',
            'end tell',
          ].join("\n");
          execFile("osascript", ["-e", script], { timeout: 850 }, done);
        } else if (process.platform === "win32") {
          const ps = [
            'Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes;',
            '$root = [System.Windows.Automation.AutomationElement]::FocusedElement;',
            'while ($root -and $root.Current.ControlType -ne [System.Windows.Automation.ControlType]::Window) { $root = [System.Windows.Automation.TreeWalker]::ControlViewWalker.GetParent($root) }',
            'if (-not $root) { $root = [System.Windows.Automation.AutomationElement]::RootElement }',
            '$cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::IsControlElementProperty, $true);',
            '$n = 0;',
            'foreach ($e in $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)) {',
            '  $n++; if ($n -gt 400) { break }',
            '  if ($e.Current.IsOffscreen) { continue }',
            '  $r = $e.Current.BoundingRectangle;',
            '  if ($e.Current.Name) { "{0}`t{1}`t{2}`t{3}" -f $e.Current.Name, [int]($r.X + $r.Width/2), [int]($r.Y + $r.Height/2), $e.Current.ControlType.ProgrammaticName }',
            '}',
          ].join(" ");
          execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { timeout: 850, windowsHide: true }, done);
        } else {
          clearTimeout(timer);
          resolve(finish([]));
        }
      } catch { clearTimeout(timer); resolve(finish([])); }
    });
  }

  async function captureDiveFrame(profile, display) {
    const aspect = display.size.height / Math.max(1, display.size.width);
    let sources;
    try {
      sources = await desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: { width: profile.frameWidth, height: Math.round(profile.frameWidth * aspect) },
      });
    } catch {
      // Older/weaker machines (early Windows 10, macOS 11) can refuse large
      // captures — retry once smaller instead of failing the dive.
      sources = await desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: { width: 960, height: Math.round(960 * aspect) },
      });
    }
    const source = sources.find((s) => String(s.display_id) === String(display.id)) || sources[0];
    if (!source || source.thumbnail.isEmpty()) throw new Error("Venus Dive could not capture the screen. Check the Screen Recording permission (Mac) and try again.");
    const img = source.thumbnail;
    const size = img.getSize();
    const sample = img.resize({ width: profile.diffSampleWidth });
    const sampleSize = sample.getSize();
    return {
      jpegBase64: img.toJPEG(profile.jpegQuality).toString("base64"),
      width: size.width, height: size.height, img,
      sampleBitmap: sample.toBitmap(), sampleWidth: sampleSize.width, sampleHeight: sampleSize.height,
    };
  }

  const describeAction = (a) =>
    a.type === "click" ? "Clicking" + (a.label ? " “" + a.label + "”" : "") + "…"
    : a.type === "type" ? "Typing…"
    : a.type === "scroll" ? "Scrolling…"
    : a.type === "key" ? "Pressing " + a.key + "…"
    : a.type === "open_app" ? "Opening " + a.name + "…"
    : a.type === "wait" ? "Waiting for the screen…"
    : "Working…";


  function makeExecutor() {
    const display = screen.getPrimaryDisplay();
    const sf = process.platform === "win32" ? display.scaleFactor || 1 : 1;
    const bounds = { x: Math.round(display.bounds.x * sf), y: Math.round(display.bounds.y * sf), width: Math.round(display.bounds.width * sf), height: Math.round(display.bounds.height * sf) };
    return createExecutor({ platform: process.platform, bounds, shell });
  }
  // Instant plan chalao: koi capture nahi, koi model nahi, koi server nahi.
  async function executeFastPlan(plan, executor, alreadyKeys) {
    const done = new Set(alreadyKeys || []);
    const items = plan.items.filter((i) => !done.has(i.key));
    if (!items.length) return { ok: true, already: true };
    if (diveCore.safetyGate(items.map((i) => i.action), "").needsConfirm)
      return { ok: false, error: "That step needs your OK first." };
    sendDive({ type: "status", text: items.map((i) => i.status).join(" "), state: "working" });
    const r = await executor.executeBatch(items.map((i) => i.action), {
      gapMs: 0,
      onAction: (a) => sendDive({ type: "status", text: describeAction(a), state: "working" }),
    });
    if (r.ok) dive.workedActions += items.length;
    return r;
  }
  // Run khatm hote-hote naya command aa gaya ho to use kho mat do:
  // agla run turant shuru karo (unlimited follow-up, Prince 1 Jan).
  function schedulePendingAfterRun() {
    // Pending hai matlab command stop ke BAAD aaya hai — use chalao.
    const pending = dive.pendingFast;
    const redirect = dive.redirectText;
    if (!pending && !redirect) return;
    dive.pendingFast = null; dive.redirectText = null;
    const last = dive.lastRun || {};
    setImmediate(() => {
      if (!dive.running)
        void runDive({ command: pending ? pending.text : redirect, model: last.model, provider: last.provider, speed: last.speed || "fast", custom: last.custom || null });
    });
  }

  async function runDive({ command, model, provider, speed, prepHistory, custom, fromChat = false }) {
    if (dive.running) return { ok: false, error: "Venus Dive is already working. Press STOP first." };
    let text = String(command || "").trim().slice(0, 2000);
    if (!text) return { ok: false, error: "Type or speak a command first." };
    dive.lastRun = { model, provider, speed, custom };
    // Bolte hi kaam: poora command safe open/search hai to model/screen/
    // server ka wait hi nahi — seedha kholo, phir Listening par wapas.
    const instant = diveCore.fastDivePlan(text);
    if (instant) {
      dive.running = true;
      dive.stopFlag = false;
      dive.lastError = null;
      dive.workedActions = 0;
      dive.sessionId = "dive-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
      dive.startedAt = Date.now();
      dive.executor = makeExecutor();
      let plan = instant;
      let announce = fromChat;
      let prepKeys = (Array.isArray(prepHistory) ? prepHistory : []).map((e) => e && e.key).filter(Boolean);
      let fallThrough = false;
      try {
        while (plan) {
          const r = await executeFastPlan(plan, dive.executor, prepKeys);
          prepKeys = [];
          if (!r.ok) {
            if (r.stopped || dive.stopFlag) sendDive({ type: "stopped" });
            else {
              sendDive({ type: "error", text: r.error || "That step failed.", permission: r.permission || null });
              if (announce) diveSummaryToChat("error", r.error || "That step failed.", { restore: false });
            }
            return { ok: true };
          }
          if (dive.stopFlag) { sendDive({ type: "stopped" }); return { ok: true }; }
          // Ek step ke baad dusra command: queue se turant, bina ruke.
          plan = dive.pendingFast ? dive.pendingFast.plan : null;
          dive.pendingFast = null;
          announce = false;
        }
        if (dive.redirectText) {
          // Fast ke beech model wala command aaya: wahi text lekar neeche
          // model loop me jao, run band karke dobara shuru mat karo.
          text = dive.redirectText;
          dive.redirectText = null;
          fallThrough = true;
        } else {
          sendDive({ type: "done", text: instant.summary });
          if (announce) diveSummaryToChat("done", instant.summary, { restore: false });
          return { ok: true };
        }
      } finally {
        if (!fallThrough) {
          dive.running = false;
          dive.executor = null;
          schedulePendingAfterRun();
        }
      }
    }
    if (!auth || !auth.token) { failDive("Sign in to AgenticVenus first, then dive again."); return { ok: false, error: "Sign in first." }; }
    const freeModel = String(provider || "").toLowerCase() === "opencodefree";
    if (!freeModel && (!auth.supabaseUrl || !auth.anonKey)) { failDive("Venus Dive is not set up in this app build yet. Owner: finish the Supabase postman setup, then reopen the app."); return { ok: false, error: "Venus Dive is not set up yet." }; }
    const profile = diveCore.speedProfile(speed);
    const display = screen.getPrimaryDisplay();
    const sf = process.platform === "win32" ? display.scaleFactor || 1 : 1;
    const bounds = { x: Math.round(display.bounds.x * sf), y: Math.round(display.bounds.y * sf), width: Math.round(display.bounds.width * sf), height: Math.round(display.bounds.height * sf) };
    dive.running = true;
    dive.stopFlag = false;
    dive.lastError = null;
    dive.workedActions = 0;
    dive.sessionId = "dive-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
    dive.startedAt = Date.now();
    const bucket = dive.inChat ? "in-chat" : "standalone";
    dive.redirectText = null;
    dive.executor = createExecutor({ platform: process.platform, bounds, shell });
    const prep = Array.isArray(prepHistory) ? prepHistory.slice(-6) : [];
    // Seed history so the model knows what streaming prep already opened and continues from
    // there; if the finished command contradicts the prep, the command wins (redirect logic).
    const history = prep.map((e) => ({
      step: -1,
      actions: ["prep:already opened " + e.label + " while the user was speaking — do not repeat it; follow the final command if it asks for something else"],
    }));
    const pipeline = diveCore.createFramePipeline(profile);
    // Skydive jaisa: ek kharab reply = dive khatm nahi. Repair retry +
    // image reject ho to elements-only mode (free vision gateway jad, 1 Jan).
    let repairTries = 0, repairNote = null, noImageMode = false;
    const telemetry = diveCore.createTelemetry();
    if (prep.length) telemetry.notePrep(prep[prep.length - 1].latencyMs);
    let latestFrame = null;      // newest captured frame (jpeg + sample), replaced continuously
    let newestFrame = null;      // newest capture even when unchanged (verification look)
    let prevSample = null;
    let captureAlive = true;
    let captureFailures = 0;
    let lastTelemetryAt = 0;

    // ---- LIVE VIDEO STREAM: capture runs on its own clock, never waits for the model ----
    // Frames flow into the pipeline; unchanged ones are skipped, changed ones replace any
    // pending frame (latest wins). The step loop below only ever sends the newest frame.
    const captureLoop = (async () => {
      const frameMs = Math.max(50, Math.round(1000 / profile.captureFps));
      while (captureAlive && !dive.stopFlag) {
        const started = Date.now();
        try {
          const frame = await captureDiveFrame(profile, display);
          captureFailures = 0;
          let ratio = null;
          let crop = null;
          if (prevSample) {
            const diff = diveCore.frameDiff(prevSample, frame.sampleBitmap, frame.sampleWidth, frame.sampleHeight, { threshold: profile.diffThreshold });
            ratio = diff.ratio;
            crop = diveCore.cropFromDiff(diff.box, frame.sampleWidth, frame.sampleHeight);
          }
          prevSample = frame.sampleBitmap;
          // Changed-region crop: send only the part that moved (full-screen
          // coordinates are restored by the prompt), never the whole screen
          // again for a small change.
          if (crop && frame.img) {
            try {
              const cx = Math.round((crop.x / 1000) * frame.width);
              const cy = Math.round((crop.y / 1000) * frame.height);
              const cw = Math.max(1, Math.round((crop.w / 1000) * frame.width));
              const ch = Math.max(1, Math.round((crop.h / 1000) * frame.height));
              frame.jpegBase64 = frame.img.crop({ x: cx, y: cy, width: cw, height: ch }).toJPEG(profile.jpegQuality).toString("base64");
              frame.crop = crop;
            } catch { frame.crop = null; }
          }
          const force = Boolean(dive.redirectText);
          if (!captureAlive || dive.stopFlag) break;
          const offered = pipeline.offer(started, ratio, force);
          newestFrame = { ...frame, seq: offered.seq, capturedAt: started, changedRatio: ratio };
          if (offered.accepted) latestFrame = newestFrame;
          telemetry.noteCapture(started);
          if (started - lastTelemetryAt > 700) {
            lastTelemetryAt = started;
            const t = telemetry.snapshot(started);
            sendDive({ type: "telemetry", live: true, fps: t.fps, latencyMs: t.latencyMs, prepMs: t.prepMs, model, speed: profile.label });
          }
        } catch (err) {
          captureFailures += 1;
          if (captureFailures === 3) sendDive({ type: "status", text: "Screen capture is struggling — retrying smaller…", state: "watching" });
          if (captureFailures >= 12) {
            dive.lastError = (err && err.message) || "Venus Dive could not capture the screen.";
            sendDive({ type: "error", text: dive.lastError, permission: divePermissionNote() ? "screen" : null });
            dive.stopFlag = true;
            break;
          }
        }
        const wait = frameMs - (Date.now() - started);
        if (wait > 0) await diveSleep(wait);
      }
    })();

    const waitForFrame = async (forceFresh) => {
      // Prefer a changed frame, but an unchanged screen is also an answer (the click did
      // nothing): after a short settle, send the newest capture instead of waiting 12 s.
      const settleMs = profile.id === "fast" ? 350 : 700;
      const startedAt = Date.now();
      for (let i = 0; i < 600; i++) {
        if (dive.stopFlag) return null;
        const taken = pipeline.take(Date.now());
        if (taken && !taken.stale && latestFrame && latestFrame.seq === taken.seq) return { meta: taken, frame: latestFrame };
        if (taken && taken.stale) continue; // dropped; a fresher capture is already coming
        if ((forceFresh || Date.now() - startedAt > settleMs) && newestFrame) {
          return { meta: { seq: newestFrame.seq, capturedAt: newestFrame.capturedAt, changedRatio: newestFrame.changedRatio }, frame: newestFrame };
        }
        await diveSleep(20); // poll fast: a fresh frame should never wait on our sleep
      }
      return newestFrame ? { meta: { seq: newestFrame.seq, capturedAt: newestFrame.capturedAt, changedRatio: null }, frame: newestFrame } : null;
    };

    try {
      sendDive({ type: "status", text: "Live — watching your screen…", state: "watching" });
      // Unlimited steps (Prince 1 Jan): step cap nahi — kaam done/stop/
      // approval/blocked par hi rukega, ginati par nahi.
      for (let step = 0; ; step++) {
        if (dive.stopFlag) { sendDive({ type: "stopped" }); return { ok: true }; }
        if (dive.pendingFast) {
          const pending = dive.pendingFast;
          dive.pendingFast = null;
          if (dive.executor) dive.executor.clearInterrupt();
          const r = await executeFastPlan(pending.plan, dive.executor, []);
          if (!r.ok) {
            if (r.stopped || dive.stopFlag) sendDive({ type: "stopped" });
            else sendDive({ type: "error", text: r.error || "That step failed.", permission: r.permission || null });
            return { ok: true };
          }
          // Fast follow-up ke baad bhi naya command queue me ho sakta hai.
          if (dive.pendingFast || dive.redirectText) { step -= 1; continue; }
          sendDive({ type: "done", text: pending.plan.summary });
          return { ok: true };
        }
        if (history.length > 60) history.splice(0, history.length - 60);
        const redirect = dive.redirectText;
        if (redirect) {
          dive.redirectText = null;
          text = (text + " — update: " + redirect).slice(0, 2000);
          history.push({ step, actions: ["redirect:" + redirect.slice(0, 80)] });
          if (dive.executor) dive.executor.clearInterrupt();
        }
        const generation = dive.generation;
        // Elements frame ke saath parallel: model call se pehle serial
        // 900ms ka wait nahi (speed, Prince 1 Jan).
        const elementsPromise = collectElementMap(display).catch(() => []);
        let got = await waitForFrame(step === 0 || Boolean(redirect)); // retry par naya frame
        if (!got || dive.stopFlag) { if (dive.stopFlag) sendDive({ type: "stopped" }); else failDive("Venus Dive could not capture the screen. Check the Screen Recording permission (Mac) and try again.", divePermissionNote() ? "screen" : null); return { ok: true }; }
        if (generation !== dive.generation) { step -= 1; continue; } // redirected while waiting: never act on the old plan
        sendDive({ type: "status", text: step === 0 ? "Looking at your screen…" : "Checking the result…", state: "working" });
        let reply = null;
        // Pipelined request with reconnect: network drops retry with backoff; a voice redirect
        // or STOP aborts instantly and the stale reply is discarded by generation check.
        for (let attempt = 0; attempt < 4 && !reply; attempt++) {
          try {
            // Retry par purana frame nahi: capture loop ka sabse naya frame.
            if (attempt > 0 && newestFrame && newestFrame.seq !== got.meta.seq)
              got = { meta: { seq: newestFrame.seq, capturedAt: newestFrame.capturedAt, changedRatio: newestFrame.changedRatio }, frame: newestFrame };
            if (freeModel) {
              // Free model (Prince 1 Jan): engine isi PC par hai, key hai hi
              // nahi — step postman nahi, local OpenCode se chalega, exact
              // chat model par. Frame temp JPEG bankar model ko jata hai.
              if (typeof deps.freeDiveStep !== "function")
                throw new Error("Free models are not ready in this build yet. Update AgenticVenus, then dive again.");
              const sentAtFree = Date.now();
              const prompt = diveCore.buildLocalDivePrompt({
                command: text, history, step, redirect, crop: got.frame.crop || null,
                context: (dive.inChat || dive.lastInChat) ? (dive.inChat || dive.lastInChat).context : null,
                agentName: (dive.inChat || dive.lastInChat) ? (dive.inChat || dive.lastInChat).agentName : null,
                elements: noImageMode ? await elementsPromise : await Promise.race([elementsPromise, diveSleep(350).then(() => [])]),
                screen: { width: display.size.width, height: display.size.height },
                noImage: noImageMode, repair: repairNote,
              });
              // Redirect/stop par free model call bhi turant abort: pehle
              // ye 50s tak atka rehta tha aur follow-up sunai hi nahi deta tha.
              const freeCtrl = new AbortController();
              dive.abortCtrl = freeCtrl;
              const fr = await Promise.race([
                deps.freeDiveStep({ model, prompt, imageBase64: noImageMode ? null : got.frame.jpegBase64, timeoutMs: Math.min(profile.stepTimeoutMs, 20000), signal: freeCtrl.signal }),
                new Promise((_, reject) => freeCtrl.signal.addEventListener("abort", () => reject(Object.assign(new Error("redirected"), { name: "AbortError" })), { once: true })),
              ]).finally(() => { if (dive.abortCtrl === freeCtrl) dive.abortCtrl = null; });
              telemetry.noteLatency(Date.now() - sentAtFree);
              if (!fr || !fr.ok) {
                const msg = (fr && fr.error) || "The free model could not answer right now. Try again.";
                // Free gateway image reject karta hai (research: opencode
                // issue, vision advertised par upstream mana) — dive maro
                // mat, elements-only mode me wahi model chalao.
                if (!noImageMode && /cannot see the screen/i.test(msg)) {
                  noImageMode = true;
                  sendDive({ type: "status", text: "Working from the screen elements…", state: "working" });
                  continue;
                }
                throw Object.assign(new Error(msg), {
                  code: /limit is used up|cannot see the screen|not available any more/i.test(msg) ? "FREE_FINAL" : "MODEL_BUSY",
                });
              }
              reply = fr.text;
              continue;
            }
            const token = auth && auth.token;
            const ctrl = new AbortController();
            dive.abortCtrl = ctrl;
            const timer = setTimeout(() => ctrl.abort(), profile.stepTimeoutMs);
            const sentAt = Date.now();
            const r = await fetchFn(postmanBase() + "/venus-dive/step", {
              method: "POST",
              headers: { "Content-Type": "application/json", Authorization: "Bearer " + token, apikey: auth.anonKey },
              body: JSON.stringify(diveCore.buildStepRequest({
                command: text, model, provider, speed: profile.id, step, history, redirect, prepHistory: prep,
                frame: { width: got.frame.width, height: got.frame.height, data: got.frame.jpegBase64 },
                display: { width: display.size.width, height: display.size.height, scaleFactor: display.scaleFactor },
                stream: { frameSeq: got.meta.seq, capturedAt: got.meta.capturedAt, changedRatio: got.meta.changedRatio },
                bucket, sessionId: dive.sessionId,
                chatId: (dive.inChat || dive.lastInChat) ? (dive.inChat || dive.lastInChat).chatId : null,
                context: (dive.inChat || dive.lastInChat) ? (dive.inChat || dive.lastInChat).context : null,
                agentName: (dive.inChat || dive.lastInChat) ? (dive.inChat || dive.lastInChat).agentName : null,
                elements: await Promise.race([elementsPromise, diveSleep(350).then(() => [])]),
                crop: got.frame.crop || null,
                ...(custom || {}),
              })),
              signal: ctrl.signal,
            }).finally(() => clearTimeout(timer));
            telemetry.noteLatency(Date.now() - sentAt);
            if (r.status === 404 || r.status === 501) throw new Error("Venus Dive is not switched on in the postman yet. Owner: deploy the updated postman (Supabase Edge Function), then dive again.");
            const j = await r.json().catch(() => ({}));
            if (!r.ok) throw Object.assign(new Error(j.error || ("Venus Dive step failed (" + r.status + ").")), { status: r.status, code: j.code || "" });
            reply = j;
            if (j.dive) sendDive({ type: "telemetry", minutesLeft: j.dive.minutesLeft, warn1Min: j.dive.warn1Min, sessionCapMinutes: j.dive.sessionCapMinutes });
          } catch (err) {
            if (dive.stopFlag) { sendDive({ type: "stopped" }); return { ok: true }; }
            if (generation !== dive.generation) break; // redirected: discard, loop re-looks fresh
            const networky = err && (err.name === "TypeError" || /fetch|network|ECONN|socket/i.test(err.message || ""));
            // Busy model / timeout / network: khud dobara koshish, backoff
            // ke saath (30 Dec: ek timeout = poora dive fail). Server apne
            // backup model bhi chalata hai; ye uske upar ki safety hai.
            const busy = err && err.code !== "FREE_FINAL" && (err.name === "AbortError" || err.code === "MODEL_BUSY"
              || [408, 429, 502, 503, 504].includes(Number(err.status))
              || /high demand|overloaded|rate.?limit|took too long/i.test(err.message || ""));
            if ((networky || busy) && attempt < (freeModel ? 1 : 3)) {
              sendDive({ type: "status", text: networky ? "Connection dropped — reconnecting…" : "Model busy — trying again…", state: "working" });
              await diveSleep([700, 1500, 3000][attempt] || 3000);
              continue;
            }
            failDive(err && err.name === "AbortError"
              ? "That step took too long even after retrying. No dive minutes were used for it — dive again in a moment."
              : (err.message || "Venus Dive could not reach the server."));
            return { ok: true };
          } finally {
            if (dive.abortCtrl && dive.abortCtrl.signal.aborted) dive.abortCtrl = null;
          }
        }
        if (!reply) continue; // redirected mid-request: next loop uses the new instruction
        if (generation !== dive.generation) continue; // stale reply after redirect: never act on it
        const parsed = diveCore.parseActions(reply);
        if (parsed.done) { sendDive({ type: "done", text: parsed.summary || parsed.say || "Done." }); diveSummaryToChat("done", parsed.summary || parsed.say || "Done."); return { ok: true }; }
        if (parsed.status === "blocked" || parsed.status === "stuck") {
          // Ek stuck reply par dive nahi marega: fresh frame + repair note
          // ke saath dobara, phir elements-only, tab jaakar saaf fail.
          if (repairTries < 2) {
            repairTries += 1;
            if (repairTries === 2 && freeModel) noImageMode = true;
            repairNote = parsed.say || "you replied " + parsed.status + " without an action";
            history.push({ step, actions: ["repair:previous reply was " + parsed.status + "; try a concrete next action or open_app"] });
            sendDive({ type: "status", text: "Trying another way…", state: "working" });
            step -= 1; continue;
          }
          failDive("Venus Dive could not finish this step on this model. Try again, or pick a stronger vision model in the chat.");
          return { ok: true };
        }
        // No partial batches: one unusable action stops the whole step before anything runs.
        const unusable = parsed.errors.length > 0
          || parsed.actions.some((a) => a.type === "drag" && process.platform === "darwin")
          || parsed.actions.some((a) => a.type === "open_app" && !validateOpenTarget(a.name, process.platform).ok);
        if (unusable || !parsed.actions.length) {
          if (repairTries < 2) {
            repairTries += 1;
            repairNote = (parsed.errors || []).join("; ") || "no usable actions";
            history.push({ step, actions: ["repair:previous reply unusable (" + repairNote.slice(0, 80) + "); send valid JSON actions only"] });
            sendDive({ type: "status", text: "Trying another way…", state: "working" });
            step -= 1; continue;
          }
          failDive("Your chat model sent a step Venus Dive could not use safely. Try again, or pick a stronger vision model in the chat.");
          return { ok: true };
        }
        repairTries = 0; repairNote = null;
        if (parsed.say) sendDive({ type: "status", text: parsed.say, state: parsed.needsApproval ? "approval" : "working" });
        let stepApproved = false;
        if (parsed.needsApproval) {
          const approved = await askDiveConfirm([parsed.approvalReason || "This step needs your approval before it happens."]);
          if (generation !== dive.generation) continue;
          if (!approved || dive.stopFlag) { sendDive({ type: "stopped" }); return { ok: true }; }
          stepApproved = true; // the batch gate below must not ask a second time for the same step
        }
        history.push({ step, actions: parsed.actions.map((a) => a.type + (a.label ? ":" + a.label : "")) });
        for (const batch of diveCore.batchActions(parsed.actions, text)) {
          if (dive.stopFlag) { sendDive({ type: "stopped" }); return { ok: true }; }
          if (generation !== dive.generation) break; // voice redirect mid-batch
          const gate = diveCore.safetyGate(batch, text);
          if (gate.needsConfirm && !stepApproved) {
            sendDive({ type: "status", text: "Paused for your OK.", state: "approval" });
            const approved = await askDiveConfirm(gate.reasons);
            if (generation !== dive.generation) break;
            if (!approved || dive.stopFlag) { sendDive({ type: "stopped" }); return { ok: true }; }
          }
          const r = await dive.executor.executeBatch(batch, {
            onAction: (a) => {
              if (a.type === "annotate") sendDive({ type: "annotate", x: a.x, y: a.y, w: a.w, h: a.h, label: a.label });
              else if (a.type !== "done") sendDive({ type: "status", text: describeAction(a), state: "working" });
            },
          });
          if (r.ok) dive.workedActions += batch.filter((a) => a.type !== "annotate" && a.type !== "wait").length;
          if (!r.ok) {
            if (r.interrupted || generation !== dive.generation) break; // redirect: re-look, do not error
            if (r.stopped || dive.stopFlag) sendDive({ type: "stopped" });
            else failDive(r.error || "That step failed.", r.permission || null);
            return { ok: true };
          }
        }
        if (parsed.done && generation === dive.generation) { sendDive({ type: "done", text: parsed.summary || "Done." }); return { ok: true }; }
        if (profile.intervalMs) await diveSleep(profile.intervalMs);
      }
    } catch (err) {
      failDive((err && err.message) || "Venus Dive hit a problem. Try again.");
      return { ok: true };
    } finally {
      captureAlive = false;
      dive.running = false;
      void endDiveSessionServer();
      if (dive.stopFlag) diveSummaryToChat(dive.lastError ? "error" : "stopped", dive.lastError || undefined);
      dive.executor = null;
      dive.abortCtrl = null;
      void captureLoop.catch(() => {});
      schedulePendingAfterRun();
    }
    // (one run at a time is enforced by dive.running + the IPC guard below)
  }

  function registerDiveShortcut() {
    if (!globalShortcut) return;
    const toggle = () => { if (diveWin && !diveWin.isDestroyed() && diveWin.isVisible()) closeDive(); else openDive(); };
    const primary = process.platform === "darwin" ? "Command+Space" : "Control+Space";
    let ok = false;
    try { ok = globalShortcut.register(primary, toggle) && globalShortcut.isRegistered(primary); } catch { ok = false; }
    if (ok) { dive.shortcutAccel = primary; dive.shortcut = process.platform === "darwin" ? "Cmd+Space" : "Ctrl+Space"; return; }
    try { ok = globalShortcut.register("Control+Alt+Space", toggle) && globalShortcut.isRegistered("Control+Alt+Space"); } catch { ok = false; }
    dive.shortcutAccel = ok ? "Control+Alt+Space" : null;
    dive.shortcut = ok ? "Ctrl+Alt+Space" : null;
  }


  // ---- wiring (called by local-main.js) ----
  function setAuth(input) {
    const checked = validateDiveAuth(input);
    if (!checked.ok) return checked;
    auth = checked.auth; // memory only; never logged or persisted
    return { ok: true };
  }
  function startDive(ctx) {
    const clean = ctx && typeof ctx === "object" ? ctx : null;
    if (clean && clean.bucket === "in-chat") {
      if (!auth || !auth.token)
        return { ok: false, error: "Sign in to AgenticVenus first, then tap Venus Dive again." };
      if (String(clean.provider || "").toLowerCase() !== "opencodefree" && (!auth.supabaseUrl || !auth.anonKey))
        return { ok: false, error: "Venus Dive is not set up in this app build yet. Owner: finish the Supabase postman setup, then reopen the app." };
    }
    try { return openDive(clean); }
    catch (e) { log("dive open failed: " + (e && e.message)); return { ok: false, error: "Venus Dive could not open on this computer. Close and reopen AgenticVenus, then try again." }; }
  }
  function register(ipcMain, isOwnSender) {
    const own = (e) => { try { return Boolean(isOwnSender && isOwnSender(e)); } catch { return false; } };
    ipcMain.handle("venus:setDiveAuth", (e, input) => (own(e) ? setAuth(input) : { ok: false, error: "Not allowed." }));
    // The page may only OPEN the overlay (and push its own token). Commands,
    // confirm and stop are accepted only from the local overlay window.
    ipcMain.handle("venus:startDive", (e, ctx) => (own(e) ? startDive(ctx) : { ok: false, error: "Not allowed." }));
    const fromDive = (e) => Boolean(diveWin && !diveWin.isDestroyed() && e.sender === diveWin.webContents);
    ipcMain.handle("dive:command", (e, o) => {
      if (!fromDive(e)) return { ok: false, error: "Not allowed." };
      if (dive.running) return { ok: false, error: "Venus Dive is still working or stopping. Press STOP, wait a moment, then dive again." };
      const { apiKey: _k, customBaseUrl: _u, customName: _n, custom: _c, ...safe } = o || {};
      // Voice/typed command: chat wala model+provider hi chale, overlay se
      // provider gir bhi jaye to (30 Dec jad).
      if (!safe.model && dive.lastInChat) safe.model = dive.lastInChat.model;
      if (!safe.provider && dive.lastInChat) safe.provider = dive.lastInChat.provider;
      void runDive({ ...safe, prepHistory: takePrepHistory(), custom: dive.inChatCustom });
      return { ok: true };
    });
    ipcMain.handle("dive:prep", (e, text) => (fromDive(e) ? prepDive(text) : { ok: false, error: "Not allowed." }));
    ipcMain.handle("dive:prepClear", (e) => { if (fromDive(e) && !dive.running) clearPrep(); return { ok: true }; });
    ipcMain.handle("dive:stop", (e) => { if (fromDive(e)) stopDive(); return { ok: true }; });
    ipcMain.handle("dive:redirect", (e, text) => (fromDive(e) ? redirectDive(text) : { ok: false }));
    ipcMain.handle("dive:voiceNative", (e, on) => {
      if (!fromDive(e)) return { ok: false };
      if (on) return startNativeVoice();
      stopNativeVoice(); return { ok: true };
    });
    ipcMain.handle("dive:close", (e) => { if (fromDive(e)) closeDive(); return { ok: true }; });
    ipcMain.handle("dive:confirm", (e, approved) => {
      if (fromDive(e) && dive.confirmResolve) { const resolve = dive.confirmResolve; dive.confirmResolve = null; resolve(Boolean(approved)); }
      return { ok: true };
    });
    // Approval/error card khule to window bada, warna bas chhota pill.
    ipcMain.handle("dive:resize", (e, expanded) => {
      if (!fromDive(e)) return { ok: false };
      try {
        const wa = screen.getPrimaryDisplay().workArea;
        const width = Math.min(expanded ? 420 : 240, wa.width - 24);
        const height = expanded ? 320 : 132;
        diveWin.setBounds({ width, height, x: Math.round(wa.x + (wa.width - width) / 2), y: wa.y + 10 });
      } catch { /* pill waisa hi rahega */ }
      return { ok: true };
    });
    ipcMain.handle("dive:state", (e) => (fromDive(e) ? { shortcut: dive.shortcut, running: dive.running, permission: divePermissionNote() } : null));
  }
  function dispose() {
    try { stopNativeVoice(); } catch { /* quitting anyway */ }
    try { stopDive(); } catch { /* quitting anyway */ }
    try { if (diveWin && !diveWin.isDestroyed()) diveWin.close(); } catch { /* ignore */ }
    try { if (globalShortcut && dive.shortcutAccel) globalShortcut.unregister(dive.shortcutAccel); } catch { /* ignore */ }
    auth = null;
  }
  return { register, startDive, setAuth, registerShortcut: registerDiveShortcut, dispose,
           _state: () => ({ running: dive.running, hasAuth: Boolean(auth && auth.token), shortcut: dive.shortcut }) };
}

module.exports = { createDive, validateDiveAuth };
