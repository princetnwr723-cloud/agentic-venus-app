import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const dive = require("../../desktop/lib/venus-dive.js");
const read = (p) => fs.readFileSync(new URL("../../" + p, import.meta.url), "utf8");

// Prince 1 Jan 15:30 video: Working pill atka, kuch khula nahi. Jad: natural
// bolne ke tareeke instant plan se bahar girke free-model loop me ja rahe the
// (50s timeout x 4 attempt), aur Windows voice recognizer na mile to chup-chaap
// mar jata tha. Ye test teeno jad band rakhta hai.
test("version is 1.0.42 everywhere Prince looks", () => {
  assert.match(read("desktop/package.json"), /"version": "1\.0\.42"/);
  assert.match(read("lib/build-version.ts"), /1\.0\.42/);
});
test("natural Hinglish open command instant hai, model wait nahi", () => {
  for (const t of ["open chrome browser", "chrome browser kholo", "chrome khol do bhai",
    "bhai zara chrome khol do", "you tube kholo", "open you tube", "open chrome app",
    "chrome", "youtube"])
    assert.ok(dive.fastDivePlan(t), t);
  assert.deepEqual(dive.fastDivePlan("open chrome and youtube").labels, ["Chrome", "YouTube"]);
});
test("safety waisi hi: complex/negated/question instant nahi", () => {
  for (const t of ["open chrome and check email", "dont open chrome", "chrome mat kholo",
    "how to open chrome", "open chrome and delete file"])
    assert.equal(dive.fastDivePlan(t), null, t);
});
test("free model step wait chhota, Working minutes nahi atkega", () => {
  const src = read("desktop/lib/dive-main.js");
  assert.match(src, /Math\.min\(profile\.stepTimeoutMs, 20000\)/);
  assert.match(src, /attempt < \(freeModel \? 1 : 3\)/);
});
test("Windows voice installed recognizer chunta hai, fail par card aata hai", () => {
  const src = read("desktop/lib/dive-main.js");
  assert.match(src, /InstalledRecognizers/);
  assert.match(src, /ERROR\\t/);
  assert.match(src, /voiceWanted/);
});
test("bina command pill Listening hai, Working nahi", () => {
  const src = read("desktop/renderer/dive.html");
  assert.match(src, /ev\.command && String\(ev\.command\)\.trim\(\)/);
});
