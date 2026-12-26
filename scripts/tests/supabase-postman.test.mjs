import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
// The Supabase Edge Function is the postman now (Cloudflare Worker retired).
// Same logic, new home: these tests pin the routing, health shape, webhook
// signature and the free-plan activity heartbeat with mocks only.
import { handleRequest, routePath, touchActivity, verifyWhopSignature, signCheckout } from "../../supabase/functions/postman/index.ts";

const env = { WHOP_WEBHOOK_SECRET: "ws_fake-test-secret", COMPOSIO_API_KEY: "fake" };

test("supabase route prefix is stripped to the old route names", () => {
  assert.equal(routePath("/functions/v1/postman/health"), "/health");
  assert.equal(routePath("/functions/v1/postman/billing/state"), "/billing/state");
  assert.equal(routePath("/functions/v1/postman"), "/");
  assert.equal(routePath("/health"), "/health");
});

test("health answers on the supabase path, names only, no values", async () => {
  const r = await handleRequest(new Request("https://x.supabase.co/functions/v1/postman/health"), env);
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.ok, true);
  assert.equal(j.host, "supabase");
  assert.equal(j.configured.COMPOSIO_API_KEY, true);
  assert.equal(j.configured.WHOP_API_KEY, false);
  assert.ok(!JSON.stringify(j).includes("fake"));
});

test("unknown route is 404, composio without login asks to sign in", async () => {
  const r404 = await handleRequest(new Request("https://x.supabase.co/functions/v1/postman/nope"), env);
  assert.equal(r404.status, 404);
  const r = await handleRequest(new Request("https://x.supabase.co/functions/v1/postman/composio", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "state" }),
  }), env);
  assert.equal(r.status, 401);
});

test("whop webhook signature still verifies (same scheme as worker)", async () => {
  const raw = JSON.stringify({ type: "payment.succeeded" });
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = "v1," + createHmac("sha256", env.WHOP_WEBHOOK_SECRET).update(`msg1.${ts}.${raw}`).digest("base64");
  assert.equal(await verifyWhopSignature(raw, { id: "msg1", timestamp: ts, signature: sig }, env.WHOP_WEBHOOK_SECRET), true);
  const sigCheckout = await signCheckout("r".repeat(40), "uid1", "pro", true);
  assert.equal(sigCheckout, createHmac("sha256", "r".repeat(40)).update("checkout:uid1:pro:trial").digest("base64url").slice(0, 32));
});

test("activity heartbeat upserts one row and throttles", async () => {
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, o) => { calls.push([String(url), o]); return new Response(null, { status: 201 }); };
  try {
    const e = { SUPABASE_URL: "https://proj.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "svc-fake" };
    const t0 = Date.now() + 10 * 60_000; // past any earlier throttle stamp
    assert.equal(await touchActivity(e, t0), true);
    assert.equal(calls.length, 1);
    assert.match(calls[0][0], /\/rest\/v1\/postman_activity\?on_conflict=id$/);
    assert.equal(calls[0][1].headers.apikey, "svc-fake");
    // second call inside 30 min: no extra database write
    assert.equal(await touchActivity(e, t0 + 60_000), false);
    assert.equal(calls.length, 1);
    // missing table / network error never throws into a request
    globalThis.fetch = async () => { throw new Error("down"); };
    assert.equal(await touchActivity(e, t0 + 31 * 60_000), false);
  } finally { globalThis.fetch = realFetch; }
});
