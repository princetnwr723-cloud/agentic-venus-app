// Harness reply fast (Prince, 1 Jan): "check my complete system" par
// Thinking atka, reply nahi aaya. Jad: chhota read-only command bhi
// pehle planning pass phir work loop se guzarta tha, system report ke
// liye native tool nahi tha, ek hung model call 180s tak rukta tha, aur
// "complete pc" wala asal task scope-switch samajh liya jata tha.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const { VenusHarness } = require(path.join(root, "desktop/lib/venus-harness.js"));

test("version is 1.0.47 everywhere Prince looks", () => {
  assert.match(read("desktop/package.json"), /"version": "1\.0\.47"/);
  assert.match(read("lib/build-version.ts"), /BUILD_VERSION = "1\.0\.47"/);
});

test("system_info: ek call me poori system report, koi secret nahi", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "venus-sysinfo-"));
  const harness = new VenusHarness({ homeDir: dir });
  await harness.useWholePc("chat-sys");
  const r = await harness.tool("chat-sys", "system_info", {}, { mode: "plan" });
  assert.equal(r.ok, true);
  assert.ok(r.system.cpuCores >= 1);
  assert.ok(r.system.totalMemoryGB > 0);
  assert.ok(r.system.uptimeHours >= 0);
  assert.equal(r.system.scope, "pc");
  assert.doesNotMatch(JSON.stringify(r), /SECRET|api[_-]?key/i);
});

test("chhota read-only command planning pass skip, seedha reply", () => {
  const client = read("lib/venus-harness-client.ts");
  assert.match(client, /isSimpleHarnessTask\(input\.task\)/);
  assert.match(client, /system_info/);
  assert.match(client, /Checking your system/);
  assert.match(client, /timeoutMs: 75_000/);
  assert.doesNotMatch(client, /timeoutMs: 180_000/);
  // Prince 1 Jan beast: fixed planning pass hata, ek goal loop hai
  assert.match(client, /planBeastGoal/);
  assert.doesNotMatch(client, /Planning the work/);
});

test("reply guarantee: JSON na aaye to seedha jawab final reply", () => {
  const client = read("lib/venus-harness-client.ts");
  assert.match(client, /jsonRepairs > 2/);
  assert.match(client, /return raw\.trim\(\)\.slice\(0, 12_000\)/);
});

test("asal task scope-switch nahi banta, runbar turant dikhta hai", () => {
  const harness = read("components/dashboard/VenusHarness.tsx");
  assert.match(harness, /const realTask =/);
  assert.match(harness, /!realTask &&/);
  assert.match(harness, /id: "h-start", label: "Checking the work"/);
});
