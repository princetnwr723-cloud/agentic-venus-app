import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// Always-on automatic (31 Dec): Prince — "Koi button mat dena always on
// rahega agent". No switch in UI, no env gate on the server, cloud queue
// beyond 10 concurrent PCs, owner unlimited.
import {
  cloudSlotStatePure, CLOUD_MAX_CONCURRENT, jobTokenStatePure, weekStartUtcMs,
} from "../../supabase/functions/postman/index.ts";

const read = (p) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");

test("cloud queue: 10 concurrent PCs, 11th waits in line, holder renews", () => {
  const now = Date.now();
  const entries = {};
  for (let i = 0; i < CLOUD_MAX_CONCURRENT; i++) entries["u" + i] = now + 60_000;
  assert.equal(CLOUD_MAX_CONCURRENT, 10);
  const eleventh = cloudSlotStatePure(entries, "u-new", now);
  assert.equal(eleventh.ok, false);
  assert.equal(eleventh.position, 1);
  assert.equal(cloudSlotStatePure(entries, "u0", now).ok, true, "holder keeps slot");
  const expired = { ...entries, u0: now - 1 };
  assert.equal(cloudSlotStatePure(expired, "u-new", now).ok, true, "expired lease frees slot");
});

test("no button anywhere: card is status-only, client auto-seals, server has no env gate", () => {
  const card = read("components/dashboard/AlwaysOnCard.tsx");
  assert.ok(!/Switch on|Switch off|disableAlwaysOn|enableAlwaysOn/.test(card),
    "status card must not offer an on/off button");
  const client = read("lib/always-on-client.ts");
  assert.match(client, /ALWAYS_ON_ENABLED = true/);
  assert.match(client, /ensureAlwaysOn/);
  const keys = read("lib/keys-context.tsx");
  assert.match(keys, /ensureAlwaysOn\(apiKeys, getModelPref\(\)\)/,
    "keys load -> always-on seals by itself");
  const postman = read("supabase/functions/postman/index.ts");
  assert.ok(!postman.includes('env.ALWAYS_ON_ENABLED'),
    "server runner must not wait for an env switch");
  assert.match(postman, /Waiting in line for a cloud computer/);
});

test("approval card: Needs your OK, Send it / Review first, never expires", () => {
  const card = read("components/dashboard/JobCard.tsx");
  assert.match(card, /Needs your OK/);
  assert.match(card, /Send it/);
  assert.match(card, /Review first/);
  assert.match(card, /never expires/);
});

test("limits: Prince's numbers stay, trial caps stay", () => {
  const now = Date.now();
  assert.equal(jobTokenStatePure("pro", false, { tokenWeekStart: weekStartUtcMs(now), tokensWeek: 19_000_000 }, now).exhausted, false);
  assert.equal(jobTokenStatePure("plus", true, { trialTokens: 5_000_000 }, now).exhausted, true);
  assert.equal(jobTokenStatePure("max", false, { tokenWeekStart: weekStartUtcMs(now), tokensWeek: 100_000_000 }, now).exhausted, true);
});
