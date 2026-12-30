// 30 Dec: Prince approved runbar demo v2 ("approve hai") and asked for
// faster replies ("video ki tarah reply aana chahaie, reply ko fast bnao").
// Runbar: status line animation+naam, tick steps, Needs-your-OK card.
// Speed: plain chat skips the extra understand model call, a busy model
// falls back at once (no sleep + same-model retry), tools/prefetch run in
// parallel (dashboard), suggestions never hold a short reply.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runKindFor, runStatus, tickSteps, approvalPrimary, prettyTool } from "../../lib/runbar-status.ts";
import { directChat } from "../../lib/direct-chat.ts";

// intent.ts imports "@/lib/..." helpers; stub them like app-intent.test.mjs
const src = fs.readFileSync(new URL("../../lib/intent.ts", import.meta.url), "utf8")
  .replace(/^import \{ repoFileIntent \}.*$/m, "const repoFileIntent = () => false;")
  .replace(/^import \{ socialToolIntent \}.*$/m, "const socialToolIntent = () => false;")
  .replace(/^import \{ REA_REFUSAL, reaBlocked \}.*$/m, 'const REA_REFUSAL = "no"; const reaBlocked = () => false;')
  .replace(/^import \{ localSearchIntent \}.*$/m, "const localSearchIntent = () => false;");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "intent-"));
const file = path.join(dir, "intent.ts");
fs.writeFileSync(file, src);
const I = await import(file);

test("runbar: har kaam ki apni animation", () => {
  assert.equal(runKindFor("Checking tools and memory…"), "Exploring");
  assert.equal(runKindFor("Understanding what you want…"), "Thinking");
  assert.equal(runKindFor("Writing the answer…"), "Drafting");
  assert.equal(runKindFor("🔧 Running gmail.search…"), "Searching");
  assert.equal(runKindFor("🔧 Running gmail.send…"), "Sending");
  assert.equal(runKindFor("🔧 Running web.read…"), "Reading");
  assert.equal(runKindFor("🔧 Running plan.done…"), "Planning");
  assert.equal(runKindFor("Opening the computer…"), "Browsing");
  assert.equal(runKindFor("Sending the meeting bot…"), "Sending");
  assert.equal(runStatus("🔧 Running gmail.search…").text, "Searching · Gmail");
  assert.equal(prettyTool("composio.run"), "Connected apps");
});

test("runbar: poore step tick, generic step nahi", () => {
  const ticks = tickSteps(
    ["Checking tools and memory…", "Understanding what you want…", "🔧 Running gmail.search…", "Product page updated", "Writing the answer…"],
    "Writing the answer…",
  );
  assert.deepEqual(ticks, ["Gmail search", "Product page updated"]);
});

test("runbar: Needs your OK primary button action ke naam se", () => {
  assert.equal(approvalPrimary("Send the follow-up email to Sam"), "Send it");
  assert.equal(approvalPrimary("Launch email Thursday 9 AM schedule"), "Schedule it");
  assert.equal(approvalPrimary("Delete the old file"), "Delete it");
  assert.equal(approvalPrimary("Do the thing"), "Approve");
});

test("speed: plain chat par extra model call nahi, work order par hai", async () => {
  let calls = 0;
  const llm = async () => { calls++; return JSON.stringify({ intent: "chat", task: "", reply: "", role: "", why: "", facts: [], then: [] }); };
  for (const t of ["hi bhai, kaise ho?", "What is the capital of France?", "thanks bhai", "aur batao"]) {
    calls = 0;
    const u = await I.understand(llm, { text: t, recent: [], role: "", tools: ["gmail.search"], hasComputer: true });
    assert.equal(u.intent, "chat", t);
    assert.equal(calls, 0, `no extra model call for: ${t}`);
  }
  for (const t of ["mere email check karo", "send 5 emails to leads", "tum mere manager ho", "mera naam Prince hai", "50 leads nikalo"]) {
    assert.equal(I.plainChatFastPath(t), false, `full path for: ${t}`);
  }
});

test("speed: busy model seedha backup par, sleep/retry nahi", async () => {
  let n = 0;
  const busy = async (url) => {
    n++;
    if (String(url).includes("gemini-3.5-flash:") && !String(url).includes("lite"))
      return new Response(JSON.stringify({ error: { message: "busy" } }), { status: 503 });
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "ok" }] } }] }), { status: 200 });
  };
  const t0 = Date.now();
  const r = await directChat({ provider: "gemini", apiKey: "AIza-test", model: "gemini-3.5-flash", messages: [{ role: "user", content: "hi" }], fetchImpl: busy });
  assert.equal(r, "ok");
  assert.equal(n, 2, "busy model once, backup once — no same-model retry");
  assert.ok(Date.now() - t0 < 450, "no 900ms sleep before the backup");
});

test("runbar demo v2 app me hai, dots pill gaya", () => {
  const runbar = fs.readFileSync(new URL("../../components/dashboard/RunBar.tsx", import.meta.url), "utf8");
  assert.match(runbar, /Needs your OK/);
  assert.match(runbar, /Review first/);
  assert.match(runbar, /rb-draft/); // drafting: pen asal me likhta hai
  assert.doesNotMatch(runbar, /DotsPill/);
  const dash = fs.readFileSync(new URL("../../app/dashboard/page.tsx", import.meta.url), "utf8");
  assert.match(dash, /NeedsOkCard/);
  assert.match(dash, /Promise\.all\(\[/); // parallel prefetch
  assert.match(dash, /Promise\.all\(batch\.map\(runOne\)\)/); // parallel tools
});
