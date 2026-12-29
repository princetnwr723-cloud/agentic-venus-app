import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../../desktop/renderer/dive.html", import.meta.url), "utf8");
const main = readFileSync(new URL("../../desktop/lib/dive-main.js", import.meta.url), "utf8");

test("panel is a small pill: no Astra, no note, no chip crowd", () => {
  assert.ok(!html.includes("GPT-6.3"));
  assert.ok(!html.includes("Fable"));
  assert.ok(!html.includes("metaChip"));
  assert.ok(!html.includes("MODEL_NOTE"));
  assert.ok(html.includes('id="mModel"')); // chat model name shows here
});

test("mic turns on by itself when the panel opens", () => {
  assert.match(html, /startMic\(\);\s*<\/script>/);
});

test("overlay window is compact, top-centre", () => {
  assert.match(main, /Math\.min\(600, wa\.width - 24\)/);
  assert.match(main, /height: 250/);
  assert.ok(!main.includes("GPT-6.3 Astra / Fable 5.2 are recommended"));
});
