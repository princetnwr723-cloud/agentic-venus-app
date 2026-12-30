// Venus Dive fix guards (30 Dec 2026, Prince photo saboot):
// - Listening pill aaya lekin step baar-baar fail: "That step took too
//   long", "could not get an answer from your chat model gemini-3.6-flash:
//   high demand" (chat model gemini-3.5-flash tha), owner par paid-plan
//   message, har fail par "1 dive minute used".
// Jad: (1) desktop step timeout 30s, server par backup model hi nahi;
// (2) overlay voice path provider gira deta tha, server dusri chat ka
// model utha leta tha; (3) owner email unverified (email+password login)
// to owner pehchana hi nahi jata tha; (4) minutes model call se pehle
// kat-te the aur summary Math.max(1,...) bolti thi.
// Mocks only — no Electron, no network, no real key.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  diveFallbackModels, diveRetryableModelError, diveBusyMessage,
  diveWorkedReply, mapDiveCropCoords, buildDivePrompt, validateDiveStep,
} from "../../lib/venus-dive-core.mjs";
import {
  diveFallbackModels as pmFallback, diveRetryableModelError as pmRetryable,
  diveBusyMessage as pmBusy, diveWorkedReply as pmWorked,
  mapDiveCropCoords as pmCrop, isOwner, isOwnerAccess,
  validateDiveStepBody,
} from "../../supabase/functions/postman/index.ts";
import { diveSummaryMessage } from "../../lib/in-chat-dive-core.ts";

const require = createRequire(import.meta.url);
const root = join(import.meta.dirname, "..", "..");
const read = (p) => readFileSync(join(root, p), "utf8");
const diveCore = require("../../desktop/lib/venus-dive.js");
const { createDive } = require("../../desktop/lib/dive-main.js");

test("backup chain: chat model pehle, phir same-key backup (dono copies same)", () => {
  for (const fn of [diveFallbackModels, pmFallback]) {
    assert.deepEqual(fn("gemini", "gemini-3.5-flash"),
      ["gemini-3.5-flash", "gemini-3.5-flash-lite", "gemini-2.5-flash", "gemini-2.5-flash-lite"]);
    assert.deepEqual(fn("gemini", "gemini-3-pro"),
      ["gemini-3-pro", "gemini-3-flash", "gemini-2.5-flash", "gemini-2.5-flash-lite"]);
    assert.deepEqual(fn("openai", "gpt-5.2"), ["gpt-5.2", "gpt-4o-mini"]);
    assert.deepEqual(fn("anthropic", "claude-sonnet-5"), ["claude-sonnet-5", "claude-haiku-4-5-20251001"]);
    assert.deepEqual(fn("grok", "grok-4"), ["grok-4", "grok-4-fast"]);
    assert.deepEqual(fn("custom-xyz", "my-model"), ["my-model"]);
  }
});

test("busy/high-demand/429/503/timeout = backup; refused key/vision = nahi", () => {
  for (const fn of [diveRetryableModelError, pmRetryable]) {
    assert.equal(fn(Object.assign(new Error("high demand"), { status: 503 })), true);
    assert.equal(fn(Object.assign(new Error("rate limited"), { status: 429 })), true);
    assert.equal(fn(new Error("This model is currently experiencing high demand. Please try again later.")), true);
    assert.equal(fn(Object.assign(new Error("The model took too long to answer."), { status: 504 })), true);
    assert.equal(fn(Object.assign(new Error("model not found"), { status: 404 })), true);
    assert.equal(fn(Object.assign(new Error("key refused"), { status: 401 })), false);
    assert.equal(fn(Object.assign(new Error("forbidden"), { status: 403 })), false);
    assert.equal(fn(new Error("This model does not support image input")), false);
    assert.equal(fn(new Error("bad request: unknown field")), false);
  }
});

test("busy message: chat model ka naam, backup ka nahi, minute nahi kata", () => {
  for (const fn of [diveBusyMessage, pmBusy]) {
    const m = fn("gemini-3.5-flash");
    assert.match(m, /gemini-3\.5-flash is busy/);
    assert.doesNotMatch(m, /3\.6|lite|2\.5/);
    assert.match(m, /No dive minutes were used/);
  }
});

test("minute sirf asal kaam par: worked reply pehchan", () => {
  for (const fn of [diveWorkedReply, pmWorked]) {
    assert.equal(fn({ status: "working", actions: [{ type: "click", x: 1, y: 1 }] }), true);
    assert.equal(fn({ status: "done", actions: [] }), true);
    assert.equal(fn({ status: "needs_approval", actions: [], approval: { proposed: [{ type: "click", x: 1, y: 1 }] } }), true);
    assert.equal(fn({ status: "stuck", actions: [], parseError: true }), false);
    assert.equal(fn({ status: "blocked", actions: [] }), false);
    assert.equal(fn({ status: "working", actions: [] }), false);
    assert.equal(fn(null), false);
  }
});

test("crop coordinates code me full-screen bante hain, model hisaab nahi karta", () => {
  const crop = { x: 400, y: 200, w: 200, h: 400 };
  for (const fn of [mapDiveCropCoords, pmCrop]) {
    const out = fn({ status: "working", actions: [{ type: "click", x: 500, y: 500, label: "OK" }] }, crop);
    assert.deepEqual([out.actions[0].x, out.actions[0].y], [500, 400]);
    const drag = fn({ status: "working", actions: [{ type: "drag", x: 0, y: 0, x2: 1000, y2: 1000 }] }, crop);
    assert.deepEqual([drag.actions[0].x, drag.actions[0].y, drag.actions[0].x2, drag.actions[0].y2], [400, 200, 600, 600]);
    const appr = fn({ status: "needs_approval", actions: [], approval: { proposed: [{ type: "click", x: 500, y: 500 }] } }, crop);
    assert.deepEqual([appr.approval.proposed[0].x, appr.approval.proposed[0].y], [500, 400]);
    const full = fn({ status: "working", actions: [{ type: "click", x: 500, y: 500 }] }, null);
    assert.deepEqual([full.actions[0].x, full.actions[0].y], [500, 500]);
  }
  const { user } = buildDivePrompt({ command: "click OK", crop, elements: [{ label: "OK", x: 500, y: 400 }, { label: "Far", x: 50, y: 50 }] });
  assert.match(user, /THIS image's 0\.\.1000 space/);
  assert.match(user, /"OK" at 500,500/); // element bhi image space me
  assert.doesNotMatch(user, /"Far"/); // crop ke bahar wala element nahi
});

test("explicit chat model pehchan: modelProvided, provider inference", () => {
  const v = validateDiveStep({ command: "x", frame: "aGVsbG8=", model: "gemini-3.5-flash" });
  assert.equal(v.ok, true);
  assert.equal(v.value.modelProvided, true);
  assert.equal(v.value.provider, "gemini"); // provider gira bhi to model wahi
  const none = validateDiveStep({ command: "x", frame: "aGVsbG8=" });
  assert.equal(none.value.modelProvided, false);
  const pm = validateDiveStepBody({ command: "x", frame: "aGVsbG8=", model: "gemini-3.5-flash" });
  assert.equal(pm.value.modelProvided, true);
  assert.equal(pm.value.provider, "gemini");
});

test("owner: builtin email unverified bhi access-owner, sensitive nahi", async () => {
  const env = {};
  // email+password login: verified email khaali, raw email owner wala
  assert.equal(await isOwnerAccess(env, "", "agenticvnus@gmail.com"), true);
  assert.equal(await isOwnerAccess(env, "agenticvnus@gmail.com", "agenticvnus@gmail.com"), true);
  assert.equal(await isOwner(env, ""), false); // sensitive powers verified-only
  assert.equal(await isOwnerAccess(env, "", "someone-else@gmail.com"), false);
  assert.equal(await isOwnerAccess(env, "", ""), false);
});

test("summary: fail par minute ka zikr nahi, kaam par asal minute", () => {
  const fail = diveSummaryMessage({ agentName: "Main", outcome: "error", detail: "Model busy.", minutesUsed: 0 });
  assert.doesNotMatch(fail, /dive minute/);
  const tiny = diveSummaryMessage({ agentName: "Main", outcome: "error", detail: "x", minutesUsed: 0.1 });
  assert.doesNotMatch(tiny, /dive minute/);
  const done = diveSummaryMessage({ agentName: "Main", outcome: "done", detail: "Done.", minutesUsed: 2.4 });
  assert.match(done, /\(2 dive minutes used\)/);
});

test("desktop profile: timeout backup chain ke liye, frame saaf", () => {
  assert.ok(diveCore.SPEED_PROFILES.fast.stepTimeoutMs >= 90000);
  assert.ok(diveCore.SPEED_PROFILES.balanced.stepTimeoutMs >= 90000);
  assert.ok(diveCore.SPEED_PROFILES.fast.frameWidth >= 1280);
  assert.ok(diveCore.SPEED_PROFILES.fast.jpegQuality >= 55);
  // edge click screen ke andar hi rahe
  const pt = diveCore.toScreenPoint({ x: 1000, y: 1000 }, { x: 0, y: 0, width: 1920, height: 1080 });
  assert.deepEqual(pt, { x: 1919, y: 1079 });
  assert.deepEqual(diveCore.toScreenPoint({ x: 500, y: 500 }, { x: 0, y: 0, width: 1920, height: 1080 }), { x: 960, y: 540 });
});

// ---- desktop flow mock (dive-29dec wala pattern) ----
const AUTH = { token: "header.payload.signature", supabaseUrl: "https://example.supabase.co", anonKey: "anon-public-key" };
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
    constructor() {
      this._loadCb = null;
      this.webContents = {
        send: (ch, ev) => overlayEvents.push([ch, ev]),
        once: (ev, cb) => { if (ev === "did-finish-load") this._loadCb = cb; },
        on: () => {}, setWindowOpenHandler: () => {},
      };
      MockWindow.instances.push(this);
    }
    isDestroyed() { return false; }
    on() {} show() {} focus() {} close() {} setAlwaysOnTop() {}
    loadFile() { queueMicrotask(() => this._loadCb && this._loadCb()); return Promise.resolve(); }
  }
  MockWindow.instances = [];
  const thumb = {
    isEmpty: () => false,
    getSize: () => ({ width: 1280, height: 800 }),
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
  dive.register({ handle: (ch, fn) => handlers.set(ch, fn) }, (e) => e.sender === mainWin.webContents);
  return { dive, handlers, overlayEvents, summaryEvents, mainWin, MockWindow };
}
const waitSummary = async (summaryEvents, ms = 9000) => {
  const deadline = Date.now() + ms;
  while (!summaryEvents.length && Date.now() < deadline)
    await new Promise((r) => setTimeout(r, 25));
};

test("desktop: busy step khud retry hota hai, fail summary ek hi, minute nahi", async () => {
  let stepCalls = 0;
  const bodies = [];
  const fetchImpl = async (url, opts) => {
    if (String(url).endsWith("/venus-dive/end"))
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    stepCalls += 1;
    bodies.push(JSON.parse(opts.body));
    if (stepCalls < 3)
      return { ok: false, status: 503, json: async () => ({ error: "busy", code: "MODEL_BUSY" }) };
    return { ok: true, status: 200, json: async () => ({
      status: "done", annotation: "Ho gaya.", actions: [],
      dive: { minutesLeft: 199, warn1Min: false, sessionCapMinutes: 15 },
    }) };
  };
  const { handlers, summaryEvents, mainWin } = mockDesktop(fetchImpl);
  const own = { sender: mainWin.webContents };
  await handlers.get("venus:setDiveAuth")(own, AUTH);
  const started = await handlers.get("venus:startDive")(own, {
    bucket: "in-chat", chatId: "chat1", agentName: "Main", context: "ctx",
    command: "Open notes", model: "gemini-3.5-flash", provider: "gemini",
  });
  assert.equal(started.ok, true);
  await waitSummary(summaryEvents);
  assert.equal(stepCalls, 3, "busy par 2 retry, teesra safal");
  assert.equal(summaryEvents.length, 1, "chat me ek hi summary");
  assert.match(summaryEvents[0][1].text, /Venus Dive finished/);
  assert.doesNotMatch(summaryEvents[0][1].text, /dive minute/);
  for (const b of bodies) {
    assert.equal(b.model, "gemini-3.5-flash");
    assert.equal(b.provider, "gemini");
    assert.equal(b.chatId, "chat1");
  }
});

test("desktop: hamesha busy = ek saaf fail, minute ka zikr nahi", async () => {
  const fetchImpl = async (url) => {
    if (String(url).endsWith("/venus-dive/end"))
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    return { ok: false, status: 503, json: async () => ({
      error: "Your chat model gemini-3.5-flash is busy right now (high demand), and its backup models are busy too. Wait a minute and dive again. No dive minutes were used for this failed step.",
      code: "MODEL_BUSY",
    }) };
  };
  const { handlers, summaryEvents, mainWin } = mockDesktop(fetchImpl);
  const own = { sender: mainWin.webContents };
  await handlers.get("venus:setDiveAuth")(own, AUTH);
  await handlers.get("venus:startDive")(own, {
    bucket: "in-chat", chatId: "chat1", agentName: "Main", context: "ctx",
    command: "Open notes", model: "gemini-3.5-flash", provider: "gemini",
  });
  await waitSummary(summaryEvents, 12000);
  assert.equal(summaryEvents.length, 1);
  assert.match(summaryEvents[0][1].text, /could not finish/);
  assert.match(summaryEvents[0][1].text, /gemini-3\.5-flash is busy/);
  assert.doesNotMatch(summaryEvents[0][1].text, /\(\d+ dive minute/);
});

test("wiring guards: backup chain, charge-on-work, owner access, provider carry", () => {
  const postman = read("supabase/functions/postman/index.ts");
  assert.match(postman, /diveFallbackModels\(provider, model\)/);
  assert.match(postman, /diveChargeStep\(env, uid, planInfo, v\.sessionId, false\)/);
  assert.match(postman, /diveChargeStep\(env, uid, planInfo, v\.sessionId, diveWorkedReply\(gated\)\)/);
  assert.match(postman, /mapDiveCropCoords\(/);
  assert.match(postman, /isOwnerAccess\(env, email, emailAny\)/);
  assert.match(postman, /const placeholderModel = !v\.modelProvided/);
  assert.doesNotMatch(postman, /async function diveMeterStep/);

  const route = read("app/api/venus-dive/step/route.ts");
  assert.match(route, /diveFallbackModels\(provider, model\)/);
  assert.match(route, /chargeDiveStep\(String\(body\.uid\), sessionId, false\)/);
  assert.match(route, /mapDiveCropCoords\(/);

  const billing = read("lib/billing-server.ts");
  assert.match(billing, /export async function chargeDiveStep/);
  assert.match(billing, /isOwnerAccess/);

  const html = read("desktop/renderer/dive.html");
  assert.match(html, /provider: chatProvider/);
  const preload = read("desktop/renderer/dive-preload.js");
  assert.match(preload, /provider: String\(\(o && o\.provider\)/);
  const main = read("desktop/lib/dive-main.js");
  assert.match(main, /dive\.lastInChat/);
  assert.match(main, /MODEL_BUSY/);
  assert.doesNotMatch(main, /Math\.max\(1, Math\.round\(\(Date\.now\(\) - dive\.startedAt\)/);
});

// owner dive unlimited (30 Dec): no minute, no session cap, end settles nothing
test("owner dive unlimited in postman + web billing", () => {
  const postman = readFileSync(new URL("../../supabase/functions/postman/index.ts", import.meta.url), "utf8");
  assert.match(postman, /sessionCapMinutes: 0, sessionMinutesLeft: null, unlimited: true/);
  assert.match(postman, /if \(planInfo\.owner\) return diveOwnerState/);
  const billing = readFileSync(new URL("../../lib/billing-server.ts", import.meta.url), "utf8");
  assert.match(billing, /owner dive unlimited: nothing to settle/);
  assert.match(billing, /sessionCapMinutes: unlimited \? 0/);
});
