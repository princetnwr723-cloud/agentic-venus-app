// 1 Jan: Prince uses AppuBot — OpenCode installed inside, no API key,
// free models. AgenticVenus: desktop installs official OpenCode on first
// use, free provider in chat, AppuBot-style settings, NEW divider.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { freeChatPrompt, OPENCODE_FREE_MODELS } from "../../lib/opencode-free.ts";
import { providerMeta } from "../../lib/providers.ts";

const require = createRequire(import.meta.url);
const engine = require("../../desktop/lib/opencode-engine.js");
const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

test("engine downloads the official pinned OpenCode release per platform", () => {
  assert.equal(engine.assetFor("win32", "x64"), "opencode-windows-x64.zip");
  assert.equal(engine.assetFor("win32", "arm64"), "opencode-windows-arm64.zip");
  assert.match(engine.downloadUrl(engine.PINNED_VERSION, "win32", "x64"),
    /^https:\/\/github\.com\/anomalyco\/opencode\/releases\/download\/v[\d.]+\/opencode-windows-x64\.zip$/);
  assert.ok(engine.FREE_MODELS.includes("big-pickle"));
});

test("run output parsing: NDJSON text parts and plain fallback", () => {
  const ndjson = [
    JSON.stringify({ type: "step_start", part: { type: "step-start" } }),
    JSON.stringify({ type: "text", part: { type: "text", text: "Hello " } }),
    JSON.stringify({ type: "text", part: { type: "text", text: "Prince" } }),
  ].join("\n");
  assert.equal(engine.parseRunOutput(ndjson), "Hello Prince");
  assert.equal(engine.parseRunOutput("plain answer\n"), "plain answer");
  assert.match(engine.friendlyError("Free usage exceeded, subscribe to Go"), /free OpenCode limit/);
});

test("free provider needs no key and is the no-key default", () => {
  const meta = providerMeta("opencodefree");
  assert.match(meta.label, /no API key/);
  assert.equal(meta.models[0], "big-pickle");
  assert.ok(OPENCODE_FREE_MODELS.length >= 4);
  const helpers = read("lib/dashboard/helpers.ts");
  assert.match(helpers, /provider: "opencodefree"/);
  const direct = read("lib/direct-chat.ts");
  assert.match(direct, /input\.provider === "opencodefree"\) return opencodeFreeChat/);
  const page = read("app/dashboard/page.tsx");
  assert.match(page, /hasOpencodeEngine\(\)/);
});

test("free chat prompt carries system + recent turns, bounded", () => {
  const p = freeChatPrompt([
    { role: "system", content: "Be kind." },
    { role: "user", content: "hi" },
    { role: "assistant", content: "hello" },
    { role: "user", content: "make a website" },
  ]);
  assert.match(p, /Be kind\./);
  assert.match(p, /User: make a website/);
  assert.ok(p.length <= 110000);
});

test("desktop bridge + IPC are own-window only", () => {
  const preload = read("desktop/preload.js");
  for (const fn of ["opencodeStatus", "opencodeInstall", "opencodeChat", "onOpencodeProgress"]) assert.match(preload, new RegExp(fn));
  const main = read("desktop/local-main.js");
  assert.match(main, /venus:opencodeInstall/);
  assert.match(main, /if \(!own\(e\)\) return \{ ok: false/);
});

test("settings redesign: AppuBot left nav + Bots/Computer/Voice/Data/About", () => {
  const modal = read("components/dashboard/SettingsModal.tsx");
  for (const label of ["Account", "Billing", "General", "Appearance", "Notifications", "Bots", "Voice", "Computer use", "Connections", "Data", "About"])
    assert.match(modal, new RegExp(`label: "${label}"`));
  const sections = read("components/settings/appubot-sections.tsx");
  for (const text of ["Ready · Free models · No account needed", "ABOUT-YOU.md", "Every coworker", "More agents",
    "Allow computer use", "Answer voice messages with voice", "Clean up now", "Daily digest", "Keep this PC awake"])
    assert.match(sections, new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
});

test("NEW divider above the agent's newest message", () => {
  const thread = read("components/dashboard/ChatThread.tsx");
  assert.match(thread, /vw-new-divider/);
  assert.match(thread, /<span>NEW<\/span>/);
  assert.match(read("components/dashboard/workspace.css"), /\.vw-new-divider \{/);
});

test("workflow builder: starting points, Add step, Run workflow (Prince photos)", async () => {
  const src = read("components/surfaces/views/WorkflowBuilder.tsx");
  for (const text of ["Choose a starting point", "Morning news", "Week in review", "Price drop alert",
    "Blank", "Add step", "Run workflow", "All workflows"])
    assert.match(src, new RegExp(text));
  assert.match(read("components/surfaces/views/WorkflowsView.tsx"), /WorkflowBuilder/);
});

test("first app open installs OpenCode automatically, bina click (Prince 1 Jan)", () => {
  const main = read("desktop/local-main.js");
  assert.match(main, /ensureOpencodeInstalled\("first-open"\)/);
  assert.match(main, /void ensureOpencodeInstalled\("first-open"\)/);
  assert.match(main, /OpenCode automatic install starting/);
  assert.match(main, /delays = \[0, 30000, 120000\]/);
  // Chat joins the same automatic install instead of telling Prince to click.
  assert.match(main, /ensureOpencodeInstalled\("chat"\)/);
  const sections = read("components/settings/appubot-sections.tsx");
  assert.match(sections, /Installing automatically/);
  assert.match(sections, /Installing OpenCode automatically/);
  assert.doesNotMatch(sections, /st\.updateAvailable \? "Update" : "Reinstall"\) : "Install"/);
  const engineSrc = read("desktop/lib/opencode-engine.js");
  assert.match(engineSrc, /installing: Boolean\(installing\)/);
  assert.doesNotMatch(engineSrc, /tap Install on OpenCode/);
});

test("version is 1.0.41 everywhere Prince looks", () => {
  assert.match(read("lib/build-version.ts"), /BUILD_VERSION = "1\.0\.41"/);
  assert.match(read("desktop/package.json"), /"version": "1\.0\.41"/);
});

test("free model send never opens Secure credentials (Prince 1 Jan video: hlo, no reply)", () => {
  const page = read("app/dashboard/page.tsx");
  // The send gate must exempt the no-key free provider, like callLLM/streamLLM already did.
  assert.match(page, /!key && chat\.provider !== "opencodefree" && !bridgeConfigured\(\)\) \{ openSettings\("keys"\)/);
  // Server queue has no OpenCode engine/key: free chats stay in the in-app loop.
  assert.match(page, /chat\.provider !== "opencodefree" && shouldUseCloudJob/);
  // Native browser task + due-routine catch-up also run keyless on free models.
  assert.match(page, /!key && chat\.provider !== "opencodefree"\) \{ openSettings\("keys"\); return "No API key for this chat's model\. Add your key/);
  assert.match(page, /!apiKeys\[activeChat\.provider\] && activeChat\.provider !== "opencodefree"\) \{\s*\n\s*toast\("A routine is due/);
});

test("free models run Harness + everything, switchable like normal models (Prince 1 Jan)", () => {
  // Harness gates exempt the free provider (no key ever exists for it)
  assert.match(read("lib/venus-harness-client.ts"), /!input\.apiKey && input\.provider !== "opencodefree"/);
  assert.match(read("components/dashboard/VenusHarness.tsx"), /!config\.apiKey && config\.provider !== "opencodefree"/);
  // Model picker lists the free provider without a key, live list from engine
  const picker = read("components/dashboard/ModelPicker.tsx");
  assert.match(picker, /apiKeys\[p\.id\] \|\| p\.id === "opencodefree"/);
  assert.match(picker, /freeModels/);
  // Browser task + artifact AI also run on free models
  assert.match(read("app/dashboard/page.tsx"), /chat\.provider === "opencodefree"\) return runNativePcTask/);
  assert.match(read("components/artifacts/ArtifactFrame.tsx"), /pref\.provider === "opencodefree"/);
  // directChat passes tool-json + exact-model + retry through to the engine
  assert.match(read("lib/direct-chat.ts"), /toolJson: Boolean\(input\.jsonMode\), exactModel: input\.exactModel/);
});

test("harness tool-json prompt: JSON only, never told not to edit/run", () => {
  const p = freeChatPrompt([
    { role: "system", content: 'TOOLS — reply with exactly ONE JSON object {"type":"tool","tool":"read_file"}' },
    { role: "user", content: "fix login" },
    { role: "user", content: "Tool result: {ok:true}" },
  ], { toolJson: true });
  assert.match(p, /exactly ONE JSON object/);
  assert.doesNotMatch(p, /Do not edit files or run commands/);
  const chat = freeChatPrompt([{ role: "user", content: "hi" }]);
  assert.match(chat, /Do not edit files or run commands/);
});
