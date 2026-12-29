import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");

// Prince's photo (29 Dec): panel stuck on "Opening your computer…" and the
// owner saw "2 vCPU · 2 GB RAM · Start trial".
test("owner state reaches the app, panel never shows trial to owner", () => {
  assert.match(read("supabase/functions/postman/index.ts"), /plan, owner, access: paid \|\| owner/);
  assert.match(read("lib/access-map.ts"), /owner: Boolean\(d\.owner\)/);
  const panel = read("components/dashboard/PcPanel.tsx");
  assert.match(panel, /ownerAccess \? "Owner · 4 vCPU · 4 GB RAM · No limits"/);
  assert.match(panel, /!access \? "Cloud computer"/); // no trial flash while loading
});

test("wake does not wait for Chrome and screen is not initialised twice", () => {
  const postman = read("supabase/functions/postman/index.ts");
  const wake = postman.slice(postman.indexOf('action === "wake"'), postman.indexOf('action === "pause"'));
  assert.doesNotMatch(wake, /ENSURE_CHROME/);
  const dash = read("app/dashboard/page.tsx");
  assert.match(dash, /if \(data\.url\) \{ patchSession\(chatId, \{ screenUrl: data\.url, status: "ready"/);
});

test("cloud calls time out instead of hanging on Opening forever", () => {
  assert.match(read("lib/postman-client.ts"), /AbortSignal\.timeout\(120_000\)/);
  assert.match(read("lib/postman-client.ts"), /took too long to open/);
  const postman = read("supabase/functions/postman/index.ts");
  assert.match(postman, /signal: AbortSignal\.timeout\(30_000\)/);
  assert.match(postman, /signal: AbortSignal\.timeout\(timeoutMs \+ 15_000\)/);
});
