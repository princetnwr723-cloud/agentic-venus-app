import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import worker, { verifyWhopSignature, signCheckout, verifyCheckout, classifyWhopEvent,
  activationPatch, effectivePlan, checkoutBlock, trialEligiblePure, fsEncode, fsDecode, validChallenge, mintCustomToken } from "../../postman/worker.mjs";

const SECRET = "ws_fake-test-secret";
const RUNNER = "r".repeat(40);
const env = { WHOP_WEBHOOK_SECRET: SECRET, ROUTINE_RUNNER_SECRET: RUNNER,
  WHOP_PLAN_PRO: "plan_pro", WHOP_PLAN_PLUS: "plan_plus", WHOP_PLAN_MAX: "plan_max",
  WHOP_PLAN_PRO_TRIAL: "plan_pro_trial" };

test("whop signature: standard webhooks base64, whole ws_ secret", async () => {
  const raw = JSON.stringify({ type: "payment.succeeded" });
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = "v1," + createHmac("sha256", SECRET).update(`msg1.${ts}.${raw}`).digest("base64");
  assert.equal(await verifyWhopSignature(raw, { id: "msg1", timestamp: ts, signature: sig }, SECRET), true);
  assert.equal(await verifyWhopSignature(raw + "x", { id: "msg1", timestamp: ts, signature: sig }, SECRET), false);
  const old = String(Math.floor(Date.now() / 1000) - 3600);
  const sigOld = "v1," + createHmac("sha256", SECRET).update(`msg1.${old}.${raw}`).digest("base64");
  assert.equal(await verifyWhopSignature(raw, { id: "msg1", timestamp: old, signature: sigOld }, SECRET), false);
});

test("checkout signature matches website scheme", async () => {
  const want = createHmac("sha256", RUNNER).update("checkout:uid1:pro:trial").digest("base64url").slice(0, 32);
  assert.equal(await signCheckout(RUNNER, "uid1", "pro", true), want);
  assert.equal(await verifyCheckout(RUNNER, "uid1", "pro", want, true), true);
  assert.equal(await verifyCheckout(RUNNER, "uid1", "max", want, true), false);
});

test("trial payment stays capped; conversion grants full plan", async () => {
  const sig = await signCheckout(RUNNER, "uid1", "pro", true);
  const trialEvent = { type: "payment.succeeded", data: { id: "pay1", membership_id: "mem1",
    plan_id: "plan_pro_trial", amount: 1,
    metadata: { venus_uid: "uid1", venus_plan: "pro", venus_trial: "1", venus_sig: sig } } };
  const a = await classifyWhopEvent(trialEvent, { env });
  assert.equal(a.kind, "activate"); assert.equal(a.trial, true);
  const grant = activationPatch(null, a);
  assert.equal(grant.action, "grant"); assert.equal(grant.patch.trialing, true);
  assert.equal(effectivePlan({ ...grant.patch }), "pro");
  // duplicate trial never re-grants
  assert.equal(activationPatch({ ...grant.patch }, a).action, "duplicate");
  // conversion: full price on trial variant
  const conv = await classifyWhopEvent({ ...trialEvent, data: { ...trialEvent.data, id: "pay2", amount: 29 } }, { env });
  assert.equal(conv.trial, false);
  const full = activationPatch({ ...grant.patch }, conv);
  assert.equal(full.action, "grant"); assert.equal(full.patch.trialing, false);
  assert.ok(full.patch.everPaidAt > 0);
});

test("swapped plan metadata is unclaimed; lower plan never replaces bigger", async () => {
  const sig = await signCheckout(RUNNER, "uid1", "pro", false);
  const bad = await classifyWhopEvent({ type: "payment.succeeded", data: { id: "p", membership_id: "m",
    plan_id: "plan_max", metadata: { venus_uid: "uid1", venus_plan: "pro", venus_sig: sig } } }, { env });
  assert.equal(bad.kind, "unclaimed");
  const now = Date.now();
  const cur = { plan: "max", status: "active", accessUntil: now + 86400000, renewsAt: now + 86400000, subscriptionId: "memX" };
  const lower = activationPatch(cur, { plan: "pro", trial: false, at: now, periodMs: 31 * 86400000, membershipId: "memY" }, now);
  assert.equal(lower.action, "lower");
  assert.match(checkoutBlock(cur, "pro", false, now), /bigger/);
  assert.equal(trialEligiblePure({ trialUsedAt: 1 }), false);
  assert.equal(trialEligiblePure(null), true);
});

test("firestore encode/decode roundtrip + health shape", async () => {
  const v = { plan: "pro", n: 42, ok: true, ids: { pro: "x" } };
  assert.deepEqual(fsDecode(fsEncode(v)), v);
  const r = await worker.fetch(new Request("https://postman/health"), env);
  const j = await r.json();
  assert.equal(j.role, "postman"); assert.equal(j.configured.WHOP_PLAN_PRO, true);
  assert.equal(j.configured.FIREBASE_PRIVATE_KEY, false);
});


test("native login: challenge shape, custom token claims, page never localhost", async () => {
  assert.equal(validChallenge("a".repeat(43)), true);
  assert.equal(validChallenge("short"), false);
  assert.equal(validChallenge("a".repeat(42) + "!"), false);
  const { generateKeyPairSync } = await import("node:crypto");
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" });
  const tok = await mintCustomToken(
    { FIREBASE_CLIENT_EMAIL: "svc@example.iam.gserviceaccount.com", FIREBASE_PRIVATE_KEY: pem }, "uid9", 1700000000);
  const payload = JSON.parse(Buffer.from(tok.split(".")[1], "base64url").toString());
  assert.equal(payload.uid, "uid9");
  assert.equal(payload.aud, "https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit");
  const pageRes = await worker.fetch(new Request("https://postman/native-login?challenge=" + "a".repeat(43)),
    { ...env, FIREBASE_API_KEY: "public-key", FIREBASE_AUTH_DOMAIN: "x.firebaseapp.com", FIREBASE_PROJECT_ID: "x", FIREBASE_APP_ID: "1:2:web:3" });
  const html = await pageRes.text();
  assert.match(html, /Continue with/);
  assert.doesNotMatch(html, /localhost/);
  const done = await (await worker.fetch(new Request("https://postman/checkout-done"), env)).text();
  assert.match(done, /agenticvenus:\/\/auth/);
  const bad = await worker.fetch(new Request("https://postman/auth/redeem",
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: "x", verifier: "short" }) }), env);
  assert.equal(bad.status, 400);
});
