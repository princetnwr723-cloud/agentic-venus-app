// Pure-logic tests for the sync mapping rules (mirrors lib/firebase-sync.ts).
// Run: node --test tests/firebase-sync.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";

function mapPlanDoc(d, now = Date.now()) {
  const raw = String(d?.plan ?? "free");
  const plan = (["pro", "plus", "max"].includes(raw) ? raw : "free");
  const legacyTrial = Boolean(d?.trial) && !d?.trialing;
  const active = !legacyTrial && plan !== "free" && d?.status === "active" && Number(d?.accessUntil ?? 0) > now;
  return { plan: active ? plan : "free", access: active ? "paid" : "free", trialing: active && Boolean(d?.trialing) };
}
function cleanProfilePatch(patch) {
  const max = { name: 80, phone: 24, company: 80, role: 80, location: 80, website: 200, bio: 600 };
  const out = {};
  for (const k of Object.keys(max)) {
    if (k in patch && patch[k] !== undefined) out[k] = String(patch[k] ?? "").replace(/\s+/g, " ").trim().slice(0, max[k]);
  }
  if (patch.theme === "dark" || patch.theme === "light") out.theme = patch.theme;
  return out;
}
const NOW = 1_800_000_000_000;

test("active pro plan syncs as paid", () => {
  assert.deepEqual(mapPlanDoc({ plan: "pro", status: "active", accessUntil: NOW + 1000 }, NOW),
    { plan: "pro", access: "paid", trialing: false });
});
test("expired plan falls back to free (app cannot keep a dead plan)", () => {
  assert.equal(mapPlanDoc({ plan: "max", status: "active", accessUntil: NOW - 1 }, NOW).access, "free");
});
test("legacy trial record never gives access", () => {
  assert.equal(mapPlanDoc({ plan: "pro", status: "active", accessUntil: NOW + 1000, trial: true }, NOW).access, "free");
});
test("paid $1 trial gives access and shows trialing", () => {
  const p = mapPlanDoc({ plan: "plus", status: "active", accessUntil: NOW + 1000, trialing: true }, NOW);
  assert.deepEqual(p, { plan: "plus", access: "paid", trialing: true });
});
test("no plan doc = free, no crash", () => {
  assert.equal(mapPlanDoc(undefined, NOW).plan, "free");
});
test("profile patch caps sizes and drops unknown fields", () => {
  const out = cleanProfilePatch({ name: "  Prince  ", bio: "x".repeat(900), plan: "max", theme: "dark" });
  assert.equal(out.name, "Prince");
  assert.equal(out.bio.length, 600);
  assert.equal("plan" in out, false);
  assert.equal(out.theme, "dark");
});
