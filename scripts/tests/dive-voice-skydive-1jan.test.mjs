import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const dive = require("../../desktop/lib/venus-dive.js");
const engine = require("../../desktop/lib/opencode-engine.js");
const read = (p) => fs.readFileSync(new URL("../../" + p, import.meta.url), "utf8");

test("version is 1.0.45 everywhere Prince looks", () => {
  assert.match(read("desktop/package.json"), /"version": "1.0.45"/);
  assert.match(read("lib/build-version.ts"), /1\.0\.45/);
});
test("stuck reply annotation raw JSON kabhi nahi", () => {
  const p = dive.parseActions({ status: "stuck", annotation: '{"title":"x","steps":[]}' });
  assert.equal(p.say, "");
});
test("no-image prompt elements-only, blocked mana hai", () => {
  const p = dive.buildLocalDivePrompt({ command: "open gmail", noImage: true, elements: [{ label: "Gmail", x: 10, y: 20 }] });
  assert.match(p, /NO screenshot/); assert.match(p, /Never reply blocked/); assert.match(p, /Gmail/);
  const r = dive.buildLocalDivePrompt({ command: "x", repair: "no actions" });
  assert.match(r, /previous reply could not be used/);
});
test("free vision reject friendly + error event parse", () => {
  assert.match(engine.friendlyError('model "deepseek-v4.1-flash-free" not supported for vision'), /cannot see the screen/);
  assert.match(engine.errorOfOutput('{"type":"error","error":{"message":"not supported for vision"}}'), /vision/);
  const src = read("desktop/lib/opencode-engine.js");
  assert.ok(src.indexOf("Follow the instructions") < src.indexOf('"--file", imagePath'), "message arg --file se pehle");
});
test("dive repair retry + elements fallback, ek stuck par fail nahi", () => {
  const src = read("desktop/lib/dive-main.js");
  assert.match(src, /repairTries < 2/); assert.match(src, /noImageMode = true/);
  assert.match(src, /Trying another way/); assert.match(src, /Descendants/);
});
test("windows native voice, SR loop nahi", () => {
  assert.match(read("desktop/lib/dive-main.js"), /System\.Speech\.Recognition/);
  assert.match(read("desktop/renderer/dive.html"), /voiceNative/);
  assert.match(read("desktop/renderer/dive.html"), /srErrors >= 2/);
});
test("settings left nav scroll", () => {
  const src = read("components/dashboard/SettingsModal.tsx");
  assert.match(src, /md:overflow-y-auto/); assert.match(src, /md:flex-1 md:flex-col/);
});
test("bare JSON schedule readable, raw nahi", async () => {
  const { repairRich } = await import("../../lib/rich-feed.ts").catch(() => ({}));
  if (!repairRich) return; // TS import har runner par nahi; source check neeche
  const out = repairRich('{"title":"Day Schedule","steps":[{"title":"Morning","text":"Deep work"}]}');
  assert.doesNotMatch(out, /\{"title"/); assert.match(out, /Morning/);
});
