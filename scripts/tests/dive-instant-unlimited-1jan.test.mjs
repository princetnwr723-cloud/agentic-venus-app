import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const dive = require("../../desktop/lib/venus-dive.js");
const read = (p) => fs.readFileSync(new URL("../../" + p, import.meta.url), "utf8");

test("version is 1.0.47 everywhere Prince looks", () => {
  assert.match(read("desktop/package.json"), /"version": "1\.0\.47"/);
  assert.match(read("lib/build-version.ts"), /1\.0\.47/);
});
test("bolte hi: open Chrome / YouTube bina model ke instant plan", () => {
  assert.equal(dive.fastDivePlan("open chrome").actions[0].name, "chrome");
  assert.equal(dive.fastDivePlan("Open YouTube").actions[0].name, "https://www.youtube.com");
  assert.equal(dive.fastDivePlan("youtube kholo").labels[0], "YouTube");
  assert.equal(dive.fastDivePlan("open youtube.com").labels[0], "YouTube");
  assert.deepEqual(dive.fastDivePlan("open chrome and then open youtube").labels, ["Chrome", "YouTube"]);
  assert.deepEqual(dive.fastDivePlan("chrome kholo aur gmail kholo").labels, ["Chrome", "Gmail"]);
  assert.equal(dive.fastDivePlan("search cats").kind, undefined);
  assert.match(dive.fastDivePlan("search cats").summary, /Searched for cats/);
});
test("complex command instant nahi, model loop ko jayega", () => {
  assert.equal(dive.fastDivePlan("open chrome and check my email"), null);
  assert.equal(dive.fastDivePlan("how do i open chrome"), null);
  assert.equal(dive.fastDivePlan("open chrome and delete that file"), null);
  assert.equal(dive.fastDivePlan("check pending emails and tasks"), null);
});
test("unlimited steps: koi step cap nahi", () => {
  assert.equal(dive.speedProfile("fast").maxSteps, Infinity);
  assert.equal(dive.speedProfile("balanced").maxSteps, Infinity);
  const src = read("desktop/lib/dive-main.js");
  assert.match(src, /for \(let step = 0; ; step\+\+\)/);
  assert.doesNotMatch(src, /reached its step limit/);
});
test("follow-up command queue + abort, purane step peeche nahi atkega", () => {
  const src = read("desktop/lib/dive-main.js");
  assert.match(src, /pendingFast/);
  assert.match(src, /schedulePendingAfterRun/);
  assert.match(src, /signal: freeCtrl\.signal/);
  assert.match(read("desktop/lib/opencode-engine.js"), /signal\.addEventListener\("abort", onAbort/);
  assert.match(read("desktop/local-main.js"), /signal \}\)/);
});
test("windows voice interim + kam silence, prep bolte-bolte", () => {
  const src = read("desktop/lib/dive-main.js");
  assert.match(src, /SpeechHypothesized/);
  assert.match(src, /INTERIM/);
  assert.match(src, /EndSilenceTimeout = \[TimeSpan\]::FromMilliseconds\(450\)/);
  assert.match(read("desktop/renderer/dive.html"), /ev\.interim/);
});
