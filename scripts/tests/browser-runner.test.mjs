import test from "node:test";
import assert from "node:assert/strict";
import {
  parseRunnerAction, actionNeedsApproval, isPayAction, actionKey, screenHash,
  looksBlackScreen, runBrowserTask, runnerFinalText, RUNNER_MAX_STEPS,
} from "../../lib/browser-runner.ts";
import { cloudBodyFor } from "../../lib/cloud-route.ts";
import { artifactRunPlan } from "../../lib/artifact-run-plan.ts";
import {
  fsRel, cleanCloudName, cloudAddress, parseCloudTabs, isShellJobId,
  cloudUploadScript, mediaPathOk, shellQ,
} from "../../supabase/functions/postman/index.ts";

// ---- action parsing + gates ----
test("parseRunnerAction: plain, fenced, garbage", () => {
  assert.equal(parseRunnerAction('{"action":"open","url":"example.com"}').url, "https://example.com");
  assert.equal(parseRunnerAction('```json\n{"action":"click","x":10,"y":20,"label":"Go"}\n```').label, "Go");
  assert.equal(parseRunnerAction("I will click now"), null);
  assert.equal(parseRunnerAction('{"action":"key","keys":"ctrl+alt+del; rm"}'), null);
  const ap = parseRunnerAction('{"action":"approve","summary":"Send it","then":{"action":"click","x":1,"y":2,"label":"Send"}}');
  assert.equal(ap.action, "approve");
  assert.equal(ap.then.label, "Send");
});
test("pay words never click; send/delete need approval", () => {
  assert.equal(isPayAction({ action: "click", x: 1, y: 2, label: "Pay now" }), true);
  assert.equal(isPayAction({ action: "click", x: 1, y: 2, label: "Place order" }), true);
  assert.equal(isPayAction({ action: "click", x: 1, y: 2, label: "Search flights" }), false);
  assert.match(actionNeedsApproval({ action: "click", x: 1, y: 2, label: "Send email" }), /Send email/);
  assert.match(actionNeedsApproval({ action: "click", x: 1, y: 2, label: "Delete" }), /Delete/);
  assert.equal(actionNeedsApproval({ action: "click", x: 1, y: 2, label: "Next" }), null);
});
test("loop guards: action key grid, screen hash, black screen", () => {
  assert.equal(actionKey({ action: "click", x: 100, y: 100, label: "Go" }), actionKey({ action: "click", x: 104, y: 98, label: "go" }));
  assert.notEqual(screenHash("aaaa"), screenHash("bbbbbbbb"));
  assert.equal(looksBlackScreen(2000), true);
  assert.equal(looksBlackScreen(80000), false);
});

// ---- runner loop with mocks ----
function mockDeps(script, opts = {}) {
  const calls = [];
  const steps = [];
  let i = 0;
  return {
    calls, steps,
    deps: {
      model: async () => script[Math.min(i++, script.length - 1)],
      cloud: async (body) => {
        calls.push(body);
        if (body.action === "wake") return { ok: true, sandboxId: "sb1" };
        if (body.action === "screenshot") return { ok: true, data: "x".repeat(50000 + calls.length * 977), bytes: 60000 };
        if (body.action === "page") return { ok: true, url: "https://flights.example/results", title: "Flights", text: "Delhi to Mumbai ₹4,999", elements: [{ tag: "button", type: "", label: "Book", x: 10, y: 10 }] };
        return { ok: true };
      },
      onStep: (l) => steps.push(l),
      approve: async () => opts.approve ?? true,
      ask: async () => opts.answer ?? "yes",
      cancelled: () => Boolean(opts.cancelled),
      sleep: async () => {},
    },
  };
}
test("runner: open -> click -> done, steps in English", async () => {
  const m = mockDeps([
    '{"action":"open","url":"https://flights.example","say":"Opening the flight site…"}',
    '{"action":"click","x":100,"y":200,"label":"Search","say":"Searching flights…"}',
    '{"action":"done","summary":"Cheapest: Delhi to Mumbai ₹4,999 on IndiGo."}',
  ]);
  const out = await runBrowserTask("find a flight", m.deps);
  assert.equal(out.status, "done");
  assert.match(out.summary, /4,999/);
  assert.ok(m.calls.some((c) => c.action === "wake"));
  assert.ok(m.calls.some((c) => c.action === "open"));
  assert.ok(m.steps.includes("Searching flights…"));
});
test("runner: pay click becomes Open & pay handoff, never clicks pay", async () => {
  const m = mockDeps(['{"action":"click","x":5,"y":5,"label":"Pay now"}']);
  const out = await runBrowserTask("book it", m.deps);
  assert.equal(out.status, "pay_handoff");
  assert.equal(out.payUrl, "https://flights.example/results");
  assert.equal(m.calls.some((c) => c.action === "click"), false);
  assert.match(runnerFinalText(out), /\[Open & pay\]\(https:\/\/flights\.example\/results\)/);
  assert.match(runnerFinalText(out), /I never pay/);
});
test("runner: send stops for approval; declined = nothing sent", async () => {
  const m = mockDeps(['{"action":"click","x":5,"y":5,"label":"Send email"}'], { approve: false });
  const out = await runBrowserTask("send the mail", m.deps);
  assert.equal(out.status, "stopped");
  assert.equal(m.calls.some((c) => c.action === "click"), false);
});
test("runner: approved send runs once", async () => {
  const m = mockDeps([
    '{"action":"approve","summary":"Send the email to a@b.com","then":{"action":"click","x":5,"y":5,"label":"Send"}}',
    '{"action":"done","summary":"Email sent."}',
  ], { approve: true });
  const out = await runBrowserTask("send the mail", m.deps);
  assert.equal(out.status, "done");
  assert.equal(m.calls.filter((c) => c.action === "click").length, 1);
});
test("runner: repeated same click is blocked, then model can finish", async () => {
  const m = mockDeps([
    '{"action":"click","x":100,"y":100,"label":"Next"}',
    '{"action":"click","x":101,"y":99,"label":"Next"}',
    '{"action":"click","x":100,"y":100,"label":"Next"}',
    '{"action":"done","summary":"Finished another way."}',
  ]);
  const out = await runBrowserTask("task", m.deps);
  assert.equal(out.status, "done");
  assert.equal(m.calls.filter((c) => c.action === "click").length, 2);
});
test("runner: stop button and wake failure are calm", async () => {
  const m = mockDeps(['{"action":"wait"}'], { cancelled: true });
  assert.equal((await runBrowserTask("t", m.deps)).status, "stopped");
  const bad = mockDeps(['{"action":"done","summary":"x"}']);
  bad.deps.cloud = async () => { throw new Error("The cloud computer comes with a paid plan. Start a plan to turn it on."); };
  const out = await runBrowserTask("t", bad.deps);
  assert.equal(out.status, "failed");
  assert.match(out.summary, /paid plan/);
});
test("runner: max steps cap", async () => {
  let n = 0;
  const m = mockDeps([]);
  m.deps.model = async () => `{"action":"scroll","direction":"${n++ % 2 ? "up" : "down"}","say":"step ${n}"}`;
  // alternate scrolls still repeat every other step; use unique opens instead
  m.deps.model = async () => `{"action":"open","url":"https://example.com/${n++}"}`;
  const out = await runBrowserTask("t", m.deps);
  assert.equal(out.status, "failed");
  assert.equal(out.steps, RUNNER_MAX_STEPS);
});

// ---- pcPost native mapping ----
test("cloudBodyFor maps panel routes to postman /cloud and strips keys", () => {
  assert.deepEqual(cloudBodyFor("/api/e2b/fs", { action: "list", apiKey: "secret", sandboxId: "s", path: "" }),
    { sandboxId: "s", path: "", action: "fs", op: "list" });
  assert.equal(cloudBodyFor("/api/e2b/tabs", { action: "go", id: "t1", url: "x.com" }).op, "go");
  assert.equal(cloudBodyFor("/api/e2b/shell", { command: "ls", e2bKey: "k" }).op, "start");
  assert.equal(cloudBodyFor("/api/e2b/view", { action: "input", type: "click", x: 1, y: 2 }).action, "input");
  assert.equal(cloudBodyFor("/api/e2b/view", {}).op, "screenshot");
  assert.equal(cloudBodyFor("/api/e2b/warm", { sandboxId: "s" }).action, "warm");
  assert.equal(cloudBodyFor("/api/e2b/backup", { sandboxId: "s", uid: "u", chatId: "c" }).action, "backup");
  assert.equal(cloudBodyFor("/api/terminal", { action: "check", job: "j123456" }).jobId, "j123456");
  assert.equal(cloudBodyFor("/api/chat", {}), null);
  assert.equal(JSON.stringify(cloudBodyFor("/api/e2b/fs", { action: "list", apiKey: "SECRETKEY" })).includes("SECRETKEY"), false);
});

// ---- artifact run plan ----
test("artifactRunPlan: web, static, cli", () => {
  assert.equal(artifactRunPlan([{ path: "package.json", content: '{"scripts":{"dev":"vite"}}' }]).mode, "web");
  assert.equal(artifactRunPlan([{ path: "index.html", content: "<h1>x</h1>" }]).mode, "web");
  assert.equal(artifactRunPlan([{ path: "main.py", content: "print(1)" }]).command, 'python3 "main.py"');
});

// ---- postman cloud helpers ----
test("fsRel blocks traversal and hidden paths", () => {
  assert.equal(fsRel("docs/a.txt"), "docs/a.txt");
  assert.throws(() => fsRel("../etc/passwd"), /not allowed/);
  assert.throws(() => fsRel(".config/x"), /not allowed/);
  assert.throws(() => fsRel("a/../../b"), /not allowed/);
});
test("cloudAddress: host, search, blocked scheme", () => {
  assert.equal(cloudAddress("example.com"), "https://example.com");
  assert.match(cloudAddress("cheap flights delhi"), /google\.com\/search/);
  assert.throws(() => cloudAddress("file:///etc/passwd"), /Only http/);
  assert.equal(cloudAddress("localhost:3000"), "http://localhost:3000");
});
test("parseCloudTabs filters devtools pages", () => {
  const r = parseCloudTabs(JSON.stringify([
    { id: "ABCD1234", type: "page", title: "A", url: "https://a.com" },
    { id: "EFGH5678", type: "page", title: "dev", url: "devtools://x" },
    { id: "IJKL9012", type: "worker", title: "w", url: "https://b.com" },
  ]));
  assert.equal(r.tabs.length, 1);
  assert.equal(parseCloudTabs("nope").down, true);
});
test("shell job id, name cleaning, upload script, media path", () => {
  assert.equal(isShellJobId("jabc12345"), true);
  assert.equal(isShellJobId("../etc"), false);
  assert.equal(cleanCloudName("../../evil.sh"), "evil.sh");
  const s = cloudUploadScript({ guard: "P=/home/user;", name: "a.txt", tempName: ".a.txt.part-x", offset: 0, total: 3, chunkLength: 3 });
  assert.match(s, /mv -f/);
  assert.equal(mediaPathOk("uid1", "uid1/video.mp4"), true);
  assert.equal(mediaPathOk("uid1", "uid2/video.mp4"), false);
  assert.equal(mediaPathOk("uid1", "uid1/../uid2/x"), false);
  assert.equal(shellQ("a'b"), "'a'\\''b'");
});
