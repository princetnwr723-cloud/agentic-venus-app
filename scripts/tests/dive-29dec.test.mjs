// Venus Dive fix guards (29 Dec 2026): desktop engine wired into the
// shipped local-main, token bridge memory-only, postman step/end mirror,
// errors surfaced in the chat UI. Mocks only — no Electron, no network.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const root = join(import.meta.dirname, "..", "..");
const read = (p) => readFileSync(join(root, p), "utf8");
const { createDive, validateDiveAuth } = require("../../desktop/lib/dive-main.js");
import {
  handleRequest, validateDiveStepBody, parseDiveModelReply,
  applyDiveSafetyGatePure, diveMinutesState, diveExhaustedMessagePure,
} from "../../supabase/functions/postman/index.ts";

const AUTH = {
  token: "header.payload.signature",
  supabaseUrl: "https://example.supabase.co",
  anonKey: "anon-public-key",
};

test("dive auth validation: good push accepted, bad rejected, token never echoed", () => {
  const ok = validateDiveAuth(AUTH);
  assert.equal(ok.ok, true);
  assert.equal(ok.auth.supabaseUrl, "https://example.supabase.co");
  for (const bad of [
    null, {}, { ...AUTH, token: "" }, { ...AUTH, token: "has space" },
    { ...AUTH, supabaseUrl: "https://evil.example.com" },
    { ...AUTH, supabaseUrl: "http://example.supabase.co" },
    { ...AUTH, anonKey: "" },
  ]) {
    const r = validateDiveAuth(bad);
    assert.equal(r.ok, false, JSON.stringify(bad));
    assert.ok(r.error.length > 10);
    assert.ok(!JSON.stringify(r).includes(AUTH.token));
  }
});

function mockDesktop(fetchImpl) {
  const handlers = new Map();
  const overlayEvents = [];
  const summaryEvents = [];
  const mainWin = {
    isDestroyed: () => false, isVisible: () => true, isMinimized: () => false,
    minimize() {}, restore() {}, show() {}, focus() {},
    webContents: { send: (ch, ev) => summaryEvents.push([ch, ev]) },
  };
  class MockWindow {
    constructor(opts) {
      this.opts = opts;
      this._loadCb = null;
      this.webContents = {
        send: (ch, ev) => overlayEvents.push([ch, ev]),
        once: (ev, cb) => { if (ev === "did-finish-load") this._loadCb = cb; },
        on: () => {}, setWindowOpenHandler: () => {},
      };
      MockWindow.instances.push(this);
    }
    isDestroyed() { return false; }
    on() {}
    show() {} focus() {} close() {}
    setAlwaysOnTop() {}
    loadFile() { queueMicrotask(() => this._loadCb && this._loadCb()); return Promise.resolve(); }
  }
  MockWindow.instances = [];
  const thumb = {
    isEmpty: () => false,
    getSize: () => ({ width: 1024, height: 640 }),
    resize: ({ width }) => ({
      getSize: () => ({ width, height: Math.round(width * 0.625) }),
      toBitmap: () => Buffer.alloc(width * Math.round(width * 0.625) * 4),
    }),
    toJPEG: () => Buffer.from("jpegbytes"),
    crop: () => thumb,
  };
  const dive = createDive({
    BrowserWindow: MockWindow,
    screen: { getPrimaryDisplay: () => ({
      id: 1, scaleFactor: 1,
      workArea: { x: 0, y: 0, width: 1440, height: 900 },
      bounds: { x: 0, y: 0, width: 1440, height: 900 },
      size: { width: 1440, height: 900 },
    }) },
    shell: { openExternal: async () => {} },
    desktopCapturer: { getSources: async () => [{ display_id: "1", thumbnail: thumb }] },
    globalShortcut: { register: () => false, isRegistered: () => false, unregister: () => {} },
    systemPreferences: undefined,
    fetch: fetchImpl,
    getMainWindow: () => mainWin,
    log: () => {},
  });
  dive.register(
    { handle: (ch, fn) => handlers.set(ch, fn) },
    (e) => e.sender === mainWin.webContents,
  );
  return { dive, handlers, overlayEvents, summaryEvents, mainWin, MockWindow };
}

test("desktop click flow: auth push -> startDive opens pill, auto-runs, postman step, summary to chat", async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push([String(url), opts]);
    if (String(url).endsWith("/venus-dive/end"))
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    return { ok: true, status: 200, json: async () => ({
      status: "done", annotation: "Opened it for you.", actions: [],
      dive: { minutesLeft: 199, warn1Min: false, sessionCapMinutes: 15 },
    }) };
  };
  const { handlers, overlayEvents, summaryEvents, mainWin, MockWindow } = mockDesktop(fetchImpl);
  const own = { sender: mainWin.webContents };

  // No auth yet: clear error, no window, nothing swallowed.
  const noAuth = await handlers.get("venus:startDive")(own, {
    bucket: "in-chat", chatId: "chat1", agentName: "Main", context: "ctx", command: "Open notes",
  });
  assert.equal(noAuth.ok, false);
  assert.match(noAuth.error, /Sign in/);
  assert.equal(MockWindow.instances.length, 0);

  // Stranger sender cannot push auth or start a dive.
  assert.equal((await handlers.get("venus:setDiveAuth")({ sender: {} }, AUTH)).ok, false);
  assert.equal((await handlers.get("venus:startDive")({ sender: {} }, { bucket: "in-chat" })).ok, false);

  assert.equal((await handlers.get("venus:setDiveAuth")(own, AUTH)).ok, true);
  const started = await handlers.get("venus:startDive")(own, {
    bucket: "in-chat", chatId: "chat1", agentName: "Main", context: "ctx", command: "Open notes",
  });
  assert.equal(started.ok, true);
  assert.equal(MockWindow.instances.length, 1);

  // Auto-run: step POST to the postman (never /api), then summary to chat.
  const deadline = Date.now() + 4000;
  while (!summaryEvents.length && Date.now() < deadline)
    await new Promise((r) => setTimeout(r, 25));
  assert.equal(summaryEvents.length, 1);
  assert.equal(summaryEvents[0][0], "venus:diveSummary");
  assert.equal(summaryEvents[0][1].chatId, "chat1");
  assert.match(summaryEvents[0][1].text, /Venus Dive finished/);

  const step = calls.find(([u]) => u.endsWith("/venus-dive/step"));
  assert.ok(step, "postman step called");
  assert.equal(step[0], "https://example.supabase.co/functions/v1/postman/venus-dive/step");
  assert.equal(step[1].headers.Authorization, `Bearer ${AUTH.token}`);
  assert.equal(step[1].headers.apikey, AUTH.anonKey);
  const body = JSON.parse(step[1].body);
  assert.equal(body.bucket, "in-chat");
  assert.equal(body.chatId, "chat1");
  assert.equal(body.command, "Open notes");
  assert.ok(body.frame.data.length > 0);
  assert.ok(overlayEvents.some(([, ev]) => ev.type === "done"));
  assert.ok(calls.some(([u]) => u.endsWith("/venus-dive/end")), "session ended on server");
});

test("postman dive pure logic mirrors the website route", () => {
  const good = validateDiveStepBody({
    command: "Open Chrome", frame: { data: "aGVsbG8=", mediaType: "image/jpeg" },
    bucket: "in-chat", sessionId: "s1", chatId: "chat1",
  });
  assert.equal(good.ok, true);
  assert.equal(good.value.bucket, "in-chat");
  assert.equal(good.value.chatId, "chat1");
  assert.equal(validateDiveStepBody({ frame: "aGVsbG8=" }).ok, false);
  assert.equal(validateDiveStepBody({ command: "x" }).ok, false);
  assert.equal(validateDiveStepBody({ command: "x", frame: "not base64!!" }).ok, false);

  const parsed = parseDiveModelReply('{"status":"working","annotation":"Sending","actions":[{"type":"click","x":500,"y":500,"label":"Send"}]}');
  const gated = applyDiveSafetyGatePure(parsed);
  assert.equal(gated.status, "needs_approval");
  assert.deepEqual(gated.actions, []);
  assert.equal(gated.approval.proposed.length, 1);

  const cred = applyDiveSafetyGatePure(parseDiveModelReply(
    '{"status":"working","annotation":"Typing","actions":[{"type":"type","text":"hunter2","label":"Password"}]}'));
  assert.equal(cred.status, "blocked");
  assert.deepEqual(cred.actions, []);

  const done = applyDiveSafetyGatePure(parseDiveModelReply(
    '{"status":"done","annotation":"Done","actions":[{"type":"click","x":1,"y":1,"label":"Send"}]}'));
  assert.equal(done.status, "done");
  assert.deepEqual(done.actions, []);
});

test("postman dive minutes mirror Prince's plan numbers", () => {
  const pro = diveMinutesState({ plan: "pro", bucket: "in-chat", usedInChatMinutes: 150, usedStandaloneMinutes: 40 });
  assert.equal(pro.limitMinutes, 200);
  assert.equal(pro.minutesLeft, 10);
  assert.equal(pro.sessionCapMinutes, 15);
  const trial = diveMinutesState({ plan: "pro", bucket: "standalone", usedInChatMinutes: 0, usedStandaloneMinutes: 0, trialing: true, trialUsedMinutes: 9.5 });
  assert.equal(trial.limitMinutes, 10);
  assert.equal(trial.warn1Min, true);
  const free = diveMinutesState({ plan: "free", bucket: "in-chat", usedInChatMinutes: 5, usedStandaloneMinutes: 0 });
  assert.equal(free.exhausted, true);
  assert.match(diveExhaustedMessagePure("free", "in-chat"), /Start Pro for \$1/);
  const max = diveMinutesState({ plan: "max", bucket: "standalone", usedInChatMinutes: 0, usedStandaloneMinutes: 0, sessionElapsedMinutes: 59.5 });
  assert.equal(max.sessionCapMinutes, 60);
  assert.equal(max.warn1Min, true);
});

test("postman dive routes: GET info, step/end need sign-in", async () => {
  const env = { FIREBASE_PROJECT_ID: "demo-project" };
  const info = await handleRequest(new Request("https://x.supabase.co/functions/v1/postman/venus-dive/step"), env);
  assert.equal(info.status, 200);
  assert.equal((await info.json()).frameStored, false);
  for (const path of ["/venus-dive/step", "/venus-dive/end"]) {
    const r = await handleRequest(new Request(`https://x.supabase.co/functions/v1/postman${path}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
    }), env);
    assert.equal(r.status, 401, path);
  }
});

test("wiring guards: shipped main runs dive, client uses postman in app shell, errors shown", () => {
  const localMain = read("desktop/local-main.js");
  assert.match(localMain, /createDive/);
  assert.match(localMain, /dive\.register\(ipcMain/);
  assert.match(localMain, /setDisplayMediaRequestHandler/);
  assert.match(localMain, /setPermissionRequestHandler/);
  assert.doesNotMatch(localMain, /Venus Dive is not available in this build yet/);

  const preload = read("desktop/preload.js");
  assert.match(preload, /setDiveAuth/);
  assert.match(preload, /venus:setDiveAuth/);

  const diveMain = read("desktop/lib/dive-main.js");
  assert.match(diveMain, /\/venus-dive\/step/);
  assert.doesNotMatch(diveMain, /\/api\/venus-dive/);
  assert.doesNotMatch(diveMain, /writeFile|appendFile|createWriteStream/);
  assert.doesNotMatch(diveMain, /log\([^)]*token/);

  const inChat = read("components/dashboard/InChatDive.tsx");
  assert.match(inChat, /diveStepFetch/);
  assert.match(inChat, /diveEndFetch/);
  assert.match(inChat, /setDiveAuth/);
  assert.doesNotMatch(inChat, /fetch\("\/api\/venus-dive/);
  assert.doesNotMatch(inChat, /fall through to web/);
  assert.match(inChat, /never silently swallowed/);

  const client = read("lib/dive-client.ts");
  assert.match(client, /postmanFetch\("\/venus-dive\/step"/);
  assert.match(client, /postmanFetch\("\/venus-dive\/end"/);
  assert.match(client, /isAppShell/);

  const postman = read("supabase/functions/postman/index.ts");
  assert.match(postman, /path === "\/venus-dive\/step" && req\.method === "POST"/);
  assert.match(postman, /path === "\/venus-dive\/end" && req\.method === "POST"/);
  assert.match(postman, /applyDiveSafetyGatePure\(parseDiveModelReply/);
});
