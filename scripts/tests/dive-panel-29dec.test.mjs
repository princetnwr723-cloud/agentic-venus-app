import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../../desktop/renderer/dive.html", import.meta.url), "utf8");
const main = readFileSync(new URL("../../desktop/lib/dive-main.js", import.meta.url), "utf8");
const preload = readFileSync(new URL("../../desktop/renderer/dive-preload.js", import.meta.url), "utf8");

// Prince reference photo (29 Dec raat): bas buddy + safed "Listening" pill + stop.
test("chalte waqt bas buddy + Listening pill + stop dikhta hai", () => {
  assert.ok(html.includes('id="buddy"'));
  assert.ok(html.includes('id="label">Listening<'));
  assert.ok(html.includes('id="stop"'));
  // Model naam, Fast/Balanced, salah, chip — kuch nahi dikhta
  assert.ok(!html.includes("GPT-6.3"));
  assert.ok(!html.includes("Fable"));
  assert.ok(!html.includes("mModel"));
  assert.ok(!html.includes("speedBtn"));
  assert.ok(!html.includes(">Fast<"));
  assert.ok(!html.includes("Balanced"));
  // Type box sirf mic fail hone par card me khulta hai
  assert.ok(html.includes('id="typeRow"'));
  assert.match(html, /#typeRow\{display:none/);
});

test("pill par haal dikhta hai: Listening / Working / Paused", () => {
  assert.ok(html.includes('"Working"'));
  assert.ok(html.includes('"Paused"'));
  assert.ok(html.includes('"Stopped"'));
});

test("mic khulte hi on, bolne se kaam", () => {
  assert.match(html, /startMic\(\);\s*<\/script>/);
});

test("window chhota pill hai, card par hi bada hota hai", () => {
  assert.match(main, /Math\.min\(240, wa\.width - 24\)/);
  assert.match(main, /height: 132/);
  assert.ok(main.includes('"dive:resize"'));
  assert.ok(preload.includes("dive:resize"));
  assert.ok(!main.includes("GPT-6.3 Astra / Fable 5.2 are recommended"));
});
