import test from "node:test";
import assert from "node:assert/strict";
// Always-on agent (app band ho tab bhi chale): queue + step-resume + opt-in
// sealed key + limit + approval, all with mocks. No real key, no network.
import {
  __setFsForTest, __setJobDepsForTest, fsEncode, fsDecode,
  enableAlwaysOn, disableAlwaysOn, createAlwaysOnJob, runJobStep, decideJob,
  tickAlwaysOn, parseJobAction, payLabelBlocked, jobTokenStatePure,
  weekStartUtcMs, JOB_WEEKLY_TOKENS, JOB_TRIAL_TOKENS, handleRequest,
} from "../../supabase/functions/postman/index.ts";
import { extractJobCards, jobProgressLine } from "../../lib/always-on-jobs-core.ts";

const ENV = { ROUTINE_RUNNER_SECRET: "test-runner-secret-0123456789abcdef", FIREBASE_PROJECT_ID: "demo" };
const UID = "u1";

/** In-memory Firestore speaking the postman's REST shapes. */
function mockFirestore(seed = {}) {
  const store = new Map(Object.entries(seed));
  const fs = async (_env, method, rawPath, body) => {
    const path = rawPath.split("?")[0];
    if (path.endsWith(":runQuery") || path.endsWith(":listCollectionIds"))
      return { ok: true, status: 200, j: path.endsWith(":runQuery") ? [] : { collectionIds: [] } };
    const decode = (fields) => Object.fromEntries(
      Object.entries(fields || {}).map(([k, v]) => [k, fsDecode(v)]));
    const encode = (doc) => ({ fields: Object.fromEntries(
      Object.entries(doc).filter(([, v]) => v !== undefined).map(([k, v]) => [k, fsEncode(v)])) });
    if (method === "GET") {
      if (store.has(path)) return { ok: true, status: 200, j: encode(store.get(path)) };
      const docs = [...store.entries()]
        .filter(([k]) => k.startsWith(path + "/") && !k.slice(path.length + 1).includes("/"))
        .map(([k, v]) => ({ name: `projects/demo/databases/(default)/documents/${k}`, ...encode(v) }));
      if (docs.length || rawPath.includes("pageSize")) return { ok: true, status: 200, j: { documents: docs } };
      return { ok: false, status: 404, j: {} };
    }
    if (method === "PATCH") {
      const next = decode(body?.fields);
      const merged = rawPath.includes("updateMask") ? { ...(store.get(path) || {}), ...next } : next;
      store.set(path, merged);
      return { ok: true, status: 200, j: encode(merged) };
    }
    if (method === "POST") {
      const id = new URLSearchParams(rawPath.split("?")[1] || "").get("documentId");
      const full = id ? `${path}/${id}` : path;
      if (store.has(full)) return { ok: false, status: 409, j: {} };
      store.set(full, decode(body?.fields));
      return { ok: true, status: 200, j: encode(store.get(full)) };
    }
    if (method === "DELETE") { store.delete(path); return { ok: true, status: 200, j: {} }; }
    return { ok: false, status: 400, j: {} };
  };
  __setFsForTest(fs);
  return store;
}

function seedPaid(extra = {}) {
  return mockFirestore({
    [`users/${UID}/billing/plan`]: { plan: "pro", status: "active", accessUntil: Date.now() + 86_400_000 },
    [`users/${UID}/chats/chat1`]: { main: true, messages: [] },
    [`users/${UID}`]: { email: "owner@example.com" },
    ...extra,
  });
}
const reply = (text, tokens = 1000) => ({ text, tokens, estimated: false });
function mockModel(replies) {
  const calls = [];
  let i = 0;
  return {
    calls,
    modelCall: async (input) => { calls.push({ ...input, messages: [...input.messages] }); return replies[Math.min(i++, replies.length - 1)]; },
  };
}

test("pure: Prince's exact token limits, week window, pay block, action parsing", () => {
  assert.deepEqual(JOB_WEEKLY_TOKENS, { pro: 20_000_000, plus: 50_000_000, max: 100_000_000 });
  assert.deepEqual(JOB_TRIAL_TOKENS, { pro: 5_000_000, plus: 5_000_000, max: 10_000_000 });
  const now = Date.now();
  assert.equal(jobTokenStatePure("pro", false,
    { tokenWeekStart: weekStartUtcMs(now), tokensWeek: 20_000_000 }, now).exhausted, true);
  assert.equal(jobTokenStatePure("pro", false,
    { tokenWeekStart: weekStartUtcMs(now) - 7 * 86_400_000, tokensWeek: 20_000_000 }, now).used, 0);
  assert.equal(jobTokenStatePure("max", true, { trialTokens: 10_000_000 }, now).exhausted, true);
  assert.equal(payLabelBlocked("Pay now"), true);
  assert.equal(payLabelBlocked("Place order"), true);
  assert.equal(payLabelBlocked("Search flights"), false);
  assert.deepEqual(parseJobAction('{"tool":"composio.search","args":{"query":"mail"}}'),
    { kind: "tool", tool: "composio.search", args: { query: "mail" }, note: "" });
  assert.equal(parseJobAction("```json\n{\"done\":\"All set\"}\n```").text, "All set");
  assert.equal(parseJobAction("Plain answer").kind, "done");
  const { text, jobIds } = extractJobCards("Started\n```venus-job\n{\"jobId\":\"job_abc123\"}\n```");
  assert.deepEqual(jobIds, ["job_abc123"]);
  assert.equal(text, "Started");
  assert.match(jobProgressLine({ status: "running", step: 3, maxSteps: 60, progress: "" }),
    /close the app.*step 3 of 60/);
});

test("opt-in: key is sealed (never plain anywhere), disable deletes it and stops jobs", async () => {
  const store = seedPaid();
  __setJobDepsForTest({ modelCall: async () => reply('{"done":"ok"}'), toolCall: async () => ({ ok: true, text: "ok" }), push: async () => {} });
  const secret = "sk-test-SECRETKEY-1234567890";
  const on = await enableAlwaysOn(ENV, UID, "owner@example.com",
    { provider: "openai", model: "gpt-5", key: secret });
  assert.equal(on.enabled, true);
  const dump = JSON.stringify([...store.entries()]);
  assert.ok(!dump.includes(secret), "plain key must never be stored");
  assert.ok([...store.keys()].some((k) => k.includes("/vault/")), "sealed vault doc exists");
  const { jobId } = await createAlwaysOnJob(ENV, UID, "", { goal: "Do a thing", chatId: "chat1" });
  const off = await disableAlwaysOn(ENV, UID);
  assert.equal(off.enabled, false);
  assert.equal(off.stopped, 1);
  assert.ok(![...store.keys()].some((k) => k.includes("/vault/")), "sealed key deleted");
  assert.equal(store.get(`users/${UID}/alwaysJobs/${jobId}`).status, "stopped");
  await assert.rejects(
    () => createAlwaysOnJob(ENV, UID, "", { goal: "Again", chatId: "chat1" }),
    /Background work could not start/);
  __setJobDepsForTest(null);
});

test("queue: job runs tool steps, meters tokens, result lands in chat + push", async () => {
  const store = seedPaid();
  const model = mockModel([
    reply('{"tool":"composio.search","args":{"query":"unread mail"},"note":"Checking your mail"}', 2000),
    reply('{"done":"You have 2 unread mails. Drafts are ready in chat."}', 3000),
  ]);
  const pushes = [];
  __setJobDepsForTest({
    modelCall: model.modelCall,
    toolCall: async ({ name }) => ({ ok: true, text: `ran ${name}` }),
    push: async (p) => pushes.push(p),
  });
  await enableAlwaysOn(ENV, UID, "", { provider: "anthropic", model: "claude-sonnet-5", key: "sk-ant-test-1234567890" });
  const { jobId } = await createAlwaysOnJob(ENV, UID, "", { goal: "Check mail", chatId: "chat1" });
  const out = await runJobStep(ENV, UID, jobId);
  assert.equal(out.status, "done");
  const job = store.get(`users/${UID}/alwaysJobs/${jobId}`);
  assert.equal(job.status, "done");
  assert.equal(job.tokensUsed, 5000);
  assert.equal(store.get(`users/${UID}/billing/usage`).tokensWeek, 5000);
  const msgs = store.get(`users/${UID}/chats/chat1`).messages;
  assert.ok(msgs.some((m) => m.content.includes("venus-job")), "job card in chat");
  assert.ok(msgs.some((m) => m.content.includes("2 unread mails")), "result in chat");
  assert.equal(pushes.length, 1);
  __setJobDepsForTest(null);
});

test("resume: a slice that died mid-job continues from saved state, not from zero", async () => {
  const store = seedPaid();
  const model = mockModel([reply('{"done":"Finished after resume."}')]);
  __setJobDepsForTest({ modelCall: model.modelCall, toolCall: async () => ({ ok: true, text: "ok" }), push: async () => {} });
  await enableAlwaysOn(ENV, UID, "", { provider: "openai", model: "gpt-5", key: "sk-test-1234567890" });
  const { jobId } = await createAlwaysOnJob(ENV, UID, "", { goal: "Long task", chatId: "chat1" });
  // Simulate a crashed slice: running, lease expired, one tool result saved.
  const path = `users/${UID}/alwaysJobs/${jobId}`;
  store.set(path, { ...store.get(path), status: "running", step: 4, tokensUsed: 9000,
    leaseUntil: Date.now() - 1000,
    messages: [{ role: "user", content: "Long task" },
      { role: "assistant", content: '{"tool":"cloud.page","args":{}}' },
      { role: "user", content: "Tool result (cloud.page:{}): ok\nPage text" }] });
  const out = await runJobStep(ENV, UID, jobId);
  assert.equal(out.status, "done");
  assert.equal(model.calls[0].messages.length, 3, "model saw the saved history");
  assert.equal(store.get(path).step, 5);
  __setJobDepsForTest(null);
});

test("approval: write pauses the job, push-worthy pending, approve resumes, reject wraps up", async () => {
  const store = seedPaid();
  const model = mockModel([
    reply('{"tool":"composio.run","args":{"tool":"GMAIL_SEND_EMAIL","args":{"to":"a@b.com"}}}'),
    reply('{"done":"Sent after your approval."}'),
  ]);
  const toolCalls = [];
  __setJobDepsForTest({
    modelCall: model.modelCall,
    toolCall: async ({ name, approved }) => {
      toolCalls.push({ name, approved });
      return approved ? { ok: true, text: "sent" }
        : { ok: false, text: "Waiting for the user's approval.",
            needsApproval: { summary: "gmail · Send email\nto: a@b.com", risk: "write" } };
    },
    push: async () => {},
  });
  await enableAlwaysOn(ENV, UID, "", { provider: "openai", model: "gpt-5", key: "sk-test-1234567890" });
  const { jobId } = await createAlwaysOnJob(ENV, UID, "", { goal: "Email A", chatId: "chat1" });
  assert.equal((await runJobStep(ENV, UID, jobId)).status, "waiting_approval");
  const paused = store.get(`users/${UID}/alwaysJobs/${jobId}`);
  assert.equal(paused.pending.kind, "approval");
  assert.match(paused.pending.summary, /Send email/);
  assert.equal(toolCalls.filter((c) => c.approved).length, 0, "nothing sent before approval");
  await decideJob(ENV, UID, "", jobId, true);
  assert.equal(toolCalls.filter((c) => c.approved).length, 1, "approved call ran exactly once");
  assert.equal((await runJobStep(ENV, UID, jobId)).status, "done");

  // Reject path: model is told no and must not retry the same call.
  const model2 = mockModel([
    reply('{"tool":"composio.run","args":{"tool":"GMAIL_SEND_EMAIL","args":{"to":"x@y.com"}}}'),
    reply('{"tool":"composio.run","args":{"tool":"GMAIL_SEND_EMAIL","args":{"to":"x@y.com"}}}'),
  ]);
  __setJobDepsForTest({ modelCall: model2.modelCall,
    toolCall: async ({ approved }) => approved ? { ok: true, text: "sent" }
      : { ok: false, needsApproval: { summary: "Send?", risk: "write" } }, push: async () => {} });
  const second = await createAlwaysOnJob(ENV, UID, "", { goal: "Email X", chatId: "chat1" });
  assert.equal((await runJobStep(ENV, UID, second.jobId)).status, "waiting_approval");
  await decideJob(ENV, UID, "", second.jobId, false);
  const out = await runJobStep(ENV, UID, second.jobId);
  assert.equal(out.status, "done");
  assert.match(store.get(`users/${UID}/alwaysJobs/${second.jobId}`).result, /said no/);
  __setJobDepsForTest(null);
});

test("limit: new job at 100% weekly tokens is refused in plain English, model never called", async () => {
  const store = seedPaid({
    [`users/${UID}/billing/usage`]: { tokenWeekStart: weekStartUtcMs(), tokensWeek: 20_000_000 },
  });
  let modelCalls = 0;
  __setJobDepsForTest({ modelCall: async () => { modelCalls++; return reply('{"done":"x"}'); },
    toolCall: async () => ({ ok: true, text: "ok" }), push: async () => {} });
  await enableAlwaysOn(ENV, UID, "", { provider: "openai", model: "gpt-5", key: "sk-test-1234567890" });
  const { jobId } = await createAlwaysOnJob(ENV, UID, "", { goal: "Big job", chatId: "chat1" });
  assert.equal((await runJobStep(ENV, UID, jobId)).status, "error");
  assert.equal(modelCalls, 0);
  assert.match(store.get(`users/${UID}/alwaysJobs/${jobId}`).result, /weekly token limit.*Pro/);
  __setJobDepsForTest(null);
});

test("stop: stopRequested ends the job before another step runs", async () => {
  const store = seedPaid();
  let modelCalls = 0;
  __setJobDepsForTest({ modelCall: async () => { modelCalls++; return reply('{"done":"x"}'); },
    toolCall: async () => ({ ok: true, text: "ok" }), push: async () => {} });
  await enableAlwaysOn(ENV, UID, "", { provider: "openai", model: "gpt-5", key: "sk-test-1234567890" });
  const { jobId } = await createAlwaysOnJob(ENV, UID, "", { goal: "Stop me", chatId: "chat1" });
  const path = `users/${UID}/alwaysJobs/${jobId}`;
  store.set(path, { ...store.get(path), stopRequested: true });
  assert.equal((await runJobStep(ENV, UID, jobId)).status, "stopped");
  assert.equal(modelCalls, 0);
  __setJobDepsForTest(null);
});

test("tick: due routine becomes a background job and finishes with the app closed", async () => {
  const store = seedPaid({
    [`users/${UID}/routines/r1`]: {
      name: "Morning news", instructions: "Top 3 headlines", enabled: true,
      nextRunAt: Date.now() - 1000, leaseUntil: 0, chatId: "chat1",
      schedule: { kind: "every", minutes: 1440 }, everyMinutes: 1440, allowWrites: false,
    },
  });
  __setJobDepsForTest({ modelCall: async () => reply('{"done":"Top headlines: A, B, C."}'),
    toolCall: async () => ({ ok: true, text: "ok" }), push: async () => {} });
  await enableAlwaysOn(ENV, UID, "", { provider: "openai", model: "gpt-5", key: "sk-test-1234567890" });
  store.set("ops/alwaysOnQueue", { entries: { [UID]: Date.now() - 1000 }, healAt: Date.now() });
  const out = await tickAlwaysOn(ENV);
  assert.equal(out.routines, 1);
  const routine = store.get(`users/${UID}/routines/r1`);
  assert.equal(routine.lastStatus, "ok");
  assert.equal(routine.waitingApp, false);
  assert.ok(routine.nextRunAt > Date.now(), "next run scheduled");
  const msgs = store.get(`users/${UID}/chats/chat1`).messages;
  assert.ok(msgs.some((m) => m.content.includes("Top headlines")));
  __setJobDepsForTest(null);
});

test("route: /jobs demands sign-in or the runner secret (no fake success)", async () => {
  mockFirestore();
  // Prince (31 Dec): no switch — always-on is on by itself, no env flag.
  // Unauthenticated state is refused, never a fake enabled answer.
  const off = await handleRequest(new Request(
    "https://x.supabase.co/functions/v1/postman/jobs",
    { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "state" }) }), ENV);
  assert.equal(off.status, 401);
  const ON = ENV;
  const noAuth = await handleRequest(new Request(
    "https://x.supabase.co/functions/v1/postman/jobs",
    { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "state" }) }), ON);
  assert.equal(noAuth.status, 401);
  const tick = await handleRequest(new Request(
    "https://x.supabase.co/functions/v1/postman/jobs",
    { method: "POST", headers: { "Content-Type": "application/json",
        "x-runner-secret": ENV.ROUTINE_RUNNER_SECRET },
      body: JSON.stringify({ action: "tick" }) }), ON);
  assert.equal(tick.status, 200);
  __setFsForTest(null);
});
