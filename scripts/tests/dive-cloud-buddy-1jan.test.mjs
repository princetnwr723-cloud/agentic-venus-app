// 1 Jan (Prince): Venus Dive wapas chatbox me logo-only, free models se bhi
// chalega; Cloud PC web jaisa fast; buddy color = bheje message ka color.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const diveCore = require("../../desktop/lib/venus-dive.js");
const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

test("version is 1.0.44 everywhere Prince looks", () => {
  assert.match(read("lib/build-version.ts"), /BUILD_VERSION = "1\.0\.44"/);
  assert.match(read("desktop/package.json"), /"version": "1\.0\.44"/);
});

test("chatbox me Venus Dive logo-only hai, naam nahi (Prince 1 Jan)", () => {
  const composer = read("components/dashboard/ChatComposer.tsx");
  assert.match(composer, /<InChatDive/);
  assert.match(composer, /model=\{harnessModel\} provider=\{harnessProvider\}/);
  const dive = read("components/dashboard/InChatDive.tsx");
  assert.match(dive, /<VenusDiveLogo size=\{30\} \/>/);
  assert.doesNotMatch(dive, /<span className="hidden md:inline">Venus Dive<\/span>/);
  const page = read("app/dashboard/page.tsx");
  assert.equal((page.match(/onDiveSummary=\{stableDiveSummary\}/g) || []).length, 2);
  // exact chat model, powerModel wala badla hua model nahi
  assert.match(page, /harnessModel=\{activeChat\.model\} harnessProvider=\{activeChat\.provider\}/);
});

test("preload chat model/provider giraata nahi (30 Dec jad)", () => {
  const preload = read("desktop/preload.js");
  assert.match(preload, /model: String\(ctx\.model/);
  assert.match(preload, /provider: String\(ctx\.provider/);
});

test("free model dive local engine se, exact model, frame file ke saath", () => {
  const main = read("desktop/lib/dive-main.js");
  assert.match(main, /freeModel = String\(provider \|\| ""\)\.toLowerCase\(\) === "opencodefree"/);
  assert.match(main, /deps\.freeDiveStep\(\{ model, prompt, imageBase64: noImageMode \? null : got\.frame\.jpegBase64/);
  assert.match(main, /FREE_FINAL/);
  const local = read("desktop/local-main.js");
  assert.match(local, /freeDiveStep: async/);
  assert.match(local, /ensureOpencodeInstalled\("dive"\)/);
  assert.match(local, /fs\.unlinkSync\(framePath\)/);
  const engine = read("desktop/lib/opencode-engine.js");
  assert.match(engine, /args\.push\("--file", imagePath\)/);
  assert.match(engine, /cannot see the screen/);
  // web par free dive saaf message, chup-chaap model swap nahi
  assert.match(read("components/dashboard/InChatDive.tsx"), /free model, which lives in the AgenticVenus PC app/);
});

test("local dive prompt: JSON only, safety, crop, history", () => {
  const p = diveCore.buildLocalDivePrompt({
    command: "Open Chrome", step: 2, agentName: "Chief",
    history: [{ actions: ["click:Chrome"] }],
    crop: { x: 100, y: 100, w: 500, h: 500 },
    elements: [{ label: "Send", role: "button", x: 300, y: 300 }],
    screen: { width: 1280, height: 800 },
  });
  assert.match(p, /ONLY one JSON object/);
  assert.match(p, /never click Send, Delete, Pay/);
  assert.match(p, /needs_approval/);
  assert.match(p, /zoomed crop/);
  assert.match(p, /"Send" \(button\) at 400,400/);
  assert.match(p, /click:Chrome/);
  assert.match(p, /cannot see the attached image/);
});

test("parseActions: prose ke beech JSON aur needs_approval actions", () => {
  const a = diveCore.parseActions('Sure! {"status":"working","annotation":"Clicking","actions":[{"type":"click","x":500,"y":400,"label":"OK"}]} done');
  assert.equal(a.actions[0].type, "click");
  const b = diveCore.parseActions(JSON.stringify({
    status: "needs_approval", annotation: "Send this?",
    actions: [{ type: "click", x: 900, y: 900, label: "Send" }],
  }));
  assert.equal(b.needsApproval, true);
  assert.equal(b.actions[0].label, "Send");
  assert.equal(diveCore.safetyGate(b.actions, "").needsConfirm, true);
});

test("cloud PC fast: observe ek call, JPEG, parallel docs, paused poll wake nahi", () => {
  const postman = read("supabase/functions/postman/index.ts");
  assert.match(postman, /action === "observe"/);
  assert.match(postman, /Promise\.all\(\[shot\(\)\.catch/);
  assert.match(postman, /convert \/tmp\/venus-shot\.png -resize 1280x -quality 72/);
  assert.doesNotMatch(postman, /image: `data:image\/png;base64/);
  assert.match(postman, /const \[cur, pcDocRaw, owner\] = await Promise\.all/);
  assert.match(postman, /pcDoc\.paused && action === "tabs"/);
  assert.match(postman, /--user-data-dir=\/home\/user\/\.chrome-agent/);
  assert.match(postman, /cloudCreateWin\.set\(key, idx\)/);
  const runner = read("lib/browser-runner.ts");
  assert.match(runner, /action: "observe"/);
  assert.match(runner, /await sleep\(600\)/);
  assert.doesNotMatch(runner, /await sleep\(2500\)/);
});

test("buddy color = bheje message ka background, contrast ke saath", () => {
  const thread = read("components/dashboard/ChatThread.tsx");
  assert.match(thread, /parseBuddy\(avatarFor\(chatId, agentColor as AvatarColor\)\)\?\.hex/);
  assert.match(thread, /"--vw-me-bg": buddyHex/);
  assert.match(thread, /lum\(buddyHex\) > 0\.5 \? "#1d1b29" : "#ffffff"/);
  assert.match(thread, /style=\{meStyle\}/);
  assert.match(read("components/dashboard/workspace.css"), /\.vw-me \{ background: var\(--vw-me-bg, #0a84ff\) !important;/);
});
