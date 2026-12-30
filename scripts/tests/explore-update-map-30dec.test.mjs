import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const read = (p) => fs.readFileSync(new URL("../../" + p, import.meta.url), "utf8");

// Prince 30 Dec raat: Exploring pahale jaisa hi theek hai (compass chhod do),
// baaki sab commit: Settings Update button, map/image raw JSON kabhi nahi.
test("Exploring animation stays the old radar, compass dropped, others untouched", () => {
  const src = read("components/dashboard/RunBar.tsx");
  assert.match(src, /rb-radar/);
  assert.doesNotMatch(src, /rb-explore|rb-needle|compass/i);
  // baaki sab waisi hi
  for (const cls of ["rb-draft", "rb-think", "rb-seek", "rb-blocks", "rb-fly", "rb-wave2"]) assert.match(src, new RegExp(cls));
});

test("Settings has an Update button wired to the desktop bridge", () => {
  const src = read("components/dashboard/SettingsModal.tsx");
  assert.match(src, /App update/);
  assert.match(src, /Check for update/);
  assert.match(src, /Restart & update/);
  assert.match(src, /checkUpdate/);
  assert.match(read("desktop/preload.js"), /venus:checkUpdate/);
  assert.match(read("desktop/local-main.js"), /venus:installUpdate/);
  const up = read("desktop/lib/auto-update.js");
  assert.match(up, /download-progress/);
  assert.match(up, /status: "ready"/);
});

test("model-invented vmap JSON (query/center lng/leads) draws, raw code never shows", () => {
  const card = read("components/rich/VMapCard.tsx");
  assert.match(card, /raw\.leads/);
  assert.match(card, /m\?\.lng/);
  assert.match(card, /raw\.query/);
  const md = read("components/Markdown.tsx");
  assert.doesNotMatch(md, /\(could not draw\)/);
  assert.match(md, /CardFallback/);
  assert.match(read("components/rich/VLeadsCard.tsx"), /l\.lng/);
});
