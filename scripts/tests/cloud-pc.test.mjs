import test from "node:test";
import assert from "node:assert/strict";
import { CLOUD_LIMITS, cloudAllowance, connectFrame, parseConnectFrames } from "../../supabase/functions/postman/index.ts";

test("Prince exact cloud limits", () => {
  assert.deepEqual(CLOUD_LIMITS.pro, { hours: 30, trialHours: 3, cpu: 4, memoryMB: 4096, browsers: 2 });
  assert.deepEqual(CLOUD_LIMITS.plus, { hours: 60, trialHours: 3, cpu: 4, memoryMB: 8192, browsers: 3 });
  assert.deepEqual(CLOUD_LIMITS.max, { hours: 100, trialHours: 5, cpu: 8, memoryMB: 8192, browsers: 5 });
});
test("trial allowance stops at cap, free plan blocked", () => {
  assert.equal(cloudAllowance("pro", true, 2 * 3600).ok, true);
  assert.equal(cloudAllowance("pro", true, 3 * 3600).ok, false);
  assert.equal(cloudAllowance("free", false, 0).ok, false);
  assert.equal(cloudAllowance("max", false, 99 * 3600).leftSec, 3600);
});
test("connect frame round trip", () => {
  const frames = parseConnectFrames(connectFrame({ process: { cmd: "/bin/bash" } }));
  assert.equal(frames.length, 1);
  assert.equal(frames[0].flag, 0);
  assert.equal(frames[0].data.process.cmd, "/bin/bash");
});
import { cloudCreateAttempts } from "../../supabase/functions/postman/index.ts";
test("cloud create falls back to template-default size (29 Dec 400)", () => {
  const bodies = cloudCreateAttempts("desktop", 4, 4096, "u1");
  assert.equal(bodies[0].cpuCount, 4);
  assert.equal(bodies[1].cpuCount, undefined);
  assert.equal(bodies[1].memoryMB, undefined);
  assert.equal(bodies.at(-1).autoPause, undefined);
  assert.ok(bodies.every((b) => b.templateID === "desktop" && b.network.allowPublicTraffic));
});
