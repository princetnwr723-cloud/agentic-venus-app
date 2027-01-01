// 1 Jan 18:24 IST Prince photo: task 4 (Delhi hotels compare, free
// deepseek model) — agent worked but chat showed raw NDJSON event code
// ({"type":"step_start","sessionID":…} / tool_use websearch cancelled).
// Jad: websearch was denied in the engine, the tool cancelled, no text
// part came back, and parseRunOutput's plain fallback dumped the whole
// event stream as the reply. Raw code must never reach chat; a hotel
// compare must come back as a clean table.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { cleanFreeReply, freeChatPrompt } from "../../lib/opencode-free.ts";

const require = createRequire(import.meta.url);
const engine = require("../../desktop/lib/opencode-engine.js");
const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

// The photo, reconstructed: step_start + tool_use websearch error, no text.
const photoDump = [
  JSON.stringify({ type: "step_start", timestamp: 1798807896453, sessionID: "ses_x", part: { id: "prt_1", sessionID: "ses_x", messageID: "msg_1", type: "step-start" } }),
  JSON.stringify({ type: "tool_use", timestamp: 1798807903001, sessionID: "ses_x", part: { partID: "prt_2", sessionID: "ses_x", messageID: "msg_1", type: "tool", id: "call_1", tool: "websearch", state: { status: "error", input: { query: "best 5 star hotels in Delhi official booking The Lodhi Taj Mahal New Delhi The Leela Palace" }, error: "web search cancelled", metadata: { providerCall: { executed: false } } } } }),
].join("\n");

test("photo case: event-only output is never a reply", () => {
  assert.equal(engine.parseRunOutput(photoDump), "");
  assert.equal(cleanFreeReply(photoDump), "");
  assert.doesNotMatch(engine.parseRunOutput(photoDump), /sessionID|step_start|tool_use/);
});

test("tool error inside part.state is found and made friendly", () => {
  assert.match(engine.errorOfOutput(photoDump), /web search cancelled/);
  assert.match(engine.friendlyError(engine.errorOfOutput(photoDump)), /search could not finish/);
});

test("real text still wins; harness JSON answer still passes", () => {
  const withText = photoDump + "\n" + JSON.stringify({ type: "text", sessionID: "ses_x", part: { type: "text", text: "| Hotel | Price |\n|---|---|\n| The Lodhi | ₹18,000 |" } });
  assert.match(engine.parseRunOutput(withText), /The Lodhi/);
  assert.doesNotMatch(engine.parseRunOutput(withText), /sessionID/);
  assert.equal(engine.parseRunOutput('{"type":"tool","tool":"read_file","args":{"path":"a.txt"}}'),
    '{"type":"tool","tool":"read_file","args":{"path":"a.txt"}}');
  assert.equal(cleanFreeReply('{"type":"final","text":"done"}'), '{"type":"final","text":"done"}');
  assert.equal(engine.parseRunOutput("plain answer\n"), "plain answer");
});

test("free engine may search the web (read-only), files/commands stay denied", () => {
  const src = read("desktop/lib/opencode-engine.js");
  assert.match(src, /webfetch: "allow", websearch: "allow"/);
  assert.match(src, /edit: "deny", bash: "deny", external_directory: "deny"/);
});

test("free chat prompt: clean table for compares, never raw JSON", () => {
  const p = freeChatPrompt([{ role: "user", content: "delhi me 3 hotels compare kro" }]);
  assert.match(p, /clean markdown table/);
  assert.match(p, /Never output raw JSON/);
  assert.match(p, /Do not edit files or run commands/);
});

test("client guard wired: event-dump reply falls to next free model", () => {
  const src = read("lib/opencode-free.ts");
  assert.match(src, /cleanFreeReply\(r\.text\)/);
});

test("version is 1.0.47 everywhere Prince looks", () => {
  assert.match(read("lib/build-version.ts"), /BUILD_VERSION = "1\.0\.47"/);
  assert.match(read("desktop/package.json"), /"version": "1\.0\.47"/);
});
