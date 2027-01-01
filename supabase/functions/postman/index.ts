// @ts-nocheck — Deno Edge Function, type-checked by Supabase, not by Next.js.
// AgenticVenus POSTMAN — Supabase Edge Function (free). Thin only, by Prince's rule:
// payment news + plan buy/state/portal + coworker-email inbox store + heartbeat
// + connectors catalog/sign-in (Composio owner key cannot ship in the app).
// It runs the agent ONLY for always-on opt-in users (sealed key, /jobs);
// for everyone else it never runs the agent and never holds their key.
// The app (PC/Mac/Linux/Android) runs the agent locally with the user's own key;
// Firebase holds chats/profile/plan; the website is landing only. No Vercel,
// no Cloudflare Worker: Prince moved the postman to Supabase (26 Dec 2026) so
// the owner keys live in one dashboard he only has to paste them into once.
//
// Deploy: Supabase Dashboard -> Edge Functions -> Deploy a new function ->
// Via Editor -> name it exactly "postman" -> paste this whole file -> Deploy.
// Then open the function -> Details -> turn OFF "Verify JWT" (the app sends a
// Firebase ID token, not a Supabase JWT; this code verifies the Firebase
// token itself, and Whop/Resend webhooks verify their own signatures).
// Full step-by-step for Prince: docs/SUPABASE-SETUP-Prince.md
// Part 3 routes: /voice /proactive /watchers /brief /routines(+hook,
// /api/device/plan|run exact phone alarm) /attachments /artifacts(+public)
// /skills /onboarding /missions /coworker /devices /device-status /status
// /vault(+health) /profile /memory /identity /orgs /plan-engine (BETA gate)
// /chatgpt (gated) /link-wallet(+callback) /channel-pay /vpassword
// /mcp-connections /mcp-authorize /api/mcp(+oauth) /computer-setup /repo
// /fix /fount /tijori/owner|complete /vmaps(+tiles) /site-public|data|track
// /web-push /agent. Optional new secrets: CHATGPT_SIGNIN_ENABLED (only after
// OpenAI approval), FOUNT_ENABLED, LINK_* + STRIPE_PUBLISHABLE_KEY (only if
// Stripe issues a Link client), CHANNEL_PAY_PEPPER, VAPID_*, ARTIFACT_SALT.
//
// Secrets (Supabase Dashboard -> Edge Functions -> Secrets; values
// dashboard-to-dashboard only, NEVER in chat / repo / app):
//   WHOP_API_KEY, WHOP_WEBHOOK_SECRET (ws_...), WHOP_PLAN_PRO, WHOP_PLAN_PLUS,
//   WHOP_PLAN_MAX, WHOP_COMPANY_ID (optional), WHOP_PLAN_PRO_TRIAL / _PLUS_TRIAL /
//   _MAX_TRIAL (optional; else read from Firestore ops/whopTrialVariants),
//   ROUTINE_RUNNER_SECRET (32+ chars; SAME value as before, so signed checkout
//   metadata keeps verifying), FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL,
//   FIREBASE_PRIVATE_KEY, OWNER_EMAILS (optional, comma list),
//   RESEND_WEBHOOK_SECRET (optional), COMPOSIO_API_KEY (connectors in the app;
//   without it /composio answers configured:false and the screen shows a setup
//   note), COMPOSIO_BASE_URL / COMPOSIO_TOOL_VERSION (optional),
//   APP_PUBLIC_URL (optional, default https://www.agenticvnus.xyz; connector
//   sign-in returns to APP_PUBLIC_URL/connectors?connected=<app>)
// Supabase injects SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY by itself; the
// activity heartbeat below uses them (never add them by hand).
//
// Endpoints (base = https://<project-ref>.supabase.co/functions/v1/postman):
//   GET  /health          -> { ok, role, configured: {name: bool} } (names only)
//   POST /checkout        -> Firebase ID token + {plan} => Whop checkout config/url
//   POST /billing/state   -> Firebase ID token => plan summary (PlansPanel shape)
//   POST /billing/portal  -> Firebase ID token => {url} Whop manage page
//   POST /whop/webhook    -> Whop signed webhook => writes users/{uid}/billing/plan
//   POST /resend/webhook  -> Resend (Svix) signed mail => stored inbox doc only
//   POST /venus-dive/step -> Firebase ID token + {command,frame,...} => one
//                            vision step (frame never stored; safety gate)
//   POST /venus-dive/end  -> Firebase ID token + {sessionId} => meter + forget
//   POST /composio        -> Firebase ID token + {action,...} => connectors
//                            state/toolkits/tools/connect/toggle/auto/disconnect
//                            (no user keys, no chat content, no tool execution)

const DAY = 86_400_000;
const GRACE_MS = 3 * DAY;
export const PLANS = {
  pro: { price: 29, hours: 30, trialPrice: 1, trialHours: 3 },
  plus: { price: 59, hours: 60, trialPrice: 1, trialHours: 3 },
  max: { price: 100, hours: 100, trialPrice: 5, trialHours: 5 },
};
export const TRIAL_DAYS = 3;
const enc = new TextEncoder();
const dec = new TextDecoder();
const str = (v) => (typeof v === "string" ? v : v == null ? "" : String(v));
const obj = (v) => (v && typeof v === "object" ? v : {});
const timeMs = (v) => {
  const n = typeof v === "number" ? (v < 10_000_000_000 ? v * 1000 : v) : Date.parse(str(v));
  return Number.isFinite(n) && n > 0 ? n : 0;
};
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
function safeEq(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
async function hmac(secret, msg) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", key, enc.encode(msg));
}
export async function signCheckout(secret, uid, plan, trial = false) {
  // MUST match lib/billing-server.ts signCheckout exactly.
  return b64url(await hmac(secret, `checkout:${uid}:${plan}${trial ? ":trial" : ""}`)).slice(0, 32);
}
export async function verifyCheckout(secret, uid, plan, sig, trial = false) {
  return Boolean(uid && plan && sig) && safeEq(sig, await signCheckout(secret, uid, plan, trial));
}
/** Whop Standard Webhooks: HMAC-SHA256 over "{id}.{timestamp}.{raw}", key = whole
 *  "ws_..." secret UTF-8 bytes, signature base64 in "v1,<sig>". 5-min replay window.
 *  (The earlier AppuBot-style draft used hex sha256= — that was WRONG for Whop.) */
export async function verifyWhopSignature(raw, h, secret, now = Date.now()) {
  if (!secret || secret.length < 8 || !h.id || !h.signature || !/^\d+$/.test(str(h.timestamp))) return false;
  if (Math.abs(now / 1000 - Number(h.timestamp)) > 300) return false;
  const want = b64(await hmac(secret, `${h.id}.${h.timestamp}.${raw}`));
  return str(h.signature).split(/\s+/).map((x) => (x.startsWith("v1,") ? x.slice(3) : x)).some((g) => safeEq(g, want));
}
export function effectivePlan(d, now = Date.now()) {
  if (!d || !PLANS[d.plan]) return "free";
  if (d.trial && !d.trialing) return "free"; // legacy record never gives access
  return d.status === "active" && Number(d.accessUntil || 0) > now ? d.plan : "free";
}
export function trialEligiblePure(cur, { owner = false, hasBillingRecord = false, emailUsed = false } = {}) {
  if (owner) return false;
  if (cur?.trialUsedAt || cur?.everPaidAt || cur?.trial) return false;
  if (cur?.plan && cur.plan !== "free") return false;
  return !hasBillingRecord && !emailUsed;
}
export function checkoutBlock(cur, plan, owner = false, now = Date.now()) {
  if (owner) return "This account already has full access. No payment is needed.";
  const curId = effectivePlan(cur, now);
  if (curId === "free") return null;
  if (PLANS[plan].price < PLANS[curId].price)
    return `You already have the bigger ${curId} plan. A smaller plan would charge you twice, so checkout is blocked.`;
  if (PLANS[plan].price === PLANS[curId].price && !cur?.cancelled)
    return `Your ${curId} plan is already active. Buying it again would charge you twice.`;
  return null;
}
/** Classify a verified Whop event. Signed metadata + known plan id must agree;
 *  trial stays capped unless conversion evidence (full price / renewal / monthly
 *  active period) — $1 can never unlock full hours. Mirrors lib/whop-core.ts. */
export async function classifyWhopEvent(event, o) {
  const env = o.env, now = o.now ?? Date.now();
  const type = str(event.type), d = obj(event.data);
  const meta = { ...obj(obj(d.membership).metadata), ...obj(d.metadata) };
  const membershipId = str(d.membership_id) || str(obj(d.membership).id) || (type.startsWith("membership.") ? str(d.id) : "");
  const paymentId = str(d.payment_id) || (type.startsWith("payment.") ? str(d.id) : "") || str(obj(d.payment).id);
  const email = str(obj(d.user).email) || str(obj(d.member).email) || str(d.email);
  const manageUrl = str(d.manage_url) || str(obj(d.membership).manage_url);
  const metaUid = str(meta.venus_uid), metaPlan = str(meta.venus_plan), metaTrial = str(meta.venus_trial) === "1";
  const signed = Boolean(metaUid && PLANS[metaPlan] && await verifyCheckout(env.ROUTINE_RUNNER_SECRET || "", metaUid, metaPlan, str(meta.venus_sig), metaTrial));
  const ids = [d.plan_id, d.variant_id, obj(d.plan).id, obj(d.variant).id, obj(d.membership).plan_id,
    obj(d.membership).variant_id, obj(obj(d.membership).plan).id, obj(obj(d.membership).variant).id].map(str).filter(Boolean);
  let mapped = null, mappedTrial = false;
  for (const id of ids) {
    for (const p of Object.keys(PLANS)) {
      if (id && id === str(env[`WHOP_PLAN_${p.toUpperCase()}`]).trim()) { mapped = p; mappedTrial = false; break; }
      const trialId = str(env[`WHOP_PLAN_${p.toUpperCase()}_TRIAL`]).trim() || str(o.trialPlanIds?.[p]);
      if (id && trialId && id === trialId) { mapped = p; mappedTrial = true; break; }
    }
    if (mapped) break;
  }
  const unknownId = ids.length > 0 && !mapped;
  const mObj = type.startsWith("membership.") ? d : obj(d.membership);
  const status = str(mObj.status).toLowerCase();
  const period = () => {
    const start = timeMs(mObj.current_period_start) || timeMs(mObj.renewal_period_start);
    const end = timeMs(mObj.current_period_end) || timeMs(mObj.renewal_period_end) || timeMs(mObj.expires_at);
    if (start && end && end > start && end - start <= 400 * DAY) return { at: start, periodMs: end - start };
    const at = timeMs(d.created_at) || timeMs(event.timestamp) || now;
    return { at, periodMs: 31 * DAY };
  };
  const amount = () => {
    const c = obj(d.amount_charged);
    if (c.amount !== undefined) {
      if (str(c.currency).toLowerCase() && str(c.currency).toLowerCase() !== "usd") return null;
      const n = Number(c.amount); return Number.isFinite(n) ? n : null;
    }
    for (const v of [d.usd_total, d.subtotal, d.amount, d.total]) {
      const n = Number(v); if (Number.isFinite(n) && n > 0) return n;
    }
    return null;
  };
  const activate = () => {
    const signedTrial = signed && metaTrial && (status === "trialing" || type === "payment.succeeded");
    if (unknownId && !signedTrial) return { kind: "unclaimed", membershipId, paymentId, email, note: "unknown Whop plan id" };
    if (unknownId && signedTrial) mappedTrial = true;
    if (signed && mapped && mapped !== metaPlan) return { kind: "unclaimed", membershipId, paymentId, email, note: "metadata plan mismatch" };
    const plan = signed ? metaPlan : mapped;
    if (!plan) return { kind: "unclaimed", membershipId, paymentId, email, note: "no signed metadata / known plan" };
    const { at, periodMs } = period();
    let trial = status === "trialing";
    if (!trial && (mappedTrial || (signed && metaTrial))) {
      const amt = amount();
      const conversion = type === "payment.succeeded" &&
        (str(d.billing_reason).toLowerCase() === "subscription_cycle" ||
          (amt !== null && amt >= PLANS[plan].price * 0.8) ||
          (status === "active" && periodMs >= 20 * DAY));
      const memberConverted = type.startsWith("membership.") && status === "active" && periodMs >= 20 * DAY;
      trial = !conversion && !memberConverted;
    }
    const trialEndsAt = trial
      ? (timeMs(mObj.trial_ends_at) || timeMs(d.trial_ends_at) ||
         ((() => { const e = timeMs(mObj.current_period_end) || timeMs(mObj.renewal_period_end);
                    return e > at && e - at <= (TRIAL_DAYS + 2) * DAY ? e : at + TRIAL_DAYS * DAY; })()))
      : 0;
    return { kind: "activate", uid: signed ? metaUid : "", plan, membershipId, paymentId, at, periodMs,
             manageUrl, email, trial, trialEndsAt,
             cancelAtPeriodEnd: Boolean(d.cancel_at_period_end ?? obj(d.membership).cancel_at_period_end) };
  };
  if (type === "membership.activated" || type === "payment.succeeded") return activate();
  if (type === "membership.updated") {
    if (status === "active" || status === "trialing") {
      if (d.cancel_at_period_end) return { kind: "cancel_scheduled", uid: signed ? metaUid : "", membershipId };
      return activate();
    }
    if (status === "past_due") return { kind: "past_due", uid: signed ? metaUid : "", membershipId, paymentId };
    if (["canceled", "cancelled", "expired", "invalid"].includes(status))
      return { kind: "end", uid: signed ? metaUid : "", membershipId, paymentId, why: `whop membership ${status}` };
    if (d.cancel_at_period_end) return { kind: "cancel_scheduled", uid: signed ? metaUid : "", membershipId };
    return { kind: "ignore", note: `membership.updated ${status}` };
  }
  if (type === "payment.failed" || type === "payment.requires_action")
    return { kind: "past_due", uid: signed ? metaUid : "", membershipId, paymentId };
  if (/^(refund|dispute)\./.test(type))
    return { kind: "end", uid: signed ? metaUid : "", membershipId, paymentId, why: type };
  return { kind: "ignore", note: type || "unknown" };
}
/** Plan doc patch for an activation. Same shape lib/billing-server.ts writes,
 *  so website/app/postman all read one truth. Pure + tested. */
export function activationPatch(cur, a, now = Date.now()) {
  if (a.trial) {
    const sameTrial = cur?.trialing && a.membershipId && cur?.subscriptionId === a.membershipId;
    if (sameTrial) return { action: "duplicate", patch: { cancelled: false, pastDue: false, updatedAt: now } };
    if (cur?.trialUsedAt || cur?.everPaidAt) return { action: "blocked", patch: null };
    if (effectivePlan(cur, now) !== "free" && !cur?.trialing) return { action: "blocked", patch: null };
    return { action: "grant", patch: {
      plan: a.plan, status: "active", cancelled: false, pastDue: false,
      trialing: true, trialEndsAt: a.trialEndsAt, renewsAt: a.trialEndsAt, accessUntil: a.trialEndsAt,
      trialUsedAt: now, provider: "whop", subscriptionId: a.membershipId || undefined,
      ...(a.paymentId ? { saleId: a.paymentId } : {}), ...(a.email ? { email: a.email } : {}),
      ...(a.manageUrl ? { manageUrl: a.manageUrl } : {}), updatedAt: now } };
  }
  const renewsAt = a.at + a.periodMs;
  if (renewsAt + GRACE_MS <= now) return { action: "expired", patch: null };
  const curId = effectivePlan(cur, now);
  const sameSub = a.membershipId && cur?.subscriptionId === a.membershipId;
  if (!sameSub && curId !== "free" && !cur?.trialing && PLANS[a.plan].price < PLANS[curId].price)
    return { action: "lower", patch: null };
  if (curId === a.plan && Number(cur?.renewsAt || 0) >= renewsAt && cur?.status === "active" && !cur?.trialing)
    return { action: "duplicate", patch: cur?.pastDue ? { pastDue: false, updatedAt: now } : null };
  return { action: "grant", patch: {
    plan: a.plan, status: "active", cancelled: Boolean(a.cancelAtPeriodEnd), pastDue: false,
    renewsAt, accessUntil: renewsAt + GRACE_MS, provider: "whop",
    trialing: false, trialEndsAt: 0, everPaidAt: Number(cur?.everPaidAt || 0) || now,
    subscriptionId: a.membershipId || undefined,
    ...(a.paymentId ? { saleId: a.paymentId } : {}), ...(a.email ? { email: a.email } : {}),
    ...(a.manageUrl ? { manageUrl: a.manageUrl } : {}), updatedAt: now } };
}
// ---- Firestore REST (service account; values only in Supabase secrets) ----
export function fsEncode(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === "string") return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(fsEncode) } };
  return { mapValue: { fields: Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, fsEncode(x)])) } };
}
export function fsDecode(f) {
  if (!f || typeof f !== "object") return undefined;
  if ("stringValue" in f) return f.stringValue;
  if ("integerValue" in f) return Number(f.integerValue);
  if ("doubleValue" in f) return f.doubleValue;
  if ("booleanValue" in f) return f.booleanValue;
  if ("nullValue" in f) return null;
  if ("timestampValue" in f) return Date.parse(f.timestampValue);
  if ("arrayValue" in f) return (f.arrayValue.values || []).map(fsDecode);
  if ("mapValue" in f) return Object.fromEntries(Object.entries(f.mapValue.fields || {}).map(([k, x]) => [k, fsDecode(x)]));
  return undefined;
}
const fsDoc = (j) => (j?.fields ? Object.fromEntries(Object.entries(j.fields).map(([k, x]) => [k, fsDecode(x)])) : null);
let tokenCache = { token: "", exp: 0 };
async function googleToken(env) {
  if (tokenCache.token && tokenCache.exp > Date.now() + 60_000) return tokenCache.token;
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(enc.encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const body = b64url(enc.encode(JSON.stringify({
    iss: env.FIREBASE_CLIENT_EMAIL, scope: "https://www.googleapis.com/auth/datastore",
    aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 })));
  const sig = await signRs256(env, `${head}.${body}`);
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${head}.${body}.${sig}` });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error("Firebase service account token failed. Check postman secrets.");
  tokenCache = { token: j.access_token, exp: Date.now() + Number(j.expires_in || 3600) * 1000 };
  return tokenCache.token;
}
let fsImplForTest = null;
/** Test seam only (in-memory Firestore). Production never sets this. */
export function __setFsForTest(fn) { fsImplForTest = fn; }
async function fs(env, method, path, body) {
  if (fsImplForTest) return fsImplForTest(env, method, path, body);
  const r = await fetch(`https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents/${path}`, {
    method, headers: { Authorization: `Bearer ${await googleToken(env)}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, j };
}
const getDoc = async (env, path) => { const r = await fs(env, "GET", path); return r.ok ? fsDoc(r.j) : null; };
async function patchDoc(env, path, patch) {
  const clean = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
  const mask = Object.keys(clean).map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join("&");
  const r = await fs(env, "PATCH", `${path}?${mask}`, { fields: Object.fromEntries(Object.entries(clean).map(([k, v]) => [k, fsEncode(v)])) });
  if (!r.ok) throw new Error(`Firestore write failed (${r.status}).`);
}
async function createDoc(env, collection, id, data) {
  const r = await fs(env, "POST", `${collection}?documentId=${encodeURIComponent(id)}`,
    { fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, fsEncode(v)])) });
  return r; // 409 = already exists (idempotency)
}
async function billingIndexExists(env, uid) {
  const r = await fs(env, "POST", ":runQuery", { structuredQuery: {
    from: [{ collectionId: "billingIndex" }],
    where: { fieldFilter: { field: { fieldPath: "uid" }, op: "EQUAL", value: { stringValue: uid } } },
    limit: 1 } });
  return r.ok && Array.isArray(r.j) && r.j.some((x) => x.document);
}
const emailKey = async (email) => {
  const h = await hmac("venus-trial-email", email.trim().toLowerCase());
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
};
// ---- Firebase ID token verify (app -> postman; no server key in app) ----
let jwkCache = { keys: [], exp: 0 };
export async function verifyFirebaseToken(env, token) {
  const parts = str(token).split(".");
  if (parts.length !== 3) throw new Error("Please sign in again.");
  const parse = (s) => JSON.parse(dec.decode(Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0))));
  const head = parse(parts[0]), payload = parse(parts[1]);
  const now = Math.floor(Date.now() / 1000);
  if (head.alg !== "RS256" || payload.aud !== env.FIREBASE_PROJECT_ID ||
      payload.iss !== `https://securetoken.google.com/${env.FIREBASE_PROJECT_ID}` ||
      !payload.sub || payload.exp <= now || payload.iat > now + 300) throw new Error("Please sign in again.");
  if (!jwkCache.keys.length || jwkCache.exp < Date.now()) {
    const r = await fetch("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com");
    const j = await r.json().catch(() => ({}));
    jwkCache = { keys: j.keys || [], exp: Date.now() + 3600_000 };
  }
  const jwk = jwkCache.keys.find((k) => k.kid === head.kid);
  if (!jwk) throw new Error("Please sign in again.");
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const sig = Uint8Array.from(atob(parts[2].replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, sig, enc.encode(`${parts[0]}.${parts[1]}`));
  if (!ok) throw new Error("Please sign in again.");
  // Email counts ONLY when Firebase says it is verified. The trial-email
  // index and sensitive owner powers key off `email`; an unverified
  // email/password signup with somebody else's address inherits neither
  // (29 Dec). `emailAny` is the raw token email, used ONLY by
  // isOwnerAccess below (plan/limit access for the built-in owner address:
  // 30 Dec the owner, signed in with email+password so email_verified=false,
  // was told the computer needs a paid plan).
  return { uid: payload.sub, email: payload.email_verified === true ? str(payload.email) : "",
    emailAny: str(payload.email), emailVerified: payload.email_verified === true };
}
// Prince's product login email is built in (SHA-256 hash, same set as
// lib/owner.ts; product address only, corrected 29 Dec evening) so he
// is owner — no plan/trial/token/cloud/dive limit — with
// no OWNER_EMAILS secret to set (29 Dec). The secret still works for extra
// owners. `email` here always comes from verifyFirebaseToken above, i.e. it
// is already Firebase-verified.
const BUILTIN_OWNER_EMAIL_HASHES = new Set([
  "1ed5bd8770ba98228178343d3212e441cdbdb80931e673006b4ce93144cdd6c0",
]);
export async function isOwner(env, email) {
  const e = str(email).trim().toLowerCase();
  if (!e) return false;
  if (str(env.OWNER_EMAILS).split(",").map((x) => x.trim().toLowerCase()).filter(Boolean).includes(e)) return true;
  const h = [...new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(e)))]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
  return BUILTIN_OWNER_EMAIL_HASHES.has(h);
}
/**
 * Owner for plan/limit ACCESS only (dive, cloud computer, trial gate,
 * billing state): the built-in owner address counts even when Firebase has
 * not verified it (email+password login never sends a verification mail in
 * this app, so the owner was locked out of his own product — 30 Dec).
 * Firebase allows one account per email, so while the owner's account
 * exists nobody else can register that address. Sensitive powers (tijori,
 * checkout block, trial-email index) keep using verified-only isOwner.
 */
export async function isOwnerAccess(env, email, emailAny) {
  if (await isOwner(env, email)) return true;
  const e = str(emailAny).trim().toLowerCase();
  if (!e) return false;
  const h = [...new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(e)))]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
  return BUILTIN_OWNER_EMAIL_HASHES.has(h);
}
const configured = (env) => Object.fromEntries(
  ["WHOP_API_KEY", "WHOP_WEBHOOK_SECRET", "WHOP_PLAN_PRO", "WHOP_PLAN_PLUS", "WHOP_PLAN_MAX",
   "ROUTINE_RUNNER_SECRET", "FIREBASE_PROJECT_ID", "FIREBASE_CLIENT_EMAIL", "FIREBASE_PRIVATE_KEY",
   "COMPOSIO_API_KEY", "E2B_API_KEY", "MEETINGBAAS_API_KEY", "RESEND_API_KEY"]
    .map((k) => [k, Boolean(str(env[k]).trim())]));
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Authorization, Content-Type, apikey, x-client-info",
               "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS" };
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...cors } });
async function whopApi(env, path, body) {
  const r = await fetch(`https://api.whop.com/api/v1${path}`, { method: "POST",
    headers: { Authorization: `Bearer ${env.WHOP_API_KEY}`, "Content-Type": "application/json", "Api-Version-Date": "2026-12-19" },
    body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Whop: ${str(j?.error?.message || j?.message || r.status).slice(0, 160)}`);
  return j;
}
async function trialIds(env) {
  const out = {};
  for (const p of Object.keys(PLANS)) out[p] = str(env[`WHOP_PLAN_${p.toUpperCase()}_TRIAL`]).trim();
  if (Object.values(out).some((v) => !v)) {
    const rec = await getDoc(env, "ops/whopTrialVariants").catch(() => null);
    for (const p of Object.keys(PLANS)) out[p] = out[p] || str(rec?.ids?.[p]);
  }
  return out;
}
async function handleCheckout(env, req) {
  const { uid, email } = await verifyFirebaseToken(env, str(req.headers.get("authorization")).replace(/^Bearer\s+/i, ""));
  const { plan } = await req.json().catch(() => ({}));
  if (!PLANS[plan]) return json({ error: "Pick a paid plan." }, 400);
  const missing = Object.entries(configured(env)).filter(([, v]) => !v).map(([k]) => k);
  if (missing.length) return json({ error: `Payments are not set up yet. Owner: set ${missing.join(", ")} in the postman (Supabase Edge Function secrets).` }, 503);
  const cur = await getDoc(env, `users/${uid}/billing/plan`);
  const blocked = checkoutBlock(cur, plan, await isOwner(env, email));
  if (blocked) return json({ error: blocked }, 409);
  let eligible = false;
  try {
    const ek = email ? await emailKey(email) : "";
    const emailDoc = ek ? await getDoc(env, `trialEmailIndex/${ek}`) : null;
    eligible = trialEligiblePure(cur, { owner: await isOwner(env, email),
      hasBillingRecord: await billingIndexExists(env, uid),
      emailUsed: Boolean(emailDoc && str(emailDoc.uid) !== uid) });
  } catch { eligible = false; }
  const tids = eligible ? await trialIds(env) : {};
  const trialId = eligible ? str(tids[plan]) : "";
  const trial = Boolean(trialId); // honest: no trial variant => normal price, UI told so
  if (trial && email) await patchDoc(env, `trialEmailIndex/${await emailKey(email)}`, { uid, at: Date.now() }).catch(() => {});
  const metadata = { venus_uid: uid, venus_plan: plan,
    venus_sig: await signCheckout(env.ROUTINE_RUNNER_SECRET, uid, plan, trial), ...(trial ? { venus_trial: "1" } : {}) };
  const origin = str(env.APP_PUBLIC_URL || "https://www.agenticvnus.xyz").replace(/\/$/, "");
  const body = { variant_id: trial ? trialId : str(env[`WHOP_PLAN_${plan.toUpperCase()}`]).trim(), metadata,
    redirect_url: `${origin}/checkout?plan=${plan}&provider=whop`,
    ...(trial ? { trial_eligibility: "once_per_variant" } : {}),
    ...(str(env.WHOP_COMPANY_ID).trim() ? { account_id: str(env.WHOP_COMPANY_ID).trim() } : {}) };
  const j = await whopApi(env, "/checkout_configurations", body);
  const id = str(j.id || j.data?.id), url = str(j.purchase_url || j.data?.purchase_url);
  if (!id && !url) return json({ error: "Whop did not return a checkout." }, 502);
  return json({ provider: "whop", checkoutConfiguration: id, url, whopPlanId: body.variant_id,
    environment: "production", metadata,
    trial: { eligible, active: trial, price: PLANS[plan].trialPrice, days: TRIAL_DAYS,
             hoursCap: PLANS[plan].trialHours, fullPrice: PLANS[plan].price,
             chargeAt: Date.now() + TRIAL_DAYS * DAY } });
}
async function handleState(env, req) {
  const { uid, email, emailAny } = await verifyFirebaseToken(env, str(req.headers.get("authorization")).replace(/^Bearer\s+/i, ""));
  const cur = await getDoc(env, `users/${uid}/billing/plan`);
  const usage = await getDoc(env, `users/${uid}/billing/usage`).catch(() => null);
  const now = Date.now(), plan = effectivePlan(cur, now), paid = plan !== "free";
  const owner = await isOwnerAccess(env, email, emailAny); // owner always has full access, like the server
  const trialing = paid && Boolean(cur?.trialing);
  const limitSec = paid ? (trialing ? PLANS[plan].trialHours : PLANS[plan].hours) * 3600 : null;
  const usedSec = Number(usage?.pcSeconds || 0);
  let eligible = false;
  if (!paid) { try { eligible = trialEligiblePure(cur, { owner: await isOwner(env, email), hasBillingRecord: await billingIndexExists(env, uid) }); } catch {} }
  return json({
    plan, owner, access: paid || owner ? "paid" : "free", canRun: paid || owner, upgradeRequired: !(paid || owner),
    status: paid || owner ? "active" : (cur?.status || "none"),
    cancelled: Boolean(cur?.cancelled), pastDue: Boolean(cur?.pastDue), provider: cur?.provider || null,
    accessUntil: Number(cur?.accessUntil || 0) || null, renewsAt: Number(cur?.renewsAt || 0) || null,
    rel: paid ? `${PLANS[plan].hours} cloud hours/mo` : "", mult: 1,
    windowHours: 720, windowEndsAt: Number(usage?.windowStart || now) + 720 * 3600_000,
    tokens: { pct: 0 },
    pc: { pct: limitSec ? Math.min(100, Math.round((usedSec / limitSec) * 100)) : 0,
          alwaysOn: false, usedSeconds: usedSec, limitSeconds: limitSec },
    video: { used: 0, limit: null, resetsAt: null }, site: { used: 0, limit: null, resetsAt: null },
    trial: trialing ? { active: true, plan, endsAt: Number(cur.trialEndsAt || 0),
      daysLeft: Math.max(0, Math.ceil((Number(cur.trialEndsAt || 0) - now) / DAY)),
      chargeAmount: PLANS[plan].price,
      chargeDate: new Date(Number(cur.trialEndsAt || now)).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }),
      hoursCap: PLANS[plan].trialHours, cancelled: Boolean(cur.cancelled), reminder: Number(cur.trialEndsAt || 0) - now < 2 * DAY } : null,
    trialEligible: eligible,
    syncNote: "Payments switch on automatically once Whop confirms them, usually within a minute.",
  });
}
async function handleWhopWebhook(env, req) {
  const raw = await req.text();
  const h = { id: req.headers.get("webhook-id") || "", timestamp: req.headers.get("webhook-timestamp") || "",
              signature: req.headers.get("webhook-signature") || "" };
  if (!await verifyWhopSignature(raw, h, env.WHOP_WEBHOOK_SECRET)) return json({ ok: false, note: "bad signature" }, 401);
  const seen = await createDoc(env, "billingWebhookSeen", h.id, { at: Date.now(), source: "postman" });
  if (seen.status === 409) return json({ ok: true, note: "duplicate" });
  const event = JSON.parse(raw || "{}");
  const a = await classifyWhopEvent(event, { env, trialPlanIds: await trialIds(env).catch(() => ({})) });
  if (a.kind === "ignore") return json({ ok: true, note: a.note });
  let uid = a.uid, plan = a.plan || "";
  if (!uid) { // renewal without metadata: resolve from our own index
    for (const k of [a.membershipId, a.paymentId]) {
      if (!k) continue;
      const hit = await getDoc(env, `billingIndex/${encodeURIComponent(k)}`);
      if (hit?.uid) { uid = hit.uid; plan = plan || hit.plan; break; }
    }
  }
  if (!uid || a.kind === "unclaimed") {
    await patchDoc(env, `billingUnclaimed/${encodeURIComponent(a.paymentId || a.membershipId || String(Date.now()))}`,
      { at: Date.now(), kind: a.kind, note: a.note || "", email: a.email || "", membershipId: a.membershipId || "", paymentId: a.paymentId || "" }).catch(() => {});
    return json({ ok: true, note: "unclaimed" });
  }
  const cur = await getDoc(env, `users/${uid}/billing/plan`);
  const isCurrent = !cur?.subscriptionId || cur.subscriptionId === a.membershipId || cur.saleId === a.paymentId;
  if (a.kind === "activate") {
    for (const k of [a.membershipId, a.paymentId]) if (k)
      await patchDoc(env, `billingIndex/${encodeURIComponent(k)}`, { uid, plan: a.plan, at: Date.now() }).catch(() => {});
    const { action, patch } = activationPatch(cur, a);
    if (patch) await patchDoc(env, `users/${uid}/billing/plan`, patch);
    if (action === "grant" && a.email)
      await patchDoc(env, `trialEmailIndex/${await emailKey(a.email)}`, { uid, at: Date.now() }).catch(() => {});
    return json({ ok: true, note: action });
  }
  if (!isCurrent) return json({ ok: true, note: "old membership ignored" });
  if (a.kind === "cancel_scheduled") {
    const until = Math.max(Number(cur?.accessUntil || 0), Number(cur?.renewsAt || 0));
    await patchDoc(env, `users/${uid}/billing/plan`, { cancelled: true,
      ...(until ? { accessUntil: Math.min(until, Number(cur?.renewsAt || until)) } : {}), updatedAt: Date.now() });
  } else if (a.kind === "past_due") {
    if (cur?.status === "active")
      await patchDoc(env, `users/${uid}/billing/plan`, { pastDue: true,
        accessUntil: Math.max(Number(cur.accessUntil || 0), Number(cur.renewsAt || 0) + GRACE_MS), updatedAt: Date.now() });
  } else if (a.kind === "end") {
    await patchDoc(env, `users/${uid}/billing/plan`,
      { status: "ended", pastDue: false, trialing: false, accessUntil: 0, updatedAt: Date.now() });
  }
  return json({ ok: true, note: a.kind });
}
async function handleResend(env, req) {
  // Thin only: verify Svix signature, store the mail. The agent reply happens in
  // the app / agent machine with approval — postman never commands an agent.
  const raw = await req.text();
  const secret = str(env.RESEND_WEBHOOK_SECRET);
  if (!secret) return json({ ok: false, note: "resend not set up" }, 503);
  const id = req.headers.get("svix-id") || "", ts = req.headers.get("svix-timestamp") || "", sig = req.headers.get("svix-signature") || "";
  if (!id || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return json({ ok: false }, 401);
  const keyBytes = Uint8Array.from(atob(secret.replace(/^whsec_/, "")), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const want = b64(await crypto.subtle.sign("HMAC", key, enc.encode(`${id}.${ts}.${raw}`)));
  if (!sig.split(/\s+/).map((x) => x.replace(/^v1,/, "")).some((g) => safeEq(g, want))) return json({ ok: false }, 401);
  const event = JSON.parse(raw || "{}");
  await createDoc(env, "resendInbox", id, { at: Date.now(), type: str(event.type),
    to: str(obj(event.data).to?.[0] || obj(event.data).to), from: str(obj(event.data).from),
    subject: str(obj(event.data).subject).slice(0, 200) });
  return json({ ok: true, stored: true });
}
// ---- Connectors (Composio) for the bundled app ----
// Server-side necessity, kept thin: the Composio OWNER key cannot ship inside
// the app, and the app has no /api server. So POST /composio mirrors
// app/api/composio/route.ts (state/toolkits/tools/connect/toggle/auto/
// disconnect) using the COMPOSIO_API_KEY Supabase secret. It receives only
// the connector action, app slug and chat id — never a user API key, chat
// content or agent work, and it never runs a tool. Without the secret it
// answers configured:false so the Connectors screen opens with a setup note.
// Firestore shapes mirror lib/composio-store.ts exactly:
//   users/{uid}/prefs/composio { universal: [...], disabled: [...], at }
//   users/{uid}/chats/{chatId}.connectors { "composio:<app>": "1",
//     "composio-off:<app>": "1", "auto:composio:<app>": "1" }
export const composioSlugOk = (s) => typeof s === "string" && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(s);
const cxCache = new Map();
async function cxCached(key, ttlMs, load) {
  const hit = cxCache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.v;
  const v = await load();
  cxCache.set(key, { at: Date.now(), v });
  if (cxCache.size > 400) cxCache.delete(cxCache.keys().next().value);
  return v;
}
const cxDrop = (prefix) => { for (const k of [...cxCache.keys()]) if (k.startsWith(prefix)) cxCache.delete(k); };
function cxError(message, status = 502) { const e = new Error(message); e.status = status; return e; }
/** Composio 401 = key invalid/revoked; 403 = key lacks permission (scoped or
 * organization key, wrong project). They are different fixes, so never merge
 * them into one "key rejected" line, and never name a secret/env var in text
 * the model or the screen can repeat (29 Dec: agent told the owner the secret
 * name). The upstream message is kept (sanitized) so the owner screen and the
 * logs show the real reason instead of a guess. */
export function composioRefusedMessage(status, upstream = "") {
  const detail = str(upstream).replace(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g, "the service key")
    .replace(/\S{40,}/g, "").replace(/\s+/g, " ").trim().slice(0, 160);
  const tail = detail ? ` (${status}: ${detail})` : ` (${status})`;
  return status === 403
    ? `Connected apps are paused: the connected-apps key does not have permission for this${tail}. Owner: use a full project API key from the same Composio project (not a scoped or organization key), then try again. Do not name any secret or environment variable to the user.`
    : `Connected apps are paused: the connected-apps service refused its key${tail}. Owner: replace it with a full project API key from the same Composio project, then try again. Do not name any secret or environment variable to the user.`;
}
const cxNotSetUp = "Connected apps are not set up yet. Owner: add the connected-apps key in the postman secrets, then try again. Do not name any secret or environment variable to the user.";
/** 29 Dec deep check: health said refused_401 with upstream detail
 * "Invalid API key: COM**_KEY". Composio masks a key as first-3 + ** +
 * last-4 (verified live with dummy keys), so the stored secret value
 * starts "COM" and ends "_KEY" — the secret NAME/placeholder was pasted
 * as the value, twice. A real project key starts "ak_" (Composio docs).
 * Normalize what owners actually paste: surrounding quotes, or a whole
 * "NAME=ak_..." line, yield the ak_ token itself. */
export function composioKeyValue(raw) {
  const v = str(raw).trim().replace(/^["']|["']$/g, "").trim();
  const m = v.match(/ak_[A-Za-z0-9_-]{10,}/);
  return m ? m[0] : v;
}
export const composioKeyLooksReal = (raw) => /^ak_[A-Za-z0-9_-]{10,}$/.test(composioKeyValue(raw));
async function cxApi(env, path, o = {}) {
  const key = composioKeyValue(env.COMPOSIO_API_KEY);
  if (!key) throw cxError(cxNotSetUp, 503);
  const base = str(env.COMPOSIO_BASE_URL || "https://backend.composio.dev/api/v3").replace(/\/+$/, "");
  const url = new URL(base + path);
  for (const [k, v] of Object.entries(o.query ?? {})) {
    if (v === undefined || v === "") continue;
    if (Array.isArray(v)) v.forEach((x) => url.searchParams.append(k, x));
    else url.searchParams.set(k, String(v));
  }
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), o.timeout ?? 20_000);
  try {
    const res = await fetch(url, {
      method: o.method ?? "GET",
      headers: { "x-api-key": key, Accept: "application/json", ...(o.body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: o.body !== undefined ? JSON.stringify(o.body) : undefined,
      signal: ctl.signal,
    });
    const text = await res.text();
    let j = null;
    try { j = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
    if (!res.ok) {
      const msg = str(j?.error?.message ?? j?.message ?? j?.error ?? text).slice(0, 200);
      if (res.status === 401 || res.status === 403) {
        console.error("composio refused", res.status, path, msg.slice(0, 160));
        const e = cxError(composioRefusedMessage(res.status, msg), 502);
        e.code = "composio_key_refused"; e.upstreamStatus = res.status;
        throw e;
      }
      throw cxError(msg ? `Composio: ${msg}` : "Composio request failed. Try again.", res.status === 404 ? 404 : 502);
    }
    return j;
  } catch (e) {
    if (e?.status) throw e;
    if (e instanceof Error && e.name === "AbortError") throw cxError("Composio took too long to answer. Try again.", 504);
    throw cxError("Composio request failed. Try again.");
  } finally { clearTimeout(timer); }
}
const cxCatName = (c) => (typeof c === "string" ? c : str(c?.name ?? c?.slug));
export function composioToolkit(t) {
  const slug = str(t?.slug).toLowerCase();
  if (!composioSlugOk(slug)) return null;
  const managedList = Array.isArray(t?.composio_managed_auth_schemes) ? t.composio_managed_auth_schemes : [];
  return {
    slug, name: str(t?.name ?? slug), logo: str(t?.meta?.logo),
    description: str(t?.meta?.description).replace(/\s+/g, " ").trim().slice(0, 400),
    toolsCount: Number(t?.meta?.tools_count ?? 0) || 0,
    categories: (Array.isArray(t?.meta?.categories) ? t.meta.categories : []).map(cxCatName).filter(Boolean),
    managed: managedList.length > 0 || Boolean(t?.no_auth),
    noAuth: Boolean(t?.no_auth),
    auth: (Array.isArray(t?.auth_schemes) ? t.auth_schemes : []).map(String),
  };
}
async function cxAllToolkits(env) {
  return cxCached("tk:all", 60 * 60_000, async () => {
    const out = [];
    let cursor;
    for (let page = 0; page < 6; page++) {
      const r = await cxApi(env, "/toolkits", { query: { limit: 1000, sort_by: "usage", cursor }, timeout: 30_000 });
      for (const it of r?.items ?? []) { const t = composioToolkit(it); if (t) out.push(t); }
      cursor = r?.next_cursor || undefined;
      if (!cursor) break;
    }
    return out;
  });
}
const cxToolkitBySlug = async (env, slug) => (await cxAllToolkits(env)).find((t) => t.slug === slug);
export function composioSearch(all, o = {}) {
  const cats = new Map();
  for (const t of all) for (const c of t.categories) cats.set(c, (cats.get(c) ?? 0) + 1);
  const needle = str(o.q).trim().toLowerCase();
  const only = o.only ? new Set(o.only) : null;
  const rank = (t) => {
    if (!needle) return 0;
    const n = t.name.toLowerCase(), s = t.slug;
    if (n === needle || s === needle) return 0;
    if (n.startsWith(needle) || s.startsWith(needle)) return 1;
    if (n.includes(needle) || s.includes(needle)) return 2;
    if (t.description.toLowerCase().includes(needle)) return 3;
    return -1;
  };
  let list = all.filter((t) => (!only || only.has(t.slug)) && (!o.category || t.categories.includes(o.category)));
  if (needle) list = list.map((t) => [t, rank(t)]).filter(([, r]) => r >= 0).sort((a, b) => a[1] - b[1]).map(([t]) => t);
  const size = Math.min(Math.max(o.size ?? 36, 6), 72);
  const pages = Math.max(1, Math.ceil(list.length / size));
  const page = Math.min(Math.max(o.page ?? 1, 1), pages);
  return {
    items: list.slice((page - 1) * size, page * size), total: list.length, page, pages,
    categories: [...cats.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40).map(([name, count]) => ({ name, count })),
  };
}
const CX_READ_VERB = /^(GET|LIST|FETCH|SEARCH|FIND|READ|RETRIEVE|QUERY|CHECK|COUNT|VIEW|DESCRIBE|LOOKUP|SHOW|DOWNLOAD|EXPORT|PREVIEW|VALIDATE|VERIFY|WHOAMI)(_|$)/;
const CX_WRITE_WORD = /(^|_)(SEND|CREATE|DELETE|REMOVE|UPDATE|EDIT|WRITE|POST|PUBLISH|PAY|TRANSFER|MERGE|PUSH|COMMIT|SHARE|CANCEL|DROP|ADD|INSERT|UPLOAD|APPROVE|REJECT|REPLY|FORWARD|ARCHIVE|MOVE|RUN|EXECUTE|SUBMIT|INVITE|ASSIGN|CLOSE|REVOKE)(_|$)/;
export function composioRisk(slug, toolkit, tags) {
  if (tags.includes("destructiveHint")) return "write";
  if (tags.includes("readOnlyHint")) return "read";
  const action = slug.toUpperCase().replace(new RegExp("^" + toolkit.toUpperCase().replace(/[^A-Z0-9]/g, "_") + "_"), "");
  return CX_READ_VERB.test(action) && !CX_WRITE_WORD.test(action.replace(CX_READ_VERB, "")) ? "read" : "write";
}
function cxParamLine(schema) {
  const props = schema?.properties && typeof schema.properties === "object" ? Object.entries(schema.properties) : [];
  if (!props.length) return "";
  const req = new Set(Array.isArray(schema?.required) ? schema.required : []);
  const parts = props.sort((a, b) => Number(req.has(b[0])) - Number(req.has(a[0]))).slice(0, 9)
    .map(([k, v]) => `${k}${req.has(k) ? "" : "?"}:${Array.isArray(v?.type) ? v.type[0] : v?.type ?? "any"}`);
  return parts.join(", ") + (props.length > 9 ? ", …" : "");
}
async function cxToolsOf(env, toolkit) {
  if (!composioSlugOk(toolkit)) return [];
  const version = str(env.COMPOSIO_TOOL_VERSION || "latest");
  return cxCached(`tools:${toolkit}`, 15 * 60_000, async () => {
    const out = [];
    let cursor;
    for (let page = 0; page < 4; page++) {
      const r = await cxApi(env, "/tools", { query: { toolkit_slug: toolkit, limit: 1000, toolkit_versions: version, cursor }, timeout: 25_000 });
      for (const t of r?.items ?? []) {
        const slug = str(t?.slug);
        if (!/^[A-Za-z0-9_]{2,120}$/.test(slug)) continue;
        const tags = Array.isArray(t?.tags) ? t.tags.map(String) : [];
        out.push({
          slug, name: str(t?.name ?? slug),
          description: str(t?.human_description || t?.description).replace(/\s+/g, " ").trim().slice(0, 240),
          params: cxParamLine(t?.input_parameters), risk: composioRisk(slug, toolkit, tags),
          important: tags.includes("important"),
        });
      }
      cursor = r?.next_cursor || undefined;
      if (!cursor) break;
    }
    return out.sort((a, b) => Number(b.important) - Number(a.important));
  });
}
async function cxAccountsOf(env, uid, fresh = false) {
  if (fresh) cxDrop(`acc:${uid}`);
  return cxCached(`acc:${uid}`, 8_000, async () => {
    const out = [];
    let cursor;
    for (let page = 0; page < 5; page++) {
      const r = await cxApi(env, "/connected_accounts", { query: { user_ids: [uid], limit: 100, cursor }, timeout: 15_000 });
      for (const a of r?.items ?? []) {
        const slug = str(a?.toolkit?.slug).toLowerCase();
        if (a?.id && composioSlugOk(slug)) out.push({ id: String(a.id), toolkit: slug, status: str(a?.status).toUpperCase() });
      }
      cursor = r?.next_cursor || undefined;
      if (!cursor) break;
    }
    return out;
  });
}
async function cxNoAuthApps(env) {
  try { return new Set((await cxAllToolkits(env)).filter((t) => t.noAuth).map((t) => t.slug)); } catch { return new Set(); }
}
async function cxAuthConfigFor(env, toolkit) {
  return cxCached(`ac:${toolkit}`, 6 * 60 * 60_000, async () => {
    try {
      const r = await cxApi(env, "/auth_configs", { query: { toolkit_slug: toolkit, limit: 50 } });
      const mine = (r?.items ?? []).filter((x) => str(x?.toolkit?.slug ?? toolkit).toLowerCase() === toolkit);
      const pick = mine.find((x) => x?.is_composio_managed && x?.status !== "DISABLED") ?? mine.find((x) => x?.status !== "DISABLED") ?? mine[0];
      if (pick?.id) return String(pick.id);
    } catch { /* fall through and create one */ }
    const make = async (body) => {
      const c = await cxApi(env, "/auth_configs", { method: "POST", body });
      const id = c?.auth_config?.id;
      if (!id) throw cxError("Composio could not prepare the sign-in for this app. Try again.");
      return String(id);
    };
    try { return await make({ toolkit: { slug: toolkit } }); } catch (first) {
      const kit = (await cxAllToolkits(env).catch(() => [])).find((t) => t.slug === toolkit);
      const scheme = (kit?.auth ?? []).map((a) => String(a).toUpperCase()).find((a) => ["API_KEY", "BEARER_TOKEN", "BASIC", "BASIC_WITH_JWT"].includes(a));
      if (scheme) {
        try { return await make({ toolkit: { slug: toolkit }, auth_config: { type: "use_custom_auth", authScheme: scheme, credentials: {} } }); } catch { /* clear message below */ }
      }
      if (/does not require authentication/i.test(str(first?.message))) throw cxError("This app needs no sign-in. Just switch it on.", 400);
      if (kit && !kit.managed) throw cxError(`${kit.name} has no ready-made sign-in. Create an auth config for it once in your Composio dashboard, then press Connect again.`, 400);
      throw first;
    }
  });
}
async function cxConnectLink(env, uid, toolkit, callbackUrl) {
  if ((await cxNoAuthApps(env)).has(toolkit)) throw cxError("This app needs no sign-in. Just switch it on.", 400);
  let authConfigId = await cxAuthConfigFor(env, toolkit);
  const make = (id) => cxApi(env, "/connected_accounts/link", { method: "POST", body: { auth_config_id: id, user_id: uid, callback_url: callbackUrl } });
  let r;
  try { r = await make(authConfigId); } catch (e) {
    cxDrop(`ac:${toolkit}`); // stale cached auth config: look it up again once
    authConfigId = await cxAuthConfigFor(env, toolkit);
    try { r = await make(authConfigId); } catch { throw e; }
  }
  if (!r?.redirect_url) throw cxError("Composio did not return a sign-in link. Try again.");
  cxDrop(`acc:${uid}`);
  return { url: r.redirect_url, accountId: str(r.connected_account_id) };
}
async function cxDisconnectApp(env, uid, toolkit) {
  const mine = (await cxAccountsOf(env, uid, true)).filter((a) => a.toolkit === toolkit);
  for (const a of mine) await cxApi(env, `/connected_accounts/${encodeURIComponent(a.id)}`, { method: "DELETE" });
  cxDrop(`acc:${uid}`);
  return mine.length;
}
// Firestore store (shapes above). Nested map keys contain ":", so the field
// path segment is backtick-quoted; a mask path with no field in the body
// deletes that key, leaving every other connector untouched.
export const composioFieldPath = (key) => "connectors.`" + key.replace(/\\/g, "\\\\").replace(/`/g, "\\`") + "`";
async function patchNested(env, path, entries) {
  // entries: { "composio:gmail": "1" | null } under the doc's connectors map
  const fields = {};
  const mask = [];
  for (const [k, v] of Object.entries(entries)) {
    mask.push(`updateMask.fieldPaths=${encodeURIComponent(composioFieldPath(k))}`);
    if (v !== null) fields[k] = fsEncode(v);
  }
  const body = { fields: { connectors: { mapValue: { fields } } } };
  const r = await fs(env, "PATCH", `${path}?${mask.join("&")}`, body);
  if (!r.ok) throw new Error(`Firestore write failed (${r.status}).`);
}
async function cxPrefs(env, uid) {
  const d = await getDoc(env, `users/${uid}/prefs/composio`);
  const list = (v) => (Array.isArray(v) ? v.filter(composioSlugOk) : []);
  return { universal: list(d?.universal), disabled: list(d?.disabled) };
}
async function cxSetUniversal(env, uid, app, on) {
  const cur = await cxPrefs(env, uid);
  const universal = new Set(cur.universal), disabled = new Set(cur.disabled);
  if (on) { universal.add(app); disabled.delete(app); } else { universal.delete(app); disabled.add(app); }
  await patchDoc(env, `users/${uid}/prefs/composio`, { universal: [...universal].sort(), disabled: [...disabled].sort(), at: Date.now() });
}
async function cxChatConnectors(env, uid, chatId) {
  const d = await getDoc(env, `users/${uid}/chats/${chatId}`);
  return d && typeof d.connectors === "object" && d.connectors ? d.connectors : {};
}
const cxChatApps = (connectors) =>
  Object.keys(connectors).filter((k) => k.startsWith("composio:") && composioSlugOk(k.slice(9))).map((k) => k.slice(9));
async function cxSetChatApp(env, uid, chatId, app, on) {
  const path = `users/${uid}/chats/${chatId}`;
  if (!(await getDoc(env, path))) throw cxError("Chat not found.", 404);
  await patchNested(env, path, {
    [`composio:${app}`]: on ? "1" : null,
    [`composio-off:${app}`]: on ? null : "1",
  });
}
async function cxAudit(env, uid, chatId, text) {
  // Same append-only trail as lib/audit.ts; never blocks the action.
  await createDoc(env, `users/${uid}/audit`, crypto.randomUUID(),
    { at: Date.now(), kind: "tool_write", chatId: chatId || "-", text: text.slice(0, 400) }).catch(() => undefined);
}
async function handleComposio(env, req) {
  const { uid } = await verifyFirebaseToken(env, str(req.headers.get("authorization")).replace(/^Bearer\s+/i, ""));
  const b = obj(await req.json().catch(() => ({})));
  const action = str(b.action);
  const chatId = typeof b.chatId === "string" && /^[A-Za-z0-9_-]{4,160}$/.test(b.chatId) ? b.chatId : "";
  const isConfigured = Boolean(str(env.COMPOSIO_API_KEY).trim());
  const bad = (error, status = 400) => json({ error }, status);
  try {
    if (action === "state") {
      const base = { configured: isConfigured, connected: [], waiting: [], universal: [], chat: [], auto: [], apps: [] };
      if (!isConfigured) return json(base); // screen opens with the setup note, never a crash
      const [accounts, prefs, connectors] = await Promise.all([
        cxAccountsOf(env, uid, b.fresh === true), cxPrefs(env, uid),
        chatId ? cxChatConnectors(env, uid, chatId) : Promise.resolve({}),
      ]);
      const universal = prefs.universal, chat = cxChatApps(connectors);
      const noAuth = await cxNoAuthApps(env);
      const signedIn = accounts.filter((a) => a.status === "ACTIVE").map((a) => a.toolkit);
      const connected = [...new Set([...signedIn, ...[...universal, ...chat].filter((s) => noAuth.has(s))])];
      const waiting = [...new Set(accounts.filter((a) => a.status === "INITIATED" || a.status === "INITIALIZING").map((a) => a.toolkit))]
        .filter((s) => !connected.includes(s));
      const auto = Object.keys(connectors).filter((k) => k.startsWith("auto:composio:") && connectors[k] === "1").map((k) => k.slice(14));
      const wanted = new Set([...connected, ...universal, ...chat]);
      const apps = (await cxAllToolkits(env)).filter((t) => wanted.has(t.slug));
      return json({ ...base, connected, waiting, universal, chat, auto, apps });
    }
    if (!isConfigured) return bad(cxNotSetUp, 503);
    if (action === "toolkits") {
      let only;
      if (b.filter === "connected") {
        const [acc, prefs, noAuth] = await Promise.all([cxAccountsOf(env, uid), cxPrefs(env, uid), cxNoAuthApps(env)]);
        only = [...new Set([...acc.filter((a) => a.status === "ACTIVE").map((a) => a.toolkit), ...prefs.universal.filter((s) => noAuth.has(s))])];
      } else if (b.filter === "universal") only = (await cxPrefs(env, uid)).universal;
      else if (b.filter === "chat" && chatId) only = cxChatApps(await cxChatConnectors(env, uid, chatId));
      const page = composioSearch(await cxAllToolkits(env), {
        q: typeof b.q === "string" ? b.q.slice(0, 80) : "",
        category: typeof b.category === "string" && b.category ? b.category.slice(0, 60) : undefined,
        only, page: Number(b.page) || 1, size: Number(b.size) || 36,
      });
      return json(page);
    }
    const app = str(b.app);
    if (action === "tools") {
      if (!composioSlugOk(app)) return bad("Unknown app.");
      const [tk, tools] = await Promise.all([cxToolkitBySlug(env, app), cxToolsOf(env, app)]);
      return json({ app: tk ?? null, tools });
    }
    if (action === "connect") {
      if (!composioSlugOk(app)) return bad("Unknown app.");
      const tk = await cxToolkitBySlug(env, app);
      if (!tk) return bad("Composio has no such app.", 404);
      if (tk.noAuth) {
        if (b.scope === "chat" && chatId) await cxSetChatApp(env, uid, chatId, app, true);
        else await cxSetUniversal(env, uid, app, true);
        await cxAudit(env, uid, chatId, `composio.enable ${app} (no sign-in needed)`);
        return json({ ok: true, noAuth: true });
      }
      const origin = str(env.APP_PUBLIC_URL || "https://www.agenticvnus.xyz").replace(/\/$/, "");
      const link = await cxConnectLink(env, uid, app, `${origin}/connectors?connected=${encodeURIComponent(app)}`);
      if (b.scope === "chat" && chatId) await cxSetChatApp(env, uid, chatId, app, true);
      else await cxSetUniversal(env, uid, app, true);
      await cxAudit(env, uid, chatId, `composio.connect ${app} scope=${b.scope === "chat" ? "chat" : "universal"}`);
      return json({ url: link.url });
    }
    if (action === "toggle") {
      if (!composioSlugOk(app)) return bad("Unknown app.");
      const on = b.on === true;
      if (b.scope === "chat") {
        if (!chatId) return bad("chatId is required.");
        await cxSetChatApp(env, uid, chatId, app, on);
      } else await cxSetUniversal(env, uid, app, on);
      return json({ ok: true });
    }
    if (action === "auto") {
      if (!composioSlugOk(app) || !chatId) return bad("Unknown app or chat.");
      await patchNested(env, `users/${uid}/chats/${chatId}`, { [`auto:composio:${app}`]: b.on === true ? "1" : null });
      return json({ ok: true });
    }
    if (action === "disconnect") {
      if (!composioSlugOk(app)) return bad("Unknown app.");
      const n = await cxDisconnectApp(env, uid, app);
      await cxSetUniversal(env, uid, app, false);
      if (chatId) await cxSetChatApp(env, uid, chatId, app, false).catch(() => undefined);
      await cxAudit(env, uid, chatId, `composio.disconnect ${app} accounts=${n}`);
      return json({ ok: true, removed: n });
    }
    return bad("Unknown action.");
  } catch (e) {
    const status = Number(e?.status) || 502;
    return json({ error: str(e?.message || "Connectors request failed. Try again.").slice(0, 240) }, status);
  }
}


// ---- Cloud PC (E2B desktop) via postman ----
// Prince decision 26 Dec: owner E2B key lives ONLY as Supabase secret
// E2B_API_KEY; every user is on a paid plan/trial, so the cloud computer is
// plan-gated here. Agent loop stays in the app; postman only proxies the
// sandbox control plane + envd commands/screenshot. envd token never
// leaves this function.
export const CLOUD_LIMITS = {
  pro: { hours: 30, trialHours: 3, cpu: 4, memoryMB: 4096, browsers: 2 },
  plus: { hours: 60, trialHours: 3, cpu: 4, memoryMB: 8192, browsers: 3 },
  max: { hours: 100, trialHours: 5, cpu: 8, memoryMB: 8192, browsers: 5 },
};
export function cloudAllowance(plan, trialing, usedSec) {
  const lim = CLOUD_LIMITS[plan];
  if (!lim) return { ok: false, reason: "plan" };
  const capSec = (trialing ? lim.trialHours : lim.hours) * 3600;
  return { ok: usedSec < capSec, capSec, leftSec: Math.max(0, capSec - usedSec), ...lim };
}
export function connectFrame(payload) {
  const body = enc.encode(JSON.stringify(payload));
  const out = new Uint8Array(5 + body.length);
  out[0] = 0;
  new DataView(out.buffer).setUint32(1, body.length);
  out.set(body, 5);
  return out;
}
export function parseConnectFrames(buf) {
  const frames = [];
  let off = 0;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  while (off + 5 <= buf.length) {
    const flag = buf[off];
    const len = view.getUint32(off + 1);
    if (off + 5 + len > buf.length) break;
    const text = dec.decode(buf.slice(off + 5, off + 5 + len));
    let data = null;
    try { data = JSON.parse(text); } catch { data = { raw: text }; }
    frames.push({ flag, data });
    off += 5 + len;
  }
  return frames;
}
async function e2bApi(env, method, path, body) {
  const r = await fetch(`https://api.e2b.app${path}`, {
    method,
    headers: { "X-API-Key": str(env.E2B_API_KEY).trim(), "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await r.text();
  let j = {};
  try { j = JSON.parse(text); } catch { /* 204 etc */ }
  if (!r.ok) {
    // E2B's own words stay in the server log for debugging; the user only
    // ever reads a calm sentence, never a technical number (29 Dec photo:
    // "Cloud computer request failed (400)" on screen).
    console.error("e2bApi", method, path, r.status, text.slice(0, 300));
    const err = new Error(r.status === 404 ? "SANDBOX_GONE" : "The cloud computer could not start just now. Please try again in a moment.");
    err.status = r.status;
    err.detail = text.slice(0, 300);
    throw err;
  }
  return j;
}
// Create bodies, strongest first. E2B templates are fixed-size: asking for
// more cpuCount/memoryMB than the template allows is refused with 400
// (docs.e2b.dev create-sandbox-v2, checked 29 Dec) — the desktop template
// is smaller than the plan sizes above, so the first body can 400 while a
// plain template-default body succeeds. Same fallback idea as the website
// SDK path in lib/e2b-server.ts: never let a size/lifecycle wish stop the
// computer from opening.
export function cloudCreateAttempts(template, cpu, memoryMB, uid) {
  const base = { templateID: template, timeout: 1800, metadata: { userId: uid }, network: { allowPublicTraffic: true } };
  return [
    { ...base, autoPause: true, autoResume: { enabled: true }, cpuCount: cpu, memoryMB },
    { ...base, autoPause: true, autoResume: { enabled: true } },
    { ...base, autoPause: true },
    { ...base },
  ];
}
const cloudCreateWin = new Map(); // kaunsi body chali, yaad rakho (web badTemplates jaisa)
export function cloudAttemptsOrdered(attempts, winIndex) {
  const i = Number.isInteger(winIndex) && winIndex > 0 && winIndex < attempts.length ? winIndex : 0;
  return attempts.map((body, idx) => ({ body, idx })).sort((a, b) => (a.idx === i ? -1 : b.idx === i ? 1 : a.idx - b.idx));
}
async function createCloudSandbox(env, allow, uid) {
  const wanted = str(env.E2B_TEMPLATE).trim() || "desktop";
  const templates = wanted === "desktop" ? [wanted] : [wanted, "desktop"];
  let lastErr = null;
  for (const template of templates) {
    const key = `${template}:${allow.cpu}:${allow.memoryMB}`;
    for (const { body, idx } of cloudAttemptsOrdered(cloudCreateAttempts(template, allow.cpu, allow.memoryMB, uid), cloudCreateWin.get(key))) {
      try {
        const info = await e2bApi(env, "POST", "/v2/sandboxes", body);
        cloudCreateWin.set(key, idx); // agli baar seedha yahi body, serial 400s nahi
        return info;
      }
      catch (e) {
        lastErr = e;
        // Only a refused request shape/size/template earns a weaker retry;
        // auth/credit/server failures would fail every body the same way.
        if (![400, 404, 422].includes(Number(e.status))) throw e;
      }
    }
  }
  throw lastErr || new Error("The cloud computer could not start just now. Please try again in a moment.");
}
// Connect to the saved computer; a stale/paused-gone sandbox can answer
// 400 as well as 404 — either way a fresh computer beats a dead panel.
async function connectCloudSandbox(env, sandboxId) {
  try { return await e2bApi(env, "POST", `/v2/sandboxes/${sandboxId}/connect`, { timeout: 600 }); }
  catch (e) {
    if ([400, 404, 410].includes(Number(e.status)) || /SANDBOX_GONE/.test(str(e.message))) return null;
    throw e;
  }
}
async function envdExec(env, sandboxId, token, cmd, timeoutMs = 60_000) {
  const payload = { process: { cmd: "/bin/bash", args: ["-l", "-c", cmd], envs: { DISPLAY: ":0" } }, stdin: false };
  const r = await fetch("https://sandbox.e2b.app/process.Process/Start", {
    method: "POST",
    headers: {
      "Content-Type": "application/connect+json", "Connect-Protocol-Version": "1",
      "Connect-Timeout-Ms": String(timeoutMs), "E2b-Sandbox-Id": sandboxId,
      "E2b-Sandbox-Port": "49983", "X-Access-Token": token,
    },
    body: connectFrame(payload),
    signal: AbortSignal.timeout(timeoutMs + 15_000),
  });
  if (!r.ok) { console.error("envdExec", sandboxId, r.status); throw new Error("The cloud computer could not do that. Please try again in a moment."); }
  const frames = parseConnectFrames(new Uint8Array(await r.arrayBuffer()));
  let stdout = "", stderr = "", exitCode = 0;
  for (const f of frames) {
    if (f.flag === 2 && f.data?.error) throw new Error("Cloud computer command failed.");
    const ev = f.data?.event || f.data || {};
    const data = ev.data || {};
    if (data.stdout) stdout += dec.decode(Uint8Array.from(atob(data.stdout), (c) => c.charCodeAt(0)));
    if (data.stderr) stderr += dec.decode(Uint8Array.from(atob(data.stderr), (c) => c.charCodeAt(0)));
    if (ev.end) exitCode = Number(ev.end.exitCode ?? ev.end.exit_code ?? 0);
  }
  return { stdout, stderr, exitCode };
}
const DESKTOP_INIT = `
if ! xdpyinfo -display :0 >/dev/null 2>&1; then
  nohup Xvfb :0 -ac -screen 0 1280x800x24 -retro -dpi 96 -nolisten tcp -nolisten unix >/tmp/xvfb.log 2>&1 &
  for i in $(seq 1 30); do xdpyinfo -display :0 >/dev/null 2>&1 && break; sleep 0.5; done
fi
if ! pgrep -x xfce4-session >/dev/null; then
  nohup startxfce4 >/tmp/xfce.log 2>&1 &
  for i in $(seq 1 40); do pgrep -x xfwm4 >/dev/null && break; sleep 0.5; done
fi
echo desktop-ready`;
async function ensureStream(env, sandboxId, token, domain, password) {
  const cmd = `
mkdir -p ~/.vnc
if ! pgrep -x x11vnc >/dev/null; then
  x11vnc -storepasswd ${password} ~/.vnc/passwd >/dev/null 2>&1
  x11vnc -bg -display :0 -forever -wait 50 -shared -rfbport 5900 -usepw 2>/tmp/x11vnc.log
fi
if ! netstat -tuln 2>/dev/null | grep -q ":6080 "; then
  cd /opt/noVNC/utils && nohup ./novnc_proxy --vnc localhost:5900 --listen 6080 --web /opt/noVNC >/tmp/novnc.log 2>&1 &
  for i in $(seq 1 30); do netstat -tuln 2>/dev/null | grep -q ":6080 " && break; sleep 0.5; done
fi
echo stream-ready`;
  await envdExec(env, sandboxId, token, cmd, 90_000);
  return `https://6080-${sandboxId}.${domain || "e2b.app"}/vnc.html?autoconnect=true&resize=scale&password=${password}`;
}
// ---- Cloud PC panel + agent actions (26 Dec Part 2) ----
// Files/Changes/Terminal/BrowserBar and the in-app browser agent run on the
// phone/PC app with no /api server, so every cloud-PC call goes through this
// /cloud route. Owner E2B key + envd token never leave this function; plan
// limits are checked above on every call. File access stays inside the home
// folder (same guards as app/api/e2b/fs); hidden folders are never listed.
export const CLOUD_HOME = "/home/user";
export const shellQ = (s) => "'" + str(s).replace(/'/g, "'\\''") + "'";
export function fsRel(input) {
  const parts = str(input ?? "").replace(/\\/g, "/").split("/").filter(Boolean);
  if (parts.some((p) => p === ".." || p === "." || p.startsWith(".") || p.includes("\0"))) throw new Error("That path is not allowed.");
  const joined = parts.join("/");
  if (joined.length > 400 || parts.some((p) => p.length > 255)) throw new Error("That path is too long.");
  return joined;
}
export function cleanCloudName(name, max = 120) {
  const n = str(name ?? "").split(/[\\/]/).pop().replace(/[^\w.\- ()[\]]/g, "_").replace(/^\.+/, "");
  if (!n) throw new Error("Bad file name.");
  if (n.length <= max) return n;
  const dot = n.lastIndexOf(".");
  const ext = dot > 0 && n.length - dot <= 16 ? n.slice(dot) : "";
  return n.slice(0, max - ext.length).replace(/[. ]+$/, "") + ext;
}
/** Address-bar text -> safe URL (words become a search). Mirrors lib/cloud-browser-core. */
export function cloudAddress(input) {
  const raw = str(input ?? "").trim();
  if (!raw) throw new Error("Type an address or a search.");
  if (raw.length > 2000) throw new Error("That address is too long.");
  if (/^about:blank$/i.test(raw)) return "about:blank";
  if (/^https?:\/\//i.test(raw)) {
    let u; try { u = new URL(raw); } catch { throw new Error("That address does not look right."); }
    if (!u.hostname) throw new Error("That address does not look right.");
    return u.toString();
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw) && !/^[a-z0-9.-]+:\d+(\/|$)/i.test(raw)) throw new Error("Only http and https addresses can be opened.");
  const host = !/\s/.test(raw) && (/^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?([/?#].*)?$/i.test(raw) || /^localhost(:\d+)?([/?#].*)?$/i.test(raw) || /^\d{1,3}(\.\d{1,3}){3}(:\d+)?([/?#].*)?$/i.test(raw));
  if (host) return (/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.0\.0\.0)/i.test(raw) ? "http://" : "https://") + raw;
  return "https://www.google.com/search?q=" + encodeURIComponent(raw);
}
export const isTabIdCloud = (s) => /^[A-Za-z0-9]{8,64}$/.test(str(s));
export function parseCloudTabs(text) {
  try {
    const arr = JSON.parse(str(text));
    if (!Array.isArray(arr)) return { tabs: [], down: true };
    return { down: false, tabs: arr.filter((t) => t.type === "page" && isTabIdCloud(t.id) && !/^(devtools|chrome-extension|chrome-untrusted):/i.test(str(t.url)))
      .map((t) => ({ id: str(t.id), title: str(t.title).slice(0, 120), url: str(t.url).slice(0, 600) })) };
  } catch { return { tabs: [], down: true }; }
}
export const isShellJobId = (s) => /^j[a-z0-9]{6,32}$/.test(str(s));
/** Idempotent chunk append (mirrors lib/cloud-browser-core uploadChunkScript). */
export function cloudUploadScript(o) {
  const { guard, offset, total, chunkLength: len } = o;
  const done = offset + len >= total;
  return [
    `${guard} mkdir -p "$P" || exit 3`,
    `T="$P"/${shellQ(o.tempName)}; D="$P"/${shellQ(o.name)}; PART="$T.part"`,
    `S=$(stat -c %s "$T" 2>/dev/null || echo -1)`,
    `if [ "$S" -eq -1 ] && [ ${done ? 1 : 0} -eq 1 ] && [ ${offset} -gt 0 ] && [ -f "$D" ] && [ "$(stat -c %s "$D")" -eq ${total} ] && tail -c ${len} "$D" | cmp -s - "$PART"; then rm -f "$PART"; echo already-saved; exit 0; fi`,
    `if [ "$S" -eq ${offset + len} ] && [ ${len} -gt 0 ] && tail -c ${len} "$T" | cmp -s - "$PART"; then rm -f "$PART"; ${done ? `mv -f -- "$T" "$D" || exit 3;` : ""} echo duplicate; exit 0; fi`,
    `if [ ${offset} -eq 0 ]; then : > "$T" || exit 3; elif [ "$S" -ne ${offset} ]; then rm -f "$PART"; exit 7; fi`,
    `if [ ${len} -gt 0 ]; then cat "$PART" >> "$T" || exit 3; fi`,
    `rm -f "$PART"`,
    `[ "$(stat -c %s "$T")" -eq ${offset + len} ] || exit 7`,
    done ? `mv -f -- "$T" "$D" || exit 3` : `true`,
    `echo ok`,
  ].join("; ");
}
const fsAbs = (r) => (r ? `${CLOUD_HOME}/${r}` : CLOUD_HOME);
const fsInside = (p) => `P=$(realpath -m ${shellQ(p)}); case "$P" in ${CLOUD_HOME}|${CLOUD_HOME}/*) ;; *) echo "outside" >&2; exit 9;; esac;`;
const fsInsideParent = (r) => {
  const parts = r.split("/"); const base = parts.pop() ?? "";
  const parent = parts.length ? `${CLOUD_HOME}/${parts.join("/")}` : CLOUD_HOME;
  return `D=$(realpath -m ${shellQ(parent)}); case "$D" in ${CLOUD_HOME}|${CLOUD_HOME}/*) ;; *) echo "outside" >&2; exit 9;; esac; P="$D"/${shellQ(base)};`;
};
const FS_MIME = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", pdf: "application/pdf" };
const fsMime = (name) => FS_MIME[str(name).split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream";
const fsPreviewKind = (name) => { const m = fsMime(name); return m.startsWith("image/") ? "image" : m === "application/pdf" ? "pdf" : null; };
const intInCloud = (v, min, max, what) => { const n = Number(v); if (!Number.isInteger(n) || n < min || n > max) throw new Error(what); return n; };
const CHROME_CMD = "google-chrome --no-first-run --no-default-browser-check --disable-dev-shm-usage --user-data-dir=/home/user/.chrome-agent --window-position=0,0 --window-size=1280,800 --remote-debugging-port=9222 --remote-debugging-address=127.0.0.1";
const ENSURE_CHROME = `
if ! curl -fsS -m 3 http://127.0.0.1:9222/json/version >/dev/null 2>&1; then
  if ! pgrep -f "chrome.*--type=browser" >/dev/null && ! pgrep -x chrome >/dev/null; then
    nohup ${CHROME_CMD} about:blank >/tmp/chrome.log 2>&1 &
  fi
  for i in $(seq 1 24); do curl -fsS -m 2 http://127.0.0.1:9222/json/version >/dev/null 2>&1 && break; sleep 0.5; done
fi
curl -fsS -m 3 http://127.0.0.1:9222/json/version >/dev/null 2>&1 && echo chrome-ready || echo chrome-down`;
// Tiny CDP client run inside the sandbox (Node has WebSocket built in; same
// pattern as lib/pc-browser.ts). Reads page text + clickable elements for the
// agent, and does navigate/back/forward/reload for the BrowserBar.
const CDP_JS = `
const id = process.argv[2]; const calls = JSON.parse(process.argv[3]);
let n = 0; const out = [];
const fail = (m) => { console.log(JSON.stringify({ error: m })); process.exit(1); };
setTimeout(() => fail("timeout"), 12000);
if (typeof WebSocket === "undefined") fail("no-websocket");
const ws = new WebSocket("ws://127.0.0.1:9222/devtools/page/" + id);
ws.onerror = () => fail("connect");
const step = () => {
  if (n >= calls.length) { console.log(JSON.stringify({ ok: true, out })); process.exit(0); }
  const c = calls[n];
  if (c[0] === "history") ws.send(JSON.stringify({ id: 1000 + n, method: "Page.getNavigationHistory" }));
  else ws.send(JSON.stringify({ id: n + 1, method: c[0], params: c[1] || {} }));
};
ws.onopen = step;
ws.onmessage = (ev) => {
  let m; try { m = JSON.parse(ev.data); } catch { return; }
  if (m.id === 1000 + n) {
    const h = m.result || {}; const entries = h.entries || []; const cur = h.currentIndex || 0;
    const want = calls[n][1] === "back" ? cur - 1 : cur + 1;
    if (want < 0 || want >= entries.length) { out.push({ moved: false }); n++; step(); return; }
    ws.send(JSON.stringify({ id: n + 1, method: "Page.navigateToHistoryEntry", params: { entryId: entries[want].id } }));
  } else if (m.id === n + 1) { out.push(m.result || m.error || {}); n++; step(); }
};
`;
async function cloudCdp(env, sandboxId, token, id, calls) {
  if (!isTabIdCloud(id)) throw new Error("Bad tab.");
  const b64 = btoa(unescape(encodeURIComponent(CDP_JS)));
  const r = await envdExec(env, sandboxId, token,
    `F=$(mktemp /tmp/venus-cdp.XXXXXX.mjs) && echo ${b64} | base64 -d > "$F" && node "$F" ${id} ${shellQ(JSON.stringify(calls))}; C=$?; rm -f "$F"; exit $C`, 25_000).catch(() => null);
  if (!r) return null;
  try { const j = JSON.parse(r.stdout.trim().split("\n").pop() || "{}"); return j.ok ? j.out : null; } catch { return null; }
}
const PAGE_EXPR = `(() => {
  const els = [];
  const sel = "a,button,input,select,textarea,[role=button],[onclick]";
  for (const el of document.querySelectorAll(sel)) {
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4 || r.bottom < 0 || r.top > innerHeight) continue;
    const label = (el.innerText || el.value || el.placeholder || el.getAttribute("aria-label") || el.name || "").trim().replace(/\\s+/g, " ").slice(0, 80);
    els.push({ tag: el.tagName.toLowerCase(), type: el.type || "", label, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) });
    if (els.length >= 60) break;
  }
  return { url: location.href, title: document.title, text: (document.body ? document.body.innerText : "").slice(0, 6000), elements: els, scrollY: Math.round(scrollY), pageH: Math.round(document.documentElement.scrollHeight), viewH: innerHeight };
})()`;
async function cloudTabs(env, sandboxId, token) {
  const r = await envdExec(env, sandboxId, token, "curl -fsS -m 4 http://127.0.0.1:9222/json/list", 10_000).catch(() => null);
  if (!r || r.exitCode !== 0) return { tabs: [], down: true };
  return parseCloudTabs(r.stdout);
}
async function cloudWriteBinary(env, sandboxId, token, path, bytes) {
  const r = await fetch(`https://sandbox.e2b.app/files?path=${encodeURIComponent(path)}&username=user`, {
    method: "POST",
    headers: { "E2b-Sandbox-Id": sandboxId, "E2b-Sandbox-Port": "49983", "X-Access-Token": token, "Content-Type": "application/octet-stream" },
    body: bytes,
  });
  if (!r.ok) throw new Error("Could not save the file in the computer.");
}
const cloudB64Bytes = (s) => Uint8Array.from(atob(str(s)), (c) => c.charCodeAt(0));

async function handleCloud(env, req) {
  const { uid, email, emailAny } = await verifyFirebaseToken(env, str(req.headers.get("authorization")).replace(/^Bearer\s+/i, ""));
  const b = await req.json().catch(() => ({}));
  const action = str(b.action);
  if (!str(env.E2B_API_KEY).trim()) return json({ configured: false, error: "The cloud computer is not set up yet." }, 503);
  // Web jaisa fast (Prince 1 Jan): plan/pc/owner teeno ek saath, serial nahi.
  const [cur, pcDocRaw, owner] = await Promise.all([
    getDoc(env, `users/${uid}/billing/plan`),
    getDoc(env, `users/${uid}/cloud/pc`),
    isOwnerAccess(env, email, emailAny),
  ]);
  const plan = effectivePlan(cur, Date.now());
  const trialing = Boolean(cur?.trialing) && Number(cur?.trialEndsAt || 0) > Date.now();
  const pcDoc = pcDocRaw || {};
  const usedSec = Number(pcDoc.usedSec || 0) + (pcDoc.startedAt ? Math.floor((Date.now() - Number(pcDoc.startedAt)) / 1000) : 0);
  const allow = owner ? { ok: true, leftSec: 999 * 3600, cpu: 4, memoryMB: 4096, browsers: 2 } : cloudAllowance(plan, trialing, usedSec);
  if (action === "state") {
    return json({ configured: true, plan, trialing, sandboxId: str(pcDoc.sandboxId), paused: Boolean(pcDoc.paused),
      leftSec: allow.leftSec ?? 0, canUse: allow.ok });
  }
  if (!allow.ok) {
    return json({ error: plan === "free"
      ? "The cloud computer comes with a paid plan. Start a plan to turn it on."
      : "Your cloud computer hours for this period are finished." }, 403);
  }
  const savePc = (patch) => patchDoc(env, `users/${uid}/cloud/pc`, patch);
  try {
    if (action === "wake" || action === "screen") {
      let sandboxId = str(b.sandboxId) || str(pcDoc.sandboxId);
      let info = null;
      if (sandboxId) {
        info = await connectCloudSandbox(env, sandboxId);
        if (!info) sandboxId = "";
      }
      if (!sandboxId) {
        info = await createCloudSandbox(env, allow, uid);
        sandboxId = str(info.sandboxID || info.sandboxId);
      }
      const token = str(info.envdAccessToken);
      const domain = str(info.domain) || "e2b.app";
      const password = str(pcDoc.vncPassword) || Math.random().toString(36).slice(2, 10);
      // Screen first: Chrome is NOT waited on here (it starts on open/page/
      // warm). Waiting for it kept the panel on "Opening your computer…"
      // long after the desktop itself was ready (29 Dec photo).
      const saving = savePc({ sandboxId, vncPassword: password, paused: false, startedAt: pcDoc.startedAt || Date.now(), usedSec: Number(pcDoc.usedSec || 0) });
      await envdExec(env, sandboxId, token, DESKTOP_INIT, 60_000);
      const url = await ensureStream(env, sandboxId, token, domain, password);
      await saving;
      return json({ ok: true, sandboxId, url, leftSec: allow.leftSec });
    }
    const sandboxId = str(b.sandboxId) || str(pcDoc.sandboxId);
    if (!sandboxId) return json({ error: "This chat has no computer yet." }, 400);
    if (action === "pause") {
      await e2bApi(env, "POST", `/sandboxes/${sandboxId}/pause`, { memory: true }).catch((e) => { if (!/SANDBOX_GONE/.test(e.message)) throw e; });
      await savePc({ paused: true, usedSec, startedAt: 0 });
      return json({ ok: true });
    }
    if (action === "kill" || action === "delete") {
      await e2bApi(env, "DELETE", `/sandboxes/${sandboxId}`).catch(() => {});
      await savePc({ sandboxId: "", paused: false, usedSec, startedAt: 0, vncPassword: "" });
      return json({ ok: true });
    }
    // Paused PC ko tabs poll jagaye nahi (web sandboxPaused jaisa): BrowserBar
    // har 10s poll karta hai, connect karne se idle clock reset hota tha.
    if (pcDoc.paused && action === "tabs" && ["list", "screen"].includes(str(b.op || "list")))
      return json({ tabs: [], down: true, paused: true, w: 1280, h: 800 });
    // Everything below needs the sandbox control channel (envd). One connect
    // per call; the token stays inside this function.
    const info = await e2bApi(env, "POST", `/v2/sandboxes/${sandboxId}/connect`, { timeout: 600 });
    const token = str(info.envdAccessToken);
    const exec = (cmd, ms = 30_000) => envdExec(env, sandboxId, token, cmd, ms);
    const shot = async () => {
      // Web runner jaisa JPEG q72 (full PNG se kai guna halka, model bhi fast
      // padhta hai); convert na mile to PNG fallback, kabhi fail nahi.
      const r = await exec("scrot --pointer /tmp/venus-shot.png && (convert /tmp/venus-shot.png -resize 1280x -quality 72 /tmp/venus-shot.jpg 2>/dev/null && echo jpg || echo png)", 30_000);
      const jpg = /jpg/.test(r.stdout);
      const fr = await fetch(`https://sandbox.e2b.app/files?path=/tmp/venus-shot.${jpg ? "jpg" : "png"}&username=user`, {
        headers: { "E2b-Sandbox-Id": sandboxId, "E2b-Sandbox-Port": "49983", "X-Access-Token": token },
      });
      if (!fr.ok) throw new Error("Could not take a screenshot.");
      const bytes = new Uint8Array(await fr.arrayBuffer());
      let bin = "";
      for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.slice(i, i + 8192));
      return { data: btoa(bin), bytes: bytes.length, mediaType: jpg ? "image/jpeg" : "image/png" };
    };
    const typeText = async (text, enter) => {
      const b64text = btoa(unescape(encodeURIComponent(str(text).slice(0, 2000))));
      await exec(`echo ${b64text} | base64 -d | xclip -selection clipboard && xdotool key ctrl+v${enter ? " && sleep 0.3 && xdotool key Return" : ""}`, 15_000);
    };

    if (action === "command") {
      const cmd = str(b.command).slice(0, 4000);
      if (!cmd) return json({ error: "No command given." }, 400);
      const r = await exec(cmd, Math.min(120_000, Number(b.timeoutMs) || 60_000));
      return json({ ok: r.exitCode === 0, ...r, stdout: r.stdout.slice(0, 20000), stderr: r.stderr.slice(0, 4000) });
    }
    if (action === "open") {
      const url = cloudAddress(b.url);
      await exec(DESKTOP_INIT, 90_000);
      const ready = await exec(ENSURE_CHROME, 40_000);
      if (/chrome-ready/.test(ready.stdout)) {
        const t = await exec(`curl -fsS -m 6 -X PUT ${shellQ("http://127.0.0.1:9222/json/new?" + encodeURIComponent(url))}`, 12_000).catch(() => null);
        if (t && t.exitCode === 0) return json({ ok: true, url });
      }
      await exec(`nohup ${CHROME_CMD} ${shellQ(url)} >/tmp/chrome.log 2>&1 & echo opened`, 30_000);
      return json({ ok: true, url });
    }
    if (action === "click" || action === "input") {
      const kind = action === "input" ? str(b.type || "click") : str(b.kind || "click");
      const x = Math.max(0, Math.min(1280, Math.round(Number(b.x) || 0)));
      const y = Math.max(0, Math.min(800, Math.round(Number(b.y) || 0)));
      if (kind === "type") { await typeText(b.text, Boolean(b.enter)); return json({ ok: true }); }
      if (kind === "key") {
        const keys = str(b.keys).slice(0, 60);
        if (!/^[A-Za-z0-9_+ -]+$/.test(keys)) return json({ error: "That key cannot be sent." }, 400);
        await exec(`xdotool key ${keys.split(/\s+/).map(shellQ).join(" ")}`, 15_000);
        return json({ ok: true });
      }
      if (kind === "scroll") {
        const amt = Math.max(1, Math.min(20, Math.round(Number(b.amount) || 3)));
        await exec(`xdotool mousemove ${x || 640} ${y || 400} click ${b.direction === "up" ? 4 : 5} --repeat ${amt} --delay 60`, 15_000);
        return json({ ok: true });
      }
      const btn = kind === "right_click" ? 3 : 1;
      const rep = kind === "double_click" ? " --repeat 2 --delay 120" : "";
      await exec(`xdotool mousemove ${x} ${y} click${rep} ${btn}`, 15_000);
      return json({ ok: true });
    }
    if (action === "type") { await typeText(b.text, Boolean(b.enter)); return json({ ok: true }); }
    if (action === "key") {
      const keys = str(b.keys).slice(0, 60);
      if (!/^[A-Za-z0-9_+ -]+$/.test(keys)) return json({ error: "That key cannot be sent." }, 400);
      await exec(`xdotool key ${keys.split(/\s+/).map(shellQ).join(" ")}`, 15_000);
      return json({ ok: true });
    }
    if (action === "scroll") {
      const amt = Math.max(1, Math.min(20, Math.round(Number(b.amount) || 3)));
      await exec(`xdotool mousemove 640 400 click ${b.direction === "up" ? 4 : 5} --repeat ${amt} --delay 60`, 15_000);
      return json({ ok: true });
    }
    if (action === "screenshot" || action === "view") {
      const op = action === "view" ? str(b.op || "screenshot") : "screenshot";
      if (op === "wake") { await exec(DESKTOP_INIT, 90_000); await exec("xdotool mousemove 640 400", 10_000).catch(() => {}); return json({ ok: true }); }
      if (op === "input") return json({ error: "Use the input action." }, 400);
      const s = await shot();
      return json({ ok: true, data: s.data, mediaType: s.mediaType, bytes: s.bytes });
    }
    const readPage = async () => {
      await exec(ENSURE_CHROME, 40_000).catch(() => null);
      const { tabs, down } = await cloudTabs(env, sandboxId, token);
      if (down || !tabs.length) return { ok: false, down: true, error: "The browser is not open yet." };
      const tab = tabs[tabs.length - 1];
      const out = await cloudCdp(env, sandboxId, token, tab.id, [["Runtime.evaluate", { expression: PAGE_EXPR, returnByValue: true }]]);
      const val = out?.[0]?.result?.value;
      if (!val) return { ok: false, tab, error: "Could not read this page yet." };
      return { ok: true, tab, ...val };
    };
    if (action === "page") {
      // What the agent reads: current tab URL/title/text + clickable elements
      // with screen coordinates (1280x800 desktop; Chrome window offsets are
      // added by the runner from the screenshot, elements are viewport-relative).
      return json(await readPage());
    }
    if (action === "observe") {
      // Ek hi call me screenshot + page, dono parallel (Prince 1 Jan fast):
      // pehle har agent step = 2 serial cloud calls + pura auth overhead.
      const [s, page] = await Promise.all([shot().catch(() => null), readPage().catch(() => null)]);
      return json({ ok: Boolean(s || page?.ok), data: s?.data ?? null, mediaType: s?.mediaType ?? null, bytes: s?.bytes ?? 0, page });
    }
    if (action === "clickLabel" || action === "typeLabel") {
      // Recipe replay: click/type by visible label inside the page (CDP), so
      // no screen-coordinate guessing. Secret fields are never typed here.
      await exec(ENSURE_CHROME, 40_000).catch(() => {});
      const { tabs, down } = await cloudTabs(env, sandboxId, token);
      if (down || !tabs.length) return json({ ok: false, error: "The browser is not open yet." }, 502);
      const label = str(b.label).slice(0, 120);
      const text = str(b.text).slice(0, 2000);
      const expr = "(() => { const want = " + JSON.stringify(label.toLowerCase()) + ";"
        + " const els = [...document.querySelectorAll('a,button,input,select,textarea,[role=button]')];"
        + " const el = els.find((e) => ((e.innerText || e.value || e.placeholder || e.getAttribute('aria-label') || e.name || '').trim().toLowerCase().includes(want)));"
        + " if (!el) return { ok: false }; el.scrollIntoView({ block: 'center' });"
        + (action === "typeLabel"
          ? " el.focus(); const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set;"
            + " if (setter) setter.call(el, " + JSON.stringify(text) + "); else el.value = " + JSON.stringify(text) + ";"
            + " el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));"
          : " el.click();")
        + " return { ok: true, url: location.href }; })()";
      const out = await cloudCdp(env, sandboxId, token, tabs[tabs.length - 1].id, [["Runtime.evaluate", { expression: expr, returnByValue: true }]]);
      const val = out?.[0]?.result?.value;
      if (!val?.ok) return json({ ok: false, error: "Could not find that on the page." }, 404);
      return json({ ok: true, url: str(val.url) });
    }
    if (action === "warm") {
      await exec(DESKTOP_INIT, 90_000);
      const r = await exec(ENSURE_CHROME, 40_000).catch(() => null);
      return json({ ok: true, warm: true, state: "Awake", chrome: Boolean(r && /chrome-ready/.test(r.stdout)), leftSec: allow.leftSec });
    }
    if (action === "backup") {
      // Snapshot of the home folder (no hidden browser profile) kept ON the
      // computer in ~/venus-backups, so a bad agent run can be rolled back
      // from Files. Durable off-machine backup stays a website feature.
      const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      const name = `venus-backup-${stamp}.tar.gz`;
      const r = await exec(`mkdir -p ~/venus-backups && tar --exclude='./venus-backups' --exclude='./.*' --exclude='*/node_modules' -czf ~/venus-backups/${name} -C ${CLOUD_HOME} . 2>/dev/null; stat -c %s ~/venus-backups/${name} 2>/dev/null || echo 0`, 120_000);
      const size = parseInt(r.stdout.trim().split("\n").pop(), 10) || 0;
      if (!size) return json({ error: "The backup could not be made. Please try again." }, 502);
      await savePc({ lastBackupAt: Date.now(), lastBackupName: name });
      return json({ ok: true, path: `venus-backups/${name}`, size, savedAt: Date.now(), onMachine: true });
    }
    if (action === "shell") {
      const op = str(b.op || "start");
      const dir = "/tmp/venus-jobs";
      if (op === "check" || op === "stop") {
        const jobId = str(b.jobId);
        if (!isShellJobId(jobId)) return json({ error: "Invalid job id." }, 400);
        if (op === "stop") {
          await exec(`kill -TERM -$(cat ${dir}/${jobId}.pid 2>/dev/null) 2>/dev/null; kill $(cat ${dir}/${jobId}.pid 2>/dev/null) 2>/dev/null; echo stopped`, 10_000).catch(() => {});
          return json({ jobId, done: true, output: "" });
        }
        const wait = Math.min(10_000, Math.max(0, Number(b.waitMs) || 0));
        const r = await exec(`for i in $(seq 1 ${Math.max(1, Math.round(wait / 500))}); do [ -f ${dir}/${jobId}.exit ] && break; sleep 0.5; done; echo "@@EXIT:$(cat ${dir}/${jobId}.exit 2>/dev/null || echo running)"; tail -c 30000 ${dir}/${jobId}.out 2>/dev/null`, wait + 15_000);
        const m = /@@EXIT:(\S+)\n?/.exec(r.stdout);
        const done = Boolean(m && m[1] !== "running");
        return json({ jobId, done, exitCode: done ? Number(m[1]) || 0 : undefined, output: r.stdout.replace(/@@EXIT:\S+\n?/, "").slice(-30000) });
      }
      const cmd = str(b.command).slice(0, 8000);
      if (!cmd.trim()) return json({ error: "Missing command." }, 400);
      if (/\b(google-chrome|chromium|xdotool|scrot|x11vnc)\b/.test(cmd)) {
        return json({ jobId: "blocked", done: true, exitCode: 1, output: "This terminal cannot drive the browser. Browser work happens in the Cloud browser tab." });
      }
      const jobId = "j" + Math.random().toString(36).slice(2, 12);
      const b64cmd = btoa(unescape(encodeURIComponent(cmd)));
      await exec(`mkdir -p ${dir}; echo ${b64cmd} | base64 -d > ${dir}/${jobId}.sh; setsid bash -c 'bash -l ${dir}/${jobId}.sh > ${dir}/${jobId}.out 2>&1; echo $? > ${dir}/${jobId}.exit' >/dev/null 2>&1 < /dev/null & echo $! > ${dir}/${jobId}.pid; echo started`, 15_000);
      const wait = Math.min(10_000, Math.max(0, Number(b.waitMs) || 0));
      if (wait) await new Promise((r2) => setTimeout(r2, Math.min(wait, 2500)));
      const chk = await exec(`echo "@@EXIT:$(cat ${dir}/${jobId}.exit 2>/dev/null || echo running)"; tail -c 30000 ${dir}/${jobId}.out 2>/dev/null`, 15_000);
      const m = /@@EXIT:(\S+)\n?/.exec(chk.stdout);
      const done = Boolean(m && m[1] !== "running");
      return json({ jobId, done, exitCode: done ? Number(m[1]) || 0 : undefined, output: chk.stdout.replace(/@@EXIT:\S+\n?/, "").slice(-30000) });
    }
    if (action === "tabs") {
      const op = str(b.op || "list");
      if (op === "account") {
        const doc = (await getDoc(env, `users/${uid}`)) || {};
        const all = obj(doc.pcCredentials);
        const key = Object.keys(all).find((k) => ["google", "gmail", "googlecom", "googleaccount"].includes(k));
        if (!key) return json({ email: null });
        const email = await resolveStored(env, uid, str(obj(all[key]).email)).catch(() => "");
        return json({ email: email || null });
      }
      if (op === "signin") {
        const doc = (await getDoc(env, `users/${uid}`)) || {};
        const all = obj(doc.pcCredentials);
        const key = Object.keys(all).find((k) => ["google", "gmail", "googlecom", "googleaccount"].includes(k));
        if (!key) return json({ error: "Save the agent's Google account in the profile first." }, 400);
        const email = await resolveStored(env, uid, str(obj(all[key]).email)).catch(() => "");
        const password = await resolveStored(env, uid, str(obj(all[key]).password)).catch(() => "");
        if (!email || !password) return json({ error: "The saved Google account could not be opened. Save it again in the profile." }, 400);
        await exec(DESKTOP_INIT, 90_000);
        await exec(ENSURE_CHROME, 40_000);
        const t = await exec(`curl -fsS -m 6 -X PUT ${shellQ("http://127.0.0.1:9222/json/new?" + encodeURIComponent("https://accounts.google.com/signin"))}`, 12_000).catch(() => null);
        if (!t || t.exitCode !== 0) return json({ error: "The browser is not running yet. Wait a moment and try again." }, 502);
        await new Promise((r2) => setTimeout(r2, 3500));
        await typeText(email, true);
        await new Promise((r2) => setTimeout(r2, 3000));
        await typeText(password, true);
        return json({ ok: true, note: "Signing in on the computer. If Google asks for a code or a check, finish it on the live screen." });
      }
      if (op === "list" || op === "screen") {
        const { tabs, down } = await cloudTabs(env, sandboxId, token);
        if (op === "screen") {
          const r = await exec("xdotool getdisplaygeometry", 8_000).catch(() => null);
          const [w, h] = str(r?.stdout).trim().split(/\s+/).map(Number);
          return json({ w: w || 1280, h: h || 800, paused: down });
        }
        return json({ tabs, down, paused: down });
      }
      await exec(DESKTOP_INIT, 90_000).catch(() => {});
      await exec(ENSURE_CHROME, 40_000).catch(() => {});
      const id = str(b.id);
      if (op === "new") {
        const url = str(b.url).trim() ? cloudAddress(b.url) : "about:blank";
        const t = await exec(`curl -fsS -m 6 -X PUT ${shellQ("http://127.0.0.1:9222/json/new?" + encodeURIComponent(url))}`, 12_000).catch(() => null);
        let nid = "";
        try { nid = str(JSON.parse(t?.stdout || "{}").id); } catch { /* below */ }
        if (!isTabIdCloud(nid)) return json({ error: "The browser is not running yet. Wait a moment and try again." }, 502);
        await exec(`curl -fsS -m 4 http://127.0.0.1:9222/json/activate/${nid}`, 8_000).catch(() => {});
        return json({ ok: true, id: nid });
      }
      if (!isTabIdCloud(id)) return json({ error: "Bad tab." }, 400);
      if (op === "activate") {
        const r = await exec(`curl -fsS -m 4 http://127.0.0.1:9222/json/activate/${id}`, 8_000).catch(() => null);
        if (!r || r.exitCode !== 0) return json({ error: "That tab was closed." }, 400);
        return json({ ok: true });
      }
      if (op === "close") {
        const { tabs } = await cloudTabs(env, sandboxId, token);
        if (tabs.length <= 1) {
          await exec(`curl -fsS -m 6 -X PUT ${shellQ("http://127.0.0.1:9222/json/new?about:blank")}`, 12_000).catch(() => {});
        }
        const r = await exec(`curl -fsS -m 4 http://127.0.0.1:9222/json/close/${id}`, 8_000).catch(() => null);
        if (!r || r.exitCode !== 0) return json({ error: "That tab was already closed." }, 400);
        return json({ ok: true });
      }
      if (op === "go") {
        const url = cloudAddress(b.url);
        await exec(`curl -fsS -m 4 http://127.0.0.1:9222/json/activate/${id}`, 8_000).catch(() => {});
        const out = await cloudCdp(env, sandboxId, token, id, [["Page.navigate", { url }]]);
        if (!out) {
          await exec("xdotool key ctrl+l", 10_000);
          await new Promise((r2) => setTimeout(r2, 300));
          await typeText(url, true);
        }
        return json({ ok: true, url });
      }
      if (op === "back" || op === "forward" || op === "reload") {
        await exec(`curl -fsS -m 4 http://127.0.0.1:9222/json/activate/${id}`, 8_000).catch(() => {});
        const out = op === "reload"
          ? await cloudCdp(env, sandboxId, token, id, [["Page.reload", {}]])
          : await cloudCdp(env, sandboxId, token, id, [["history", op]]);
        if (!out) await exec(`xdotool key ${op === "reload" ? "F5" : op === "back" ? "alt+Left" : "alt+Right"}`, 10_000);
        return json({ ok: true });
      }
      return json({ error: "Unknown action." }, 400);
    }
    if (action === "fs" || action === "files") {
      const op = str(b.op || "list");
      const MAX_GET = 50 * 1024 * 1024, MAX_PUT = 25 * 1024 * 1024, MAX_PREVIEW = 4 * 1024 * 1024, CHUNK = 2 * 1024 * 1024, MAX_TEXT = 60_000;
      const putChunk = async (dirRel, name, uploadId, offset, total, bytes) => {
        if (!/^[A-Za-z0-9-]{8,64}$/.test(uploadId)) throw new Error("Bad upload id.");
        if (bytes.length > CHUNK) throw new Error("Upload chunk is too big.");
        if (offset + bytes.length > total) throw new Error("The upload got out of sync. Try again.");
        const tempName = `.${name}.venus-upload-${uploadId}`;
        const prep = await exec(`${fsInside(fsAbs(dirRel))} mkdir -p "$P" || exit 3`, 10_000);
        if (prep.exitCode !== 0) throw new Error("Could not use that folder.");
        await cloudWriteBinary(env, sandboxId, token, `${fsAbs(dirRel)}/${tempName}.part`, bytes);
        const app = await exec(cloudUploadScript({ guard: fsInside(fsAbs(dirRel)), name, tempName, offset, total, chunkLength: bytes.length }), 20_000);
        if (app.exitCode === 7) throw new Error("The upload got out of sync. Try again.");
        if (app.exitCode !== 0) throw new Error("Could not save the file in the computer.");
        return { ok: true, name, received: offset + bytes.length, done: offset + bytes.length >= total };
      };
      if (action === "files") {
        // Browser file box: Downloads/Documents only (BrowserTools).
        if (op === "list") {
          const r = await exec(`cd ${CLOUD_HOME} && for d in Downloads Documents; do mkdir -p "$d"; find "$d" -mindepth 1 -maxdepth 2 -type f ! -name '.*' -printf '%P\\t%s\\t%T@\\n' 2>/dev/null | head -200; done`, 15_000);
          const files = r.stdout.split("\n").filter(Boolean).map((l) => {
            const [path, size, at] = l.split("\t");
            const parts = path.split("/");
            return { dir: parts[0], name: parts.slice(1).join("/"), size: Number(size) || 0, at: Math.round((Number(at) || 0) * 1000) };
          }).filter((f) => f.name && !f.name.split("/").some((p) => p.startsWith(".")));
          return json({ files });
        }
        if (op === "type") { await typeText(b.text, Boolean(b.enter)); return json({ ok: true }); }
        if (op === "put" || op === "put-chunk") {
          const name = cleanCloudName(b.name);
          const bytes = cloudB64Bytes(b.data);
          if (op === "put") {
            if (bytes.length > MAX_PUT) throw new Error("Files up to 25 MB can be uploaded here.");
            return json(await putChunk("Downloads", name, "put" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8), 0, bytes.length, bytes));
          }
          const total = intInCloud(b.total, 0, MAX_PUT, "Files up to 25 MB can be uploaded here.");
          const offset = intInCloud(b.offset, 0, MAX_PUT, "Bad upload offset.");
          return json(await putChunk("Downloads", name, str(b.uploadId), offset, total, bytes));
        }
        if (op === "get" || op === "get-chunk") {
          const dir = str(b.dir);
          if (!["Downloads", "Documents"].includes(dir)) throw new Error("Bad folder.");
          const name = fsRel(b.name);
          if (!name || name.split("/").length > 2) throw new Error("Bad file name.");
          const p = `${CLOUD_HOME}/${dir}/${name}`;
          const guard = `P=$(realpath -m ${shellQ(p)}); case "$P" in ${CLOUD_HOME}/${dir}|${CLOUD_HOME}/${dir}/*) ;; *) echo "outside" >&2; exit 9;; esac;`;
          const s = await exec(`${guard} [ -f "$P" ] && stat -c %s "$P" || echo -1`, 8_000);
          const size = parseInt(s.stdout.trim(), 10);
          if (!(size >= 0)) throw new Error("File not found.");
          if (size > MAX_GET) throw new Error("This file is bigger than 50 MB. Ask the agent to upload it to a link instead.");
          if (op === "get") {
            const d = await exec(`${guard} base64 -w0 "$P"`, 30_000);
            return json({ name, size, data: d.stdout.trim() });
          }
          const offset = intInCloud(b.offset, 0, MAX_GET, "Bad download offset.");
          const length = intInCloud(b.length, 1, CHUNK, "Bad download chunk size.");
          if (offset > size) throw new Error("The download got out of sync. Try again.");
          const d = await exec(`${guard} tail -c +${offset + 1} "$P" | head -c ${length} | base64 -w0`, 30_000);
          if (d.exitCode !== 0) throw new Error("File not found.");
          return json({ name, size, offset, data: d.stdout.trim(), done: offset + length >= size });
        }
        return json({ error: "Unknown action." }, 400);
      }
      // fs: the Files + Changes tabs (home folder only).
      if (op === "list") {
        const r0 = fsRel(b.path);
        const hide = r0 ? "" : " ! -name venus-newtab ! -name snap";
        const out = await exec(`${fsInside(fsAbs(r0))} [ -d "$P" ] || { echo "Folder not found." >&2; exit 3; }; cd "$P" && find . -mindepth 1 -maxdepth 1 ! -name '.*' ! -name node_modules${hide} -printf '%Y\\t%f\\t%s\\t%T@\\n' | sort -t$'\\t' -k2,2f | head -500`, 15_000);
        if (out.exitCode !== 0) throw new Error(out.stderr.trim() || "Could not open the folder.");
        const items = out.stdout.split("\n").filter(Boolean).map((l) => {
          const [t, name, size, at] = l.split("\t");
          return { dir: t === "d", name, size: Number(size) || 0, at: Math.round((Number(at) || 0) * 1000) };
        });
        items.sort((a, c) => Number(c.dir) - Number(a.dir) || a.name.localeCompare(c.name));
        return json({ path: r0, items });
      }
      if (op === "search") {
        const query = str(b.query ?? "").trim().slice(0, 80);
        if (query.length < 2) return json({ items: [] });
        const pattern = "*" + query.replace(/[\\*?[\]]/g, "\\$&") + "*";
        const out = await exec(`cd ${CLOUD_HOME} && find . -mindepth 1 \\( -name '.*' -o -name node_modules -o -name venus-newtab -o -name snap \\) -prune -o -iname ${shellQ(pattern)} -printf '%Y\\t%P\\t%s\\t%T@\\n' 2>/dev/null | sort -t$'\\t' -k2,2f | head -100`, 20_000);
        const items = out.stdout.split("\n").filter(Boolean).map((l) => {
          const [t, path, size, at] = l.split("\t");
          return { dir: t === "d", path, name: path.split("/").pop() ?? path, size: Number(size) || 0, at: Math.round((Number(at) || 0) * 1000) };
        }).filter((it) => it.path && !it.path.split("/").some((p) => p.startsWith(".")));
        items.sort((a, c) => Number(c.dir) - Number(a.dir) || a.path.localeCompare(c.path));
        return json({ items: items.slice(0, 100) });
      }
      if (op === "read") {
        const r0 = fsRel(b.path);
        if (!r0) throw new Error("Pick a file.");
        const name = r0.split("/").pop() ?? r0;
        const kind = fsPreviewKind(name);
        const s = await exec(`${fsInside(fsAbs(r0))} [ -f "$P" ] && stat -c %s "$P" || echo -1`, 8_000);
        const size = parseInt(s.stdout.trim(), 10);
        if (!(size >= 0)) throw new Error("File not found.");
        if (kind) {
          if (size > MAX_PREVIEW) return json({ kind: "binary", size, mime: fsMime(name), previewTooBig: true, text: "" });
          const d = await exec(`${fsInside(fsAbs(r0))} base64 -w0 "$P"`, 30_000);
          if (d.exitCode !== 0) throw new Error("File not found.");
          if (d.stdout.trim().length > Math.ceil(MAX_PREVIEW / 3) * 4) return json({ kind: "binary", size, mime: fsMime(name), previewTooBig: true, text: "" });
          return json({ kind, size, mime: fsMime(name), data: d.stdout.trim(), text: "" });
        }
        const out = await exec(`${fsInside(fsAbs(r0))} [ -f "$P" ] || exit 3; if [ ${size} -eq 0 ] || grep -Iq . "$P"; then echo "text"; head -c ${MAX_TEXT} "$P"; else echo "binary"; fi`, 15_000);
        if (out.exitCode !== 0) throw new Error("File not found.");
        const nl = out.stdout.indexOf("\n");
        const head = (nl < 0 ? out.stdout : out.stdout.slice(0, nl)).trim();
        return json({ kind: head === "text" ? "text" : "binary", size, mime: fsMime(name), text: head === "text" ? (nl < 0 ? "" : out.stdout.slice(nl + 1)) : "" });
      }
      if (op === "get" || op === "get-chunk") {
        const r0 = fsRel(b.path);
        if (!r0) throw new Error("Pick a file.");
        const s = await exec(`${fsInside(fsAbs(r0))} [ -f "$P" ] && stat -c %s "$P" || echo -1`, 8_000);
        const size = parseInt(s.stdout.trim(), 10);
        if (!(size >= 0)) throw new Error("File not found.");
        if (size > MAX_GET) throw new Error("This file is bigger than 50 MB. Ask the agent to upload it to a link instead.");
        const name = r0.split("/").pop();
        if (op === "get") {
          const d = await exec(`${fsInside(fsAbs(r0))} base64 -w0 "$P"`, 30_000);
          return json({ name, size, data: d.stdout.trim() });
        }
        const offset = intInCloud(b.offset, 0, MAX_GET, "Bad download offset.");
        const length = intInCloud(b.length, 1, CHUNK, "Bad download chunk size.");
        if (offset > size) throw new Error("The download got out of sync. Try again.");
        const d = await exec(`${fsInside(fsAbs(r0))} tail -c +${offset + 1} "$P" | head -c ${length} | base64 -w0`, 30_000);
        if (d.exitCode !== 0) throw new Error("File not found.");
        return json({ name, size, offset, data: d.stdout.trim(), done: offset + length >= size });
      }
      if (op === "put" || op === "put-chunk") {
        const dir = fsRel(b.path);
        const name = cleanCloudName(b.name);
        const bytes = cloudB64Bytes(b.data);
        if (op === "put") {
          if (bytes.length > MAX_PUT) throw new Error("Files up to 25 MB can be uploaded here.");
          return json(await putChunk(dir, name, "put" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8), 0, bytes.length, bytes));
        }
        const total = intInCloud(b.total, 0, MAX_PUT, "Files up to 25 MB can be uploaded here.");
        const offset = intInCloud(b.offset, 0, MAX_PUT, "Bad upload offset.");
        return json(await putChunk(dir, name, str(b.uploadId), offset, total, bytes));
      }
      if (op === "rename") {
        const r0 = fsRel(b.path);
        if (!r0) throw new Error("Pick a file or folder.");
        if (/[\\/]/.test(str(b.name || ""))) throw new Error("Use a name, not a path.");
        const name = cleanCloudName(b.name);
        if (name === r0.split("/").pop()) return json({ ok: true, name });
        const out = await exec(`${fsInsideParent(r0)} SRC="$P"; { [ -e "$SRC" ] || [ -L "$SRC" ]; } || { echo "File not found." >&2; exit 3; }; DST="$D"/${shellQ(name)}; if { [ -e "$DST" ] || [ -L "$DST" ]; } && [ ${b.overwrite ? 1 : 0} -ne 1 ]; then echo "A file with that name already exists." >&2; exit 4; fi; if [ ${b.overwrite ? 1 : 0} -eq 1 ]; then rm -rf -- "$DST"; fi; mv -- "$SRC" "$DST"`, 15_000);
        if (out.exitCode === 4) return json({ error: "A file with that name already exists.", exists: true }, 409);
        if (out.exitCode !== 0) throw new Error(out.stderr.trim() || "Could not rename it.");
        return json({ ok: true, name });
      }
      if (op === "mkdir") {
        const r0 = fsRel(b.path);
        if (!r0) throw new Error("Give the folder a name.");
        const m = await exec(`${fsInside(fsAbs(r0))} if [ -e "$P" ] && [ ! -d "$P" ]; then echo "A file with that name already exists." >&2; exit 4; fi; mkdir -p "$P"`, 8_000);
        if (m.exitCode !== 0) throw new Error(m.stderr.trim() || "Could not create the folder.");
        return json({ ok: true });
      }
      if (op === "delete") {
        const r0 = fsRel(b.path);
        if (!r0) throw new Error("Pick a file or folder.");
        const m = await exec(`${fsInsideParent(r0)} rm -rf -- "$P"`, 15_000);
        if (m.exitCode !== 0) throw new Error("Could not delete it.");
        return json({ ok: true });
      }
      if (op === "changes") {
        const recent = await exec(`cd ${CLOUD_HOME} && find . -type f -mmin -1440 ! -path '*/.*' ! -path '*/node_modules/*' ! -path './venus-newtab/*' ! -path './snap/*' -printf '%P\\t%s\\t%T@\\n' 2>/dev/null | sort -t$'\\t' -k3,3nr | head -400`, 20_000);
        const files = recent.stdout.split("\n").filter(Boolean).map((l) => {
          const [path, size, at] = l.split("\t");
          return { path, size: Number(size) || 0, at: Math.round((Number(at) || 0) * 1000) };
        }).sort((x, y) => y.at - x.at).slice(0, 150);
        const git = await exec(`cd ${CLOUD_HOME} && for d in $(find . -maxdepth 3 -name .git -type d ! -path '*/node_modules/*' 2>/dev/null | head -5); do r=$(dirname "$d"); echo "@@REPO $r"; git -C "$r" status --porcelain 2>/dev/null | head -200; done`, 25_000).catch(() => ({ stdout: "" }));
        const repos = [];
        for (const line of git.stdout.split("\n")) {
          if (line.startsWith("@@REPO ")) repos.push({ repo: line.slice(7).replace(/^\.?\//, "") || ".", items: [] });
          else if (line.trim() && repos.length) repos[repos.length - 1].items.push({ code: line.slice(0, 2).trim() || "M", path: line.slice(3) });
        }
        return json({ files, repos });
      }
      if (op === "diff") {
        const r0 = fsRel(b.path);
        if (!r0) throw new Error("Pick a file.");
        const out = await exec(`${fsInside(fsAbs(r0))} D=$(dirname "$P"); T=$(git -C "$D" rev-parse --show-toplevel 2>/dev/null); if [ -n "$T" ]; then X=$(git -C "$T" diff HEAD -- "$P" 2>/dev/null | head -c ${MAX_TEXT}); if [ -n "$X" ]; then echo "diff"; echo "$X"; exit 0; fi; fi; [ -f "$P" ] || exit 3; if grep -Iq . "$P"; then echo "text"; head -c ${MAX_TEXT} "$P"; else echo "binary"; fi`, 20_000);
        if (out.exitCode !== 0) throw new Error("File not found.");
        const nl = out.stdout.indexOf("\n");
        const kind = (nl < 0 ? out.stdout : out.stdout.slice(0, nl)).trim();
        return json({ kind, text: nl < 0 ? "" : out.stdout.slice(nl + 1) });
      }
      if (op === "revert") {
        const r0 = fsRel(b.path);
        if (!r0) throw new Error("Pick a file.");
        const out = await exec(`${fsInside(fsAbs(r0))} D=$(dirname "$P"); T=$(git -C "$D" rev-parse --show-toplevel 2>/dev/null); [ -n "$T" ] || { echo "This file is not in a project (git repo), so it cannot be reverted." >&2; exit 3; }; case "$T" in ${CLOUD_HOME}|${CLOUD_HOME}/*) ;; *) exit 9;; esac; RP=\${P#"$T"/}; [ "$RP" != "$P" ] || exit 9; if git -C "$T" cat-file -e "HEAD:$RP" 2>/dev/null; then git -C "$T" checkout HEAD -- "$P" || exit 6; echo reverted; elif [ ${b.deleteUntracked ? 1 : 0} -eq 1 ]; then git -C "$T" rm -f --cached --ignore-unmatch -- "$P" >/dev/null 2>&1; rm -rf -- "$P"; echo deleted; else echo "This file is new (not in git yet). Confirm deleting it to revert." >&2; exit 5; fi`, 20_000);
        if (out.exitCode !== 0) throw new Error(out.stderr.trim() || "Could not revert it.");
        return json({ ok: true, mode: out.stdout.trim() });
      }
      return json({ error: "Unknown action." }, 400);
    }
    return json({ error: "Unknown action." }, 400);
  } catch (e) {
    if (/SANDBOX_GONE/.test(str(e?.message))) return json({ error: "SANDBOX_GONE" }, 410);
    const plain = str(e?.message);
    if (plain && plain.length <= 160 && /^[A-Z]/.test(plain) && !/\b(at |Error:|stack|undefined|null|fetch|HTTP \d|\(\d{3}\))\b/.test(plain))
      return json({ error: plain }, 400);
    return json({ error: "The cloud computer could not do that. Please try again in a moment." }, 502);
  }
}


// ---- App execution routes (26 Dec, Prince: sab kuch app me chalega) ----
// The phone app has no /api server, so the agent's tool work runs here:
// Composio execution (no cloud PC), meetings (MeetingBaaS), channel delivery,
// MCP servers, published sites, coworker-email status, account export/delete
// and marketplace community listings. Every route verifies the Firebase ID
// token itself and only ever touches the signed-in user's own data. Owner
// keys stay in Supabase secrets; a user's own AI key never comes here.
// Extra secrets (names only): MEETINGBAAS_API_KEY, RESEND_API_KEY,
// RESEND_DOMAIN (optional), VAULT_KEY / VAULT_KEY_OLD (only if a dedicated
// vault key was set on the website; otherwise the vault opens with the
// ROUTINE_RUNNER_SECRET-derived key, exactly like lib/vault-crypto.ts),
// SITES_DOMAIN (optional, default agenticvnus.xyz).
const authUid = async (env, req) =>
  verifyFirebaseToken(env, str(req.headers.get("authorization")).replace(/^Bearer\s+/i, ""));
const readJson = async (req) => obj(await req.json().catch(() => ({})));
const chatIdOk = (v) => (typeof v === "string" && /^[A-Za-z0-9_-]{4,160}$/.test(v) ? v : "");
async function paidOrOwner(env, uid, email) {
  if (await isOwner(env, email)) return true;
  const cur = await getDoc(env, `users/${uid}/billing/plan`).catch(() => null);
  return effectivePlan(cur, Date.now()) !== "free";
}
async function setDoc(env, path, data) {
  const clean = Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined));
  const r = await fs(env, "PATCH", path, { fields: Object.fromEntries(Object.entries(clean).map(([k, v]) => [k, fsEncode(v)])) });
  if (!r.ok) throw new Error(`Firestore write failed (${r.status}).`);
}
async function deleteDocPath(env, path) {
  const r = await fs(env, "DELETE", path);
  return r.ok || r.status === 404;
}
async function listDocs(env, path, pageSize = 100) {
  const r = await fs(env, "GET", `${path}?pageSize=${Math.min(400, Math.max(1, pageSize))}`);
  if (!r.ok) return [];
  return (r.j.documents || []).map((d) => ({ id: str(d.name).split("/").pop(), data: fsDoc(d) || {} }));
}
async function queryDocs(env, collectionId, field, value, limit = 100, parent = "") {
  const r = await fs(env, "POST", `${parent}:runQuery`, { structuredQuery: {
    from: [{ collectionId }],
    where: { fieldFilter: { field: { fieldPath: field }, op: "EQUAL", value: fsEncode(value) } },
    limit } });
  if (!r.ok || !Array.isArray(r.j)) return [];
  return r.j.filter((x) => x.document).map((x) => ({ id: str(x.document.name).split("/").pop(), data: fsDoc(x.document) || {} }));
}
/** Recursive delete of one document tree (account delete). Bounded + own uid only (caller checks). */
async function recursiveDelete(env, path, depth = 0) {
  if (depth > 6) return 0;
  let n = 0;
  const r = await fs(env, "POST", `${path}:listCollectionIds`, {});
  for (const col of r.j?.collectionIds || []) {
    for (const d of await listDocs(env, `${path}/${col}`, 400)) n += await recursiveDelete(env, `${path}/${col}/${d.id}`, depth + 1);
  }
  if (await deleteDocPath(env, path)) n += 1;
  return n;
}
async function appendChatMessage(env, uid, chatId, content) {
  const chat = await getDoc(env, `users/${uid}/chats/${chatId}`);
  if (!chat) return false;
  const messages = Array.isArray(chat.messages) ? chat.messages : [];
  await patchDoc(env, `users/${uid}/chats/${chatId}`, { messages: [...messages.slice(-400), { role: "assistant", content, at: Date.now() }] });
  return true;
}
// ---- vault (AES-256-GCM, AAD uid:name; mirrors lib/vault-crypto.ts) ----
const b64ToBytes = (s) => Uint8Array.from(atob(str(s).replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const bytesToB64 = (b) => btoa(String.fromCharCode(...new Uint8Array(b)));
async function vaultKeys(env) {
  const keys = [];
  const add = async (raw) => {
    try { const b = b64ToBytes(raw); if (b.length === 32) keys.push(await crypto.subtle.importKey("raw", b, "AES-GCM", false, ["encrypt", "decrypt"])); } catch { /* bad key ignored */ }
  };
  if (str(env.VAULT_KEY).trim()) await add(str(env.VAULT_KEY).trim());
  for (const p of str(env.VAULT_KEY_OLD).split(",")) if (p.trim()) await add(p.trim());
  const s = str(env.ROUTINE_RUNNER_SECRET);
  if (s) {
    const base = await crypto.subtle.importKey("raw", enc.encode(s), "HKDF", false, ["deriveKey"]);
    keys.push(await crypto.subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt: enc.encode("agenticvenus-vault-salt"), info: enc.encode("agenticvenus-vault-v1") },
      base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]));
  }
  return keys;
}
export async function vaultDocId(uid, name) {
  const h = await crypto.subtle.digest("SHA-256", enc.encode(`${uid}:${name}`));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 40);
}
/** "vault:name#hint" -> the real secret; anything else unchanged. Throws plain English. */
async function resolveStored(env, uid, value) {
  const m = /^vault:([A-Za-z0-9._:_-]{1,90})(?:#[A-Za-z0-9]{0,8})?$/.exec(str(value)); // A-Z: vpass ids are mixed-case
  if (!m) return str(value);
  const d = await getDoc(env, `users/${uid}/vault/${await vaultDocId(uid, m[1])}`);
  if (!d?.ct) throw new Error("A saved connection could not be opened. Reconnect it in Connectors, then try again.");
  const ct = b64ToBytes(d.ct), tag = b64ToBytes(d.tag);
  const sealed = new Uint8Array(ct.length + tag.length); sealed.set(ct); sealed.set(tag, ct.length);
  for (const key of await vaultKeys(env)) {
    try {
      const plain = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: b64ToBytes(d.iv), additionalData: enc.encode(`${uid}:${m[1]}`) }, key, sealed);
      return dec.decode(plain);
    } catch { /* try next key */ }
  }
  throw new Error("A saved connection could not be opened (the encryption key changed). Reconnect it in Connectors, then try again.");
}
async function sealStored(env, uid, name, plain) {
  const keys = await vaultKeys(env);
  if (!keys.length) throw new Error("Saving is not set up yet. Owner: add ROUTINE_RUNNER_SECRET in the postman secrets.");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const out = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: enc.encode(`${uid}:${name}`) }, keys[0], enc.encode(plain)));
  const ct = out.slice(0, out.length - 16), tag = out.slice(out.length - 16);
  await setDoc(env, `users/${uid}/vault/${await vaultDocId(uid, name)}`,
    { name, v: 1, iv: bytesToB64(iv), ct: bytesToB64(ct), tag: bytesToB64(tag), at: Date.now() });
  return `vault:${name}`;
}
/** Approval summary: args with anything secret-looking hidden. Pure + tested. */
export function redactArgs(args) {
  const hide = (v, k = "") => {
    if (/key|token|secret|password|auth/i.test(k)) return "•••";
    if (typeof v === "string") return v.length > 220 ? v.slice(0, 220) + "…" : v;
    if (Array.isArray(v)) return v.slice(0, 8).map((x) => hide(x));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).slice(0, 12).map(([kk, x]) => [kk, hide(x, kk)]));
    return v;
  };
  return JSON.stringify(hide(obj(args)), null, 1).slice(0, 700);
}
export const approvalNeeded = (risk, approved, force, auto) =>
  risk === "write" && !approved && (force === true || !auto);
// ---- Composio execution (agent runs connected apps, no cloud PC) ----
const CX_META_SPECS = [
  { name: "composio.connect", source: "composio", risk: "read", params: "app:string (e.g. gmail, notion, github)", description: "Connect an app through Composio (Gmail, Slack, Notion, GitHub and about a thousand more). It shows the owner a Connect button in the chat; they sign in on the app's own page." },
  { name: "composio.apps", source: "composio", risk: "read", params: "", description: "List the apps switched on for this chat and whether each one is signed in." },
  { name: "composio.search", source: "composio", risk: "read", params: "query:string, app?:string", description: "Find the exact tool (name + arguments) for a job across ALL connected apps, e.g. query \"send email\". Use it when the tool you need is not listed." },
  { name: "composio.run", source: "composio", risk: "write", params: "tool:string (e.g. GMAIL_SEND_EMAIL), args:object", description: "Run any Composio tool by its exact name (from composio.search). Reads run at once; anything that sends, creates, changes or deletes asks the owner for approval first." },
];
const cxSrcOf = (app) => "composio_" + app.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 24);
/** Apps usable in this chat: chat's own + universal + signed-in, minus explicit offs (mirrors resolveConnectorsSafe). */
async function cxEnabledApps(env, uid, chatId) {
  const [prefs, connectors, accounts] = await Promise.all([
    cxPrefs(env, uid).catch(() => ({ universal: [], disabled: [] })),
    chatId ? cxChatConnectors(env, uid, chatId).catch(() => ({})) : Promise.resolve({}),
    cxAccountsOf(env, uid).catch(() => []),
  ]);
  const off = new Set(prefs.disabled);
  const apps = new Set();
  for (const a of [...prefs.universal, ...accounts.filter((x) => x.status === "ACTIVE").map((x) => x.toolkit)])
    if (composioSlugOk(a) && !off.has(a) && !connectors[`composio-off:${a}`]) apps.add(a);
  for (const a of cxChatApps(connectors)) apps.add(a); // explicit chat switch wins
  return { apps: [...apps], connectors, accounts };
}
async function cxExecute(env, uid, app, tool, args) {
  if (!/^[A-Za-z0-9_]{2,120}$/.test(tool)) return { ok: false, text: "Invalid tool name." };
  const noAuth = (await cxNoAuthApps(env)).has(app);
  const acc = noAuth ? undefined : (await cxAccountsOf(env, uid)).find((a) => a.toolkit === app && a.status === "ACTIVE");
  if (!noAuth && !acc) return { ok: false, text: `${app} is not signed in yet. Call composio.connect {"app":"${app}"} to show the owner a Connect button.` };
  try {
    const r = await cxApi(env, `/tools/execute/${encodeURIComponent(tool)}`, { method: "POST", timeout: 55_000,
      body: { user_id: uid, ...(acc ? { connected_account_id: acc.id } : {}), arguments: args, version: str(env.COMPOSIO_TOOL_VERSION || "latest") } });
    const ok = r?.successful !== false && !r?.error;
    const body = r?.error ? str(r.error) : JSON.stringify(r?.data ?? null);
    return { ok, text: (ok ? body : `Failed: ${body}`).slice(0, 12000) };
  } catch (e) { return { ok: false, text: str(e?.message || "Composio call failed.") }; }
}
async function cxRunOne(env, uid, chatId, connectors, app, tool, args, approved, force) {
  const info = (await cxToolsOf(env, app).catch(() => [])).find((t) => t.slug === tool);
  if (!info) return { ok: false, text: `${app} has no tool "${tool}". Use composio.search {"query":"…","app":"${app}"} to find the right name.` };
  const auto = connectors[`auto:composio:${app}`] === "1";
  if (approvalNeeded(info.risk, approved, force, auto))
    return { ok: false, text: "Waiting for the user's approval.", needsApproval: { summary: `${app} · ${info.name} (${tool})\n${redactArgs(args)}`, risk: "write" } };
  const r = await cxExecute(env, uid, app, tool, args);
  if (info.risk === "write") await cxAudit(env, uid, chatId, `composio.run ${app}.${tool} ok=${r.ok}`);
  return { ...r, risk: info.risk };
}
async function cxRunTool(env, uid, chatId, name, args, approved, force) {
  const { apps, connectors, accounts } = await cxEnabledApps(env, uid, chatId);
  if (name === "composio.apps") {
    const active = new Set(accounts.filter((a) => a.status === "ACTIVE").map((a) => a.toolkit));
    const noAuth = await cxNoAuthApps(env);
    return { ok: true, risk: "read", text: apps.length
      ? apps.map((a) => `${a}: ${active.has(a) || noAuth.has(a) ? "ready" : "switched on, not signed in (call composio.connect)"}`).join("\n")
      : "No app is switched on for this chat yet. Call composio.connect {\"app\":\"…\"} first." };
  }
  if (name === "composio.connect") {
    const q = str(args.app ?? args.name).trim().toLowerCase();
    if (!q) return { ok: false, text: 'app is required, e.g. {"app":"gmail"}.' };
    const all = await cxAllToolkits(env);
    const tk = all.find((t) => t.slug === q) ?? all.find((t) => t.name.toLowerCase() === q)
      ?? all.find((t) => t.slug.startsWith(q) || t.name.toLowerCase().startsWith(q));
    if (!tk) return { ok: false, text: `Composio has no app called "${q}". Try another name, or ask the owner to open Connectors and search.` };
    if (chatId) await cxSetChatApp(env, uid, chatId, tk.slug, true).catch(() => {});
    const active = tk.noAuth || (await cxAccountsOf(env, uid, true)).some((a) => a.toolkit === tk.slug && a.status === "ACTIVE");
    if (active) return { ok: true, risk: "read", text: `${tk.name} is signed in and switched on for this chat. Use composio.search {"query":"…","app":"${tk.slug}"} to find its tools.` };
    const card = { v: 1, app: tk.slug, name: tk.name, logo: tk.logo, chatId };
    const shown = chatId ? await appendChatMessage(env, uid, chatId, "```composio\n" + JSON.stringify(card) + "\n```") : false;
    return { ok: true, risk: "read", text: shown
      ? `A Connect button for ${tk.name} is now shown to the owner in the chat. Tell them to press it and sign in; the button turns green by itself. Do not ask for passwords or keys.`
      : `Ask the owner to open Connectors and connect ${tk.name}, then continue.` };
  }
  if (name === "composio.search") {
    const q = str(args.query).trim();
    if (!q) return { ok: false, text: 'query is required, e.g. {"query":"send email"}.' };
    const only = str(args.app).trim().toLowerCase();
    const use = apps.filter((a) => !only || a === only);
    if (!use.length) return { ok: false, text: only ? `${only} is not switched on for this chat. Call composio.connect {"app":"${only}"}.` : "No Composio app is switched on for this chat. Call composio.connect first." };
    const terms = q.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1);
    const hits = [];
    for (const a of use) for (const t of await cxToolsOf(env, a).catch(() => [])) {
      const hay = `${t.slug} ${t.name} ${t.description}`.toLowerCase();
      const score = terms.reduce((n, w) => n + (hay.includes(w) ? (t.slug.toLowerCase().includes(w) ? 3 : 1) : 0), 0) + (t.important ? 0.5 : 0);
      if (score >= Math.max(1, terms.length * 0.5)) hits.push({ score, app: a, t });
    }
    hits.sort((a, b) => b.score - a.score);
    if (!hits.length) return { ok: true, risk: "read", text: `No tool matched "${q}" in: ${use.join(", ")}. Try other words.` };
    return { ok: true, risk: "read", text: hits.slice(0, 8).map((h) => `${h.t.slug} [${h.app}]${h.t.risk === "write" ? " (write)" : ""}(${h.t.params}) — ${h.t.description}`).join("\n") + "\nRun one with composio.run {\"tool\":\"<NAME>\",\"args\":{…}}." };
  }
  if (name === "composio.run") {
    const tool = str(args.tool).trim();
    const inner = args.args && typeof args.args === "object" && !Array.isArray(args.args) ? args.args : {};
    for (const a of apps) if ((await cxToolsOf(env, a).catch(() => [])).some((t) => t.slug === tool))
      return cxRunOne(env, uid, chatId, connectors, a, tool, inner, approved, force);
    return { ok: false, text: `No switched-on app has a tool "${tool}". Use composio.search to find the exact name.` };
  }
  const dot = name.indexOf(".");
  const app = apps.find((a) => cxSrcOf(a) === name.slice(0, dot));
  if (!app) return { ok: false, text: "That app is not switched on for this chat. Use composio.connect." };
  return cxRunOne(env, uid, chatId, connectors, app, name.slice(dot + 1), args, approved, force);
}
async function cxSpecs(env, uid, chatId) {
  const specs = [...CX_META_SPECS];
  if (!str(env.COMPOSIO_API_KEY).trim()) return specs;
  const { apps, accounts } = await cxEnabledApps(env, uid, chatId);
  const active = new Set(accounts.filter((a) => a.status === "ACTIVE").map((a) => a.toolkit));
  const noAuth = await cxNoAuthApps(env);
  for (const app of apps.filter((a) => active.has(a) || noAuth.has(a))) {
    for (const t of (await cxToolsOf(env, app).catch(() => [])).slice(0, 24))
      specs.push({ name: `${cxSrcOf(app)}.${t.slug}`, description: t.description || t.name, params: t.params, risk: t.risk, source: `composio:${app}` });
  }
  return specs;
}

// ---- Meetings (MeetingBaaS) from the app: join, follow, leave, chat, notes ----
// Notes-only in the postman (no live voice bridge here): the bot joins, records
// and transcribes; the transcript lands in the meeting doc + chat. Speaking in
// the call = a chat message from the bot (approved by the owner), said honestly.
export function meetingUrlInfo(raw) {
  let u; try { u = new URL(str(raw).trim()); } catch { return null; }
  if (u.protocol !== "https:" || u.username || u.password) return null;
  const h = u.hostname.toLowerCase();
  const on = (d) => h === d || h.endsWith("." + d);
  let platform = null;
  if (on("zoom.us") || on("zoom.com") || on("zoomgov.com")) platform = /^\/(j|w|wc|my|s)\//.test(u.pathname) ? "zoom" : null;
  else if (h === "meet.google.com") platform = /^\/[a-z]{3}-[a-z]{4}-[a-z]{3}$|^\/lookup\//.test(u.pathname) ? "meet" : null;
  else if (h === "teams.microsoft.com" || h === "teams.live.com" || h === "teams.microsoft.us") platform = u.pathname.length > 6 ? "teams" : null;
  if (!platform) return null;
  if (platform !== "teams") u.hash = "";
  return { url: u.toString().slice(0, 1500), platform };
}
const MEET_STATUS = { queued: "joining", joining_call: "joining", retrying: "joining", in_waiting_room: "waiting", in_waiting_for_host: "waiting",
  in_call_not_recording: "in_call", in_call_recording: "in_call", recording_paused: "in_call", recording_resumed: "in_call",
  call_ended: "ended", recording_succeeded: "ended", transcribing: "ended", completed: "ended", bot_removed: "ended", bot_left: "ended", meeting_ended: "ended",
  failed: "failed", recording_failed: "failed", bot_rejected: "failed", waiting_room_timeout: "failed", invalid_meeting_url: "failed", meeting_error: "failed" };
export const mapMeetingStatus = (code) => MEET_STATUS[str(code)] ?? "joining";
async function baasApi(env, method, path, body) {
  const key = str(env.MEETINGBAAS_API_KEY).trim();
  if (!key) { const e = new Error("Meetings are not set up yet. Owner: add MEETINGBAAS_API_KEY in Supabase Edge Function secrets."); e.status = 503; throw e; }
  const base = str(env.MEETINGBAAS_API_URL || "https://api.meetingbaas.com").replace(/\/+$/, "");
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 20_000);
  try {
    const r = await fetch(base + path, { method, signal: ctl.signal,
      headers: { "content-type": "application/json", "x-meeting-baas-api-key": key },
      body: body === undefined ? undefined : JSON.stringify(body) });
    const j = await r.json().catch(() => null);
    if (!r.ok) {
      const e = new Error(r.status === 401 || r.status === 403 ? "MeetingBaaS refused the API key. Check MEETINGBAAS_API_KEY in the postman secrets."
        : str(j?.message ?? j?.error?.message ?? j?.error ?? `MeetingBaaS answered ${r.status}`).slice(0, 220));
      e.status = 502; throw e;
    }
    return j;
  } finally { clearTimeout(t); }
}
const meetPublic = (m) => { const { url, baasBotId, transcript, ...rest } = m || {}; return { ...rest, url: "", hasTranscript: Boolean(transcript) }; };
async function meetSync(env, m) {
  if (!m?.baasBotId || ["done", "failed"].includes(m.status)) return m;
  if (Date.now() - Number(m.baasCheckedAt || 0) < 6000) return m;
  try {
    const j = await baasApi(env, "GET", `/v2/bots/${encodeURIComponent(m.baasBotId)}/status`);
    const code = str(j?.data?.status ?? j?.status);
    const status = mapMeetingStatus(code);
    const patch = { baasStatus: code, baasCheckedAt: Date.now(), runnerAt: Date.now(), updatedAt: Date.now(),
      ...(status !== m.status ? { status } : {}),
      ...(status === "in_call" && !m.joinedAt ? { joinedAt: Date.now() } : {}),
      ...(status === "ended" && !m.endedAt ? { endedAt: Date.now() } : {}) };
    let next = { ...m, ...patch };
    if (status === "ended" && !m.transcript) next = await meetTranscript(env, next).catch(() => next);
    await patchDoc(env, `meetings/${m.botId}`, { ...patch, ...(next.transcript ? { transcript: next.transcript, status: next.status, doneAt: next.doneAt, note: next.note } : {}) }).catch(() => {});
    if (status === "failed" && m.status !== "failed" && m.chatId)
      await appendChatMessage(env, m.uid, m.chatId, `⚠️ The meeting bot could not join (${code || "MeetingBaaS reported a failure"}). Check the link and try again.`).catch(() => {});
    return next;
  } catch { return m; }
}
async function meetTranscript(env, m) {
  const j = await baasApi(env, "GET", `/v2/bots/${encodeURIComponent(m.baasBotId)}`);
  const d = obj(j?.data ?? j);
  const raw = typeof d.transcription === "string" ? d.transcription : str(d.artifacts?.transcription);
  let text = "";
  if (/^https:\/\//.test(raw)) {
    const r = await fetch(raw, { redirect: "error" }).catch(() => null);
    if (r?.ok) {
      const data = await r.json().catch(() => null);
      const rows = Array.isArray(data) ? data : data?.utterances ?? data?.transcript ?? [];
      text = (Array.isArray(rows) ? rows : []).map((x) => `${str(x?.speaker ?? x?.participant?.name ?? "Speaker")}: ${str(x?.text ?? x?.words?.map((w) => w.text).join(" "))}`).filter((x) => x.length > 3).join("\n");
    }
  } else text = raw;
  if (!text.trim()) return { ...m, status: "ended", note: "Meeting ended. The transcript is not ready yet — open the meeting again in a minute." };
  const done = { ...m, transcript: text.slice(0, 60000), status: "done", doneAt: Date.now(), note: "Transcript ready." };
  if (m.chatId && !m.notesPosted)
    await appendChatMessage(env, m.uid, m.chatId,
      `📝 Meeting notes are ready (${m.title || m.platform}). Ask me to summarise the meeting, or open it to read the full transcript.\n\n${text.slice(0, 3500)}`).catch(() => {});
  return { ...done, notesPosted: true };
}
async function meetJoin(env, uid, email, b) {
  if (!(await paidOrOwner(env, uid, email))) { const e = new Error("The meeting bot comes with a paid plan. Start a plan to turn it on."); e.status = 403; throw e; }
  const info = meetingUrlInfo(b.url);
  if (!info) { const e = new Error("That is not a Zoom, Google Meet or Microsoft Teams meeting link."); e.status = 400; throw e; }
  const chatId = chatIdOk(b.chatId);
  const chat = chatId ? await getDoc(env, `users/${uid}/chats/${chatId}`) : null;
  const agentName = str(chat?.agentName || "Assistant").slice(0, 40);
  const ownerName = str(email).split("@")[0].replace(/[._+-]+/g, " ").trim().slice(0, 40);
  const botName = `AgenticVenus — ${agentName} (AI assistant${ownerName ? ` of ${ownerName}` : ""})`.slice(0, 70);
  const recent = await queryDocs(env, "meetings", "uid", uid, 30);
  const dup = recent.map((x) => x.data).find((r) => r.url === info.url && ["joining", "waiting", "in_call"].includes(r.status) && Date.now() - Number(r.createdAt || 0) < 6 * 3600_000);
  if (dup) return meetPublic(dup);
  const botId = "m_" + crypto.randomUUID().replace(/-/g, "").slice(0, 20);
  const now = Date.now();
  const doc = { botId, uid, chatId, url: info.url, platform: info.platform, title: str(b.title).slice(0, 120) || info.platform,
    botName, agentName, ownerName, status: "joining", mode: "notes", live: false, createdAt: now, updatedAt: now,
    ...(str(b.briefing) ? { briefing: str(b.briefing).slice(0, 1500) } : {}) };
  await setDoc(env, `meetings/${botId}`, doc);
  try {
    const j = await baasApi(env, "POST", "/v2/bots", {
      bot_name: info.platform === "teams" ? botName.replace(/[^A-Za-z0-9 .'-]/g, "").slice(0, 50) : botName,
      meeting_url: info.url, recording_mode: "audio_only", allow_multiple_bots: true,
      entry_message: `Hi everyone, I am ${agentName}, an AI assistant taking notes for ${ownerName || "the owner"}. This meeting is being transcribed for notes. Please tell the host if you do not agree.`,
      extra: { meeting: botId },
      timeout_config: { waiting_room_timeout: 720, no_one_joined_timeout: 600, everyone_left_timeout: 15, silence_timeout: 600, max_recording_duration: 14400 },
      meet_config: { fallback: "anonymous" }, teams_config: { fallback: "anonymous" },
      callback_enabled: false, transcription_enabled: true,
      transcription_config: { provider: str(env.MEETINGBAAS_STT_PROVIDER || "gladia") },
    });
    const baasBotId = str(j?.data?.bot_id ?? j?.bot_id);
    if (!baasBotId) throw new Error("MeetingBaaS did not return a bot. Try again.");
    await patchDoc(env, `meetings/${botId}`, { baasBotId, runnerAt: Date.now(), baasStatus: "queued" });
    if (chatId) await appendChatMessage(env, uid, chatId,
      `🚀 Sending the meeting bot to **${doc.title}** as “${botName}”. It is NOT in the call yet: the status bar at the top shows each step. If there is a waiting room, please admit “${botName}” when it knocks.`).catch(() => {});
    return meetPublic({ ...doc, baasBotId });
  } catch (e) {
    await patchDoc(env, `meetings/${botId}`, { status: "failed", note: str(e?.message).slice(0, 220), updatedAt: Date.now() }).catch(() => {});
    throw e;
  }
}
async function handleMeetings(env, req) {
  const { uid, email } = await authUid(env, req);
  const b = await readJson(req);
  const action = str(b.action || "list");
  try {
    if (action === "status") return json({ ok: true, configured: Boolean(str(env.MEETINGBAAS_API_KEY).trim()) });
    if (action === "join") return json({ ok: true, meeting: await meetJoin(env, uid, email, b) });
    const mine = (await queryDocs(env, "meetings", "uid", uid, 60)).map((x) => x.data)
      .sort((a, c) => Number(c.createdAt || 0) - Number(a.createdAt || 0));
    if (action === "list") return json({ ok: true, meetings: mine.map(meetPublic) });
    if (action === "live") {
      const live = [];
      for (const m of mine.filter((x) => Date.now() - Number(x.createdAt || 0) < 12 * 3600_000).slice(0, 6)) {
        const s = await meetSync(env, m);
        if (["joining", "waiting", "in_call", "ended"].includes(s.status) || (["done", "failed"].includes(s.status) && Date.now() - Number(s.updatedAt || 0) < 15 * 60_000))
          live.push({ ...meetPublic(s), providerStatus: s.baasStatus, lines: [] });
      }
      return json({ ok: true, live });
    }
    const m0 = mine.find((x) => x.botId === str(b.botId)) ?? mine.find((x) => ["joining", "waiting", "in_call"].includes(x.status));
    if (!m0) return json({ error: "Meeting not found." }, 404);
    const m = await meetSync(env, m0);
    if (action === "get") return json({ ok: true, meeting: { ...meetPublic(m), transcript: m.transcript || "" } });
    if (action === "leave") {
      if (m.baasBotId) await baasApi(env, "POST", `/v2/bots/${encodeURIComponent(m.baasBotId)}/leave`, {});
      await patchDoc(env, `meetings/${m.botId}`, { status: "ended", endedAt: Date.now(), updatedAt: Date.now() });
      return json({ ok: true });
    }
    if (action === "say") {
      if (b.approved !== true) return json({ error: "Speaking in the meeting needs your approval first." }, 400);
      if (!m.baasBotId) return json({ error: "The bot is not in the meeting yet." }, 409);
      await baasApi(env, "POST", `/v2/bots/${encodeURIComponent(m.baasBotId)}/send-chat-message`, { message: str(b.text).slice(0, 4096) });
      return json({ ok: true, message: "Posted in the meeting chat as the bot." });
    }
    if (action === "mode") {
      await patchDoc(env, `meetings/${m.botId}`, { mode: "notes", ...(str(b.briefing) ? { briefing: str(b.briefing).slice(0, 1500) } : {}), updatedAt: Date.now() });
      return json({ ok: true, message: "Notes mode: the bot listens and writes notes. To say something in the call, approve a chat message from the bot." });
    }
    if (action === "ask") {
      const q = str(b.question).toLowerCase();
      const lines = str(m.transcript).split("\n").filter(Boolean);
      if (!lines.length) return json({ ok: true, answer: "No transcript yet — the notes are written after the meeting ends." });
      const words = q.split(/[^a-z0-9]+/).filter((w) => w.length > 3);
      const hits = lines.filter((l) => words.some((w) => l.toLowerCase().includes(w))).slice(0, 8);
      return json({ ok: true, answer: hits.length ? hits.join("\n") : "The transcript does not mention that. Ask in the chat for a full summary." });
    }
    if (action === "retry_transcript") {
      const next = await meetTranscript(env, m);
      await patchDoc(env, `meetings/${m.botId}`, { status: next.status, transcript: next.transcript || "", note: next.note || "", updatedAt: Date.now() });
      return json({ ok: true, message: next.transcript ? "Transcript ready." : "The transcript is not ready yet. Try again in a minute." });
    }
    if (action === "delete_transcript") {
      await patchDoc(env, `meetings/${m.botId}`, { transcript: "", txDeleted: true, updatedAt: Date.now() });
      return json({ ok: true });
    }
    return json({ error: "Unknown action." }, 400);
  } catch (e) { return json({ error: str(e?.message || "Meetings failed. Try again.").slice(0, 300) }, Number(e?.status) || 502); }
}
// ---- Channels delivery (Telegram / Slack / email / webhook; WhatsApp/SMS via user's Twilio) ----
const chunkText = (text, n) => { const out = []; let t = str(text).trim(); while (t.length > n) { out.push(t.slice(0, n)); t = t.slice(n); } if (t) out.push(t); return out.length ? out : [""]; };
export function publicHttpsUrl(raw) {
  let u; try { u = new URL(str(raw)); } catch { return null; }
  const h = u.hostname.toLowerCase();
  if (u.protocol !== "https:" || u.username || u.password || !h.includes(".")) return null;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(":") || /(^|\.)(localhost|local|internal)$/.test(h)) return null;
  return u;
}
async function chatConnectorsResolved(env, uid, chatId) {
  const chat = chatId ? await getDoc(env, `users/${uid}/chats/${chatId}`) : null;
  const stored = obj(chat?.connectors);
  const out = {};
  for (const [k, v] of Object.entries(stored)) {
    if (typeof v !== "string" || !v) continue;
    try { out[k] = await resolveStored(env, uid, v); } catch { /* broken connector skipped, others still work */ }
  }
  return out;
}
async function channelSend(env, uid, chatId, kind, text, opts = {}) {
  const c = await chatConnectorsResolved(env, uid, chatId);
  const unpack = (v) => str(v).split("::");
  if (kind === "telegram") {
    const [bot, chat] = unpack(c.telegram);
    if (!bot || !chat) throw new Error("Telegram is not connected for this chat (Connectors → Telegram).");
    for (const part of chunkText(text, 3800)) {
      const r = await fetch(`https://api.telegram.org/bot${bot}/sendMessage`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: opts.to || chat, text: part }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`Telegram: ${str(j?.description ?? r.status)}`);
    }
    return "Telegram message sent.";
  }
  if (kind === "slackbot" || kind === "slack") {
    const [bot, , owner] = unpack(c.slackbot);
    if (!bot) throw new Error("Slack is not connected for this chat (Connectors → Slack).");
    for (const part of chunkText(text, 3500)) {
      const r = await fetch("https://slack.com/api/chat.postMessage", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${bot}` }, body: JSON.stringify({ channel: opts.channel || owner, text: part }) });
      const j = await r.json().catch(() => ({}));
      if (!j?.ok) throw new Error(`Slack: ${str(j?.error ?? r.status)}`);
    }
    return "Slack message sent.";
  }
  if (kind === "email") {
    const [key, from, toDefault] = unpack(c.email);
    const to = str(opts.to || toDefault);
    if (!key || !from) throw new Error("Email sending is not connected for this chat (Connectors → Email).");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) throw new Error("A valid email address is needed.");
    const r = await fetch("https://api.resend.com/emails", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({ from, to: [to], subject: str(opts.subject || str(text).split("\n")[0]).slice(0, 200) || "Message", text: str(text).slice(0, 40000) }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`Email: ${str(j?.message ?? r.status)}`);
    return `Email sent to ${to}.`;
  }
  if (kind === "webhook") {
    const u = publicHttpsUrl(unpack(c.webhook)[0]);
    if (!u) throw new Error("No webhook is connected for this chat.");
    const discord = u.hostname.endsWith("discord.com") || u.hostname.endsWith("discordapp.com");
    if (!discord && u.hostname !== "hooks.slack.com") throw new Error("Only Slack or Discord webhooks are supported.");
    const r = await fetch(u.toString(), { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(discord ? { content: str(text).slice(0, 1900) } : { text: str(text).slice(0, 3000) }) });
    if (!r.ok) throw new Error(`Webhook answered ${r.status}.`);
    return "Webhook message sent.";
  }
  if (kind === "whatsapp" || kind === "sms") {
    // WhatsApp/SMS run on the USER's own Twilio account (saved in Voice settings).
    // Without it there is no honest way to send: Meta/Twilio require a verified
    // sender number + account, which Prince cannot create without KYC/card.
    const user = await getDoc(env, `users/${uid}`);
    const voice = obj(user?.voiceSettings ?? user?.voice);
    const sid = voice.twilioSid ? await resolveStored(env, uid, voice.twilioSid).catch(() => "") : "";
    const token = voice.twilioToken ? await resolveStored(env, uid, voice.twilioToken).catch(() => "") : "";
    if (!sid || !token) throw new Error("WhatsApp/SMS need your own Twilio account connected first (Settings → Voice & Calling). Without a verified sender number they cannot be sent.");
    const [owner, from] = unpack(c[kind]);
    const to = str(opts.to || owner);
    if (!/^\+\d{6,15}$/.test(to)) throw new Error("A phone number like +919999999999 is needed.");
    const fmt = (n) => (kind === "whatsapp" ? `whatsapp:${n.replace(/^whatsapp:/, "")}` : n.replace(/^whatsapp:/, ""));
    for (const part of chunkText(text, 1500)) {
      const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, { method: "POST",
        headers: { Authorization: `Basic ${btoa(`${sid}:${token}`)}`, "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ To: fmt(to), From: fmt(from || (kind === "whatsapp" ? "+14155238886" : "")), Body: part }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`Twilio: ${str(j?.message ?? r.status)}`);
    }
    return `${kind === "whatsapp" ? "WhatsApp" : "SMS"} sent to ${to}.`;
  }
  throw new Error("Unknown channel.");
}
async function channelNotify(env, uid, chatId, text, only) {
  const c = await chatConnectorsResolved(env, uid, chatId);
  const kinds = ["telegram", "slackbot", "email", "webhook", "whatsapp", "sms"]
    .filter((k) => c[k] && (!only?.length || only.includes(k)));
  const sent = [], failed = [];
  for (const k of kinds) {
    try { await channelSend(env, uid, chatId, k, text); sent.push(k); }
    catch (e) { failed.push(`${k}: ${str(e?.message).slice(0, 140)}`); }
  }
  return { sent, failed };
}
async function handleChannels(env, req) {
  const { uid } = await authUid(env, req);
  const b = await readJson(req);
  const chatId = chatIdOk(b.chatId);
  try {
    if (str(b.action) === "state") {
      const c = chatId ? await chatConnectorsResolved(env, uid, chatId) : {};
      return json({ ok: true, connected: ["telegram", "slackbot", "email", "webhook", "whatsapp", "sms"].filter((k) => c[k]) });
    }
    if (str(b.action) === "notify") {
      const r = await channelNotify(env, uid, chatId, str(b.text).slice(0, 6000), Array.isArray(b.channels) ? b.channels.map(String) : undefined);
      if (!r.sent.length) return json({ error: r.failed.length ? r.failed.join("; ") : "No messaging channel is connected for this chat." }, 400);
      return json({ ok: true, ...r });
    }
    if (str(b.action) === "send") {
      if (b.approved !== true) return json({ error: "Sending needs your approval first.", needsApproval: { summary: `${str(b.channel)} message:\n${str(b.text).slice(0, 500)}`, risk: "write" } }, 400);
      const msg = await channelSend(env, uid, chatId, str(b.channel), str(b.text).slice(0, 6000), { to: str(b.to), subject: str(b.subject), channel: str(b.channelId) });
      await cxAudit(env, uid, chatId, `channel.send ${str(b.channel)}`);
      return json({ ok: true, message: msg });
    }
    return json({ error: "Unknown action." }, 400);
  } catch (e) { return json({ error: str(e?.message || "Channel send failed.").slice(0, 300) }, 502); }
}

// ---- MCP servers (Streamable HTTP) executed from the postman ----
// Server list: users/{uid}/prefs/mcp { servers: [{name,url,auth:"vault:mcp.<name>"}] }
// Auth is sealed in the vault, never returned to the app.
export const mcpRisk = (t) => (t?.annotations?.destructiveHint ? "write" : t?.annotations?.readOnlyHint ? "read" : "write");
const mcpServers = async (env, uid) => {
  const d = await getDoc(env, `users/${uid}/prefs/mcp`).catch(() => null);
  return (Array.isArray(d?.servers) ? d.servers : []).filter((s) => s && typeof s.name === "string" && publicHttpsUrl(s.url));
};
function mcpAuthHeaders(auth) {
  const a = str(auth).trim();
  if (!a) return {};
  if (/^bearer\s/i.test(a)) return { Authorization: a };
  const m = /^([A-Za-z0-9-]+):\s*(.+)$/.exec(a);
  if (m) return { [m[1]]: m[2] };
  return { Authorization: `Bearer ${a}` };
}
export function parseMcpRpc(ct, text, id) {
  if (!str(text).trim()) return null;
  if (str(ct).includes("text/event-stream")) {
    for (const block of str(text).split(/\n\n+/)) {
      const data = block.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("");
      if (!data) continue;
      try { const j = JSON.parse(data); if (j.id === id) return j; } catch { /* keep scanning */ }
    }
    return null;
  }
  try { const j = JSON.parse(text); return Array.isArray(j) ? j.find((x) => x.id === id) ?? null : j; } catch { return null; }
}
async function mcpSession(env, uid, server) {
  const url = publicHttpsUrl(server.url);
  if (!url) throw new Error("That MCP server address is not a public https address.");
  const auth = server.auth ? await resolveStored(env, uid, server.auth) : "";
  const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...mcpAuthHeaders(auth) };
  const post = async (body, sid) => {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 30_000);
    try {
      const r = await fetch(url.toString(), { method: "POST", redirect: "error", signal: ctl.signal,
        headers: { ...headers, ...(sid ? { "Mcp-Session-Id": sid } : {}) }, body: JSON.stringify(body) });
      const text = await r.text();
      if (r.status === 401) throw new Error("That MCP server wants a sign-in. Add its API key when you connect it.");
      if (!r.ok && r.status !== 202) throw new Error(`MCP server answered ${r.status}.`);
      return { sid: r.headers.get("mcp-session-id") ?? sid, ct: r.headers.get("content-type") ?? "", text };
    } finally { clearTimeout(t); }
  };
  const init = await post({ jsonrpc: "2.0", id: 1, method: "initialize",
    params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "agenticvenus", version: "1.0" } } });
  const r0 = parseMcpRpc(init.ct, init.text, 1);
  if (!r0 || r0.error) throw new Error("That address did not answer as an MCP server (it must be a Streamable-HTTP MCP URL).");
  await post({ jsonrpc: "2.0", method: "notifications/initialized" }, init.sid).catch(() => {});
  let n = 1;
  return async (method, params) => {
    const id = ++n;
    const x = await post({ jsonrpc: "2.0", id, method, params }, init.sid);
    const j = parseMcpRpc(x.ct, x.text, id);
    if (!j) throw new Error("The MCP server gave no answer.");
    if (j.error) throw new Error(str(j.error.message ?? "MCP error").slice(0, 240));
    return j.result;
  };
}
async function mcpListTools(env, uid, server) {
  const call = await mcpSession(env, uid, server);
  const out = []; let cursor;
  for (let i = 0; i < 20; i++) {
    const r = await call("tools/list", cursor ? { cursor } : {});
    out.push(...(Array.isArray(r?.tools) ? r.tools : []));
    cursor = r?.nextCursor;
    if (!cursor) break;
  }
  return out;
}
const mcpSpecOf = (server, t) => {
  const props = obj(t?.inputSchema?.properties);
  const req = new Set(Array.isArray(t?.inputSchema?.required) ? t.inputSchema.required : []);
  return { name: `mcp_${server.name}.${str(t.name)}`, source: `mcp:${server.name}`, risk: mcpRisk(t),
    params: Object.entries(props).map(([k, v]) => `${k}${req.has(k) ? "" : "?"}:${str(obj(v).type || "any")}`).join(", "),
    description: str(t?.description).slice(0, 300) };
};
async function handleMcp(env, req) {
  const { uid } = await authUid(env, req);
  const b = await readJson(req);
  const action = str(b.action || "list");
  try {
    const servers = await mcpServers(env, uid);
    if (action === "list") return json({ ok: true, servers: servers.map((s) => ({ name: s.name, url: s.url, hasAuth: Boolean(s.auth) })) });
    if (action === "add") {
      const name = str(b.name).toLowerCase().replace(/[^a-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 32);
      const url = publicHttpsUrl(b.url);
      if (!name) return json({ error: "Give the MCP server a short name." }, 400);
      if (!url) return json({ error: "The MCP address must be a public https address." }, 400);
      const auth = str(b.auth).trim() ? await sealStored(env, uid, `mcp.${name}`, str(b.auth).trim().slice(0, 2000)) : "";
      const next = [...servers.filter((s) => s.name !== name), { name, url: url.toString(), ...(auth ? { auth } : {}) }].slice(0, 12);
      // prove it really answers before saving success
      const tools = await mcpListTools(env, uid, next[next.length - 1]);
      await patchDoc(env, `users/${uid}/prefs/mcp`, { servers: next, at: Date.now() });
      return json({ ok: true, server: { name, url: url.toString() }, tools: tools.map((t) => mcpSpecOf({ name }, t)) });
    }
    if (action === "remove") {
      await patchDoc(env, `users/${uid}/prefs/mcp`, { servers: servers.filter((s) => s.name !== str(b.name)), at: Date.now() });
      return json({ ok: true });
    }
    const server = servers.find((s) => s.name === str(b.server));
    if (!server) return json({ error: "That MCP server is not connected." }, 404);
    if (action === "tools") return json({ ok: true, tools: (await mcpListTools(env, uid, server)).map((t) => mcpSpecOf(server, t)) });
    if (action === "call") {
      const r = await mcpCallTool(env, uid, server, str(b.tool), obj(b.args), b.approved === true, b.force === true, chatIdOk(b.chatId));
      return json(r, r.needsApproval ? 200 : r.ok ? 200 : 502);
    }
    return json({ error: "Unknown action." }, 400);
  } catch (e) { return json({ error: str(e?.message || "MCP failed. Try again.").slice(0, 300) }, 502); }
}
async function mcpCallTool(env, uid, server, tool, args, approved, force, chatId) {
  const tools = await mcpListTools(env, uid, server);
  const info = tools.find((t) => str(t.name) === tool);
  if (!info) return { ok: false, text: `That MCP server has no tool "${tool}".` };
  const risk = mcpRisk(info);
  if (approvalNeeded(risk, approved, force, false))
    return { ok: false, text: "Waiting for the user's approval.", needsApproval: { summary: `MCP ${server.name} · ${tool}\n${redactArgs(args)}`, risk: "write" } };
  const call = await mcpSession(env, uid, server);
  const r = await call("tools/call", { name: tool, arguments: args });
  const parts = (Array.isArray(r?.content) ? r.content : []).map((c) => (c?.type === "text" ? str(c.text) : `[${str(c?.type)}]`));
  if (risk === "write") await cxAudit(env, uid, chatId, `mcp.call ${server.name}.${tool}`);
  return { ok: !r?.isError, risk, text: (parts.join("\n") || JSON.stringify(r?.structuredContent ?? r ?? {})).slice(0, 12000) };
}
// ---- Published sites from the app (same Firestore shape as lib/sites-server.ts) ----
// The page is stored in Firestore `sites/{slug}`. The link handed out is
// APP_PUBLIC_URL/site/<slug>: it works on any host, even static-only, with
// no wildcard DNS and no website server (the page reads /site-public from
// this postman). https://<slug>.agenticvnus.xyz is kept as subdomainUrl for
// while a wildcard host serves it; nothing depends on that host.
export const siteSlugClean = (s) => str(s).toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/-+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
const SITE_RESERVED = new Set(["www", "app", "api", "admin", "mail", "ftp", "static", "assets", "cdn", "dashboard", "login", "account", "support", "help", "blog", "docs", "status"]);
const sitesDomain = (env) => str(env.SITES_DOMAIN || "agenticvnus.xyz").replace(/^\.+|\.+$/g, "").toLowerCase();
const sitePublic = (env, id, x) => ({ slug: id,
  url: `${str(env.APP_PUBLIC_URL || "https://www.agenticvnus.xyz").replace(/\/+$/, "")}/site/${id}`,
  subdomainUrl: `https://${id}.${sitesDomain(env)}`, title: str(x.title), kind: str(x.kind),
  updatedAt: Number(x.updatedAt) || 0, views: Number(x.views) || 0,
  settings: { title: "", description: "", emoji: "🌐", supabaseUrl: "", supabaseKey: "", trackVisits: true, customDomain: "", ...obj(x.settings) } });
async function handleSites(env, req) {
  const { uid, email } = await authUid(env, req);
  const b = await readJson(req);
  const action = str(b.action || "list");
  const domain = sitesDomain(env);
  try {
    if (action === "list") {
      const items = (await queryDocs(env, "sites", "uid", uid, 100)).map((d) => sitePublic(env, d.id, d.data))
        .sort((a, c) => c.updatedAt - a.updatedAt);
      return json({ items, domain });
    }
    if (action === "publish") {
      if (!(await paidOrOwner(env, uid, email))) return json({ error: "Publishing a website comes with a paid plan. Start a plan to publish." }, 403);
      const a = obj(b.artifact);
      const content = str(a.content);
      if (!content.trim() || !str(a.kind)) return json({ error: "There is nothing to publish." }, 400);
      if (content.length > 380_000) return json({ error: `This is too big to publish (${Math.round(content.length / 1000)} KB, the limit is 380 KB).` }, 413);
      const chatId = chatIdOk(b.chatId) || "none";
      const artId = str(a.id).slice(0, 120);
      const mine = await queryDocs(env, "sites", "uid", uid, 100);
      const same = mine.find((d) => d.data.chatId === chatId && d.data.artId === artId);
      let slug = siteSlugClean(b.slug) || (same ? same.id : siteSlugClean(a.title) || "site");
      if (slug.length < 3) slug = `${slug}-site`;
      if (SITE_RESERVED.has(slug)) slug = `${slug}-${Math.random().toString(36).slice(2, 8)}`;
      const taken = await getDoc(env, `sites/${slug}`);
      if (taken && taken.uid !== uid) {
        if (b.slug) return json({ error: `"${slug}" is already taken. Choose another name.` }, 409);
        slug = `${slug}-${Math.random().toString(36).slice(2, 8)}`.slice(0, 40);
      }
      if (!same && mine.length >= 100) return json({ error: "You already have 100 websites. Take one offline first." }, 409);
      const now = Date.now();
      const doc = { uid, chatId, artId, kind: str(a.kind).slice(0, 40), title: str(a.title).slice(0, 200), content,
        createdAt: Number(taken?.createdAt || same?.data.createdAt) || now, updatedAt: now,
        views: Number(taken?.views || same?.data.views) || 0,
        settings: taken?.settings ?? same?.data.settings ?? { title: str(a.title).slice(0, 80), description: "", emoji: "🌐", supabaseUrl: "", supabaseKey: "", trackVisits: true, customDomain: "" } };
      await setDoc(env, `sites/${slug}`, doc);
      if (same && same.id !== slug) await deleteDocPath(env, `sites/${same.id}`);
      return json({ site: sitePublic(env, slug, doc), domain,
        note: `Saved. It opens at ${str(env.APP_PUBLIC_URL || "https://www.agenticvnus.xyz").replace(/\/+$/, "")}/site/${slug} — that link works on any host.` });
    }
    const slug = siteSlugClean(b.slug);
    if (action === "for") {
      const mine = await queryDocs(env, "sites", "uid", uid, 100);
      const hit = mine.find((d) => d.data.chatId === (chatIdOk(b.chatId) || "none") && d.data.artId === str(b.artId));
      return json({ site: hit ? sitePublic(env, hit.id, hit.data) : null, domain, pro: await paidOrOwner(env, uid, email) });
    }
    const cur = slug ? await getDoc(env, `sites/${slug}`) : null;
    if (!cur || cur.uid !== uid) return json({ error: "This website was not found." }, 404);
    if (action === "settings") return json({ site: sitePublic(env, slug, cur), domain });
    if (action === "save") {
      const s = obj(b.settings);
      const next = { ...obj(cur.settings) };
      if (typeof s.title === "string") next.title = s.title.trim().slice(0, 80);
      if (typeof s.description === "string") next.description = s.description.trim().slice(0, 200);
      if (typeof s.emoji === "string") next.emoji = Array.from(s.emoji.trim()).slice(0, 2).join("") || "🌐";
      if (typeof s.trackVisits === "boolean") next.trackVisits = s.trackVisits;
      if (typeof s.supabaseUrl === "string") {
        const u = s.supabaseUrl.trim().replace(/\/+$/, "");
        if (u && !/^https:\/\/[a-z0-9-]+\.supabase\.(co|in)$/i.test(u)) return json({ error: "The Supabase URL must look like https://xxxx.supabase.co" }, 400);
        next.supabaseUrl = u;
      }
      if (typeof s.supabaseKey === "string") {
        const k = s.supabaseKey.trim();
        if (/service_role/i.test(k)) return json({ error: "Never paste the service_role key. Use the anon / publishable key." }, 400);
        next.supabaseKey = k.slice(0, 600);
      }
      await patchDoc(env, `sites/${slug}`, { settings: next, updatedAt: Date.now() });
      return json({ site: sitePublic(env, slug, { ...cur, settings: next }) });
    }
    if (action === "unpublish") { await deleteDocPath(env, `sites/${slug}`); return json({ ok: true }); }
    if (action === "analytics") {
      const st = await getDoc(env, `siteStats/${slug}`).catch(() => null);
      const days = Math.min(30, Math.max(7, Number(b.days) || 14));
      const series = [];
      for (let i = days - 1; i >= 0; i--) {
        const day = new Date(Date.now() - i * DAY).toISOString().slice(0, 10);
        series.push({ day, views: Number(obj(st?.perDay)[day] || 0), uniques: 0 });
      }
      return json({ totals: { views: Number(cur.views) || 0, uniques: Number(st?.uniques) || 0,
          today: series[series.length - 1]?.views || 0, week: series.slice(-7).reduce((n, x) => n + x.views, 0),
          month: series.reduce((n, x) => n + x.views, 0), last: Number(st?.last) || 0, savedItems: 0 },
        series, referrers: [], devices: [], countries: [], pages: [] });
    }
    if (action.startsWith("domain-"))
      return json({ error: "Custom domains need the website host + DNS setup, so they are set up on a computer for now. Your site address above works without it." }, 400);
    return json({ error: "Unknown action." }, 400);
  } catch (e) { return json({ error: str(e?.message || "Websites failed. Try again.").slice(0, 300) }, 502); }
}
// ---- Coworker email status (Resend; DNS is Prince's setup step) ----
export function coworkerSlug(name) {
  const s = str(name).toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 28).replace(/-+$/, "");
  return s && !["admin","support","help","postmaster","abuse","noreply","no-reply","root","owner","billing","security"].includes(s) ? s : "coworker";
}
export function coworkerShortCode(uid, chatId) {
  let h = 0x811c9dc5;
  const text = `${uid}:${chatId}`;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return (h.toString(36) + "000000").slice(0, 6);
}
export const coworkerAddressFor = (name, uid, chatId, domain = "agents.agenticvnus.xyz") =>
  `${coworkerSlug(name)}.${coworkerShortCode(uid, chatId)}@${str(domain).toLowerCase().replace(/^@/, "")}`;
async function handleCoworkerEmail(env, req) {
  const { uid } = await authUid(env, req);
  const b = await readJson(req);
  const domain = str(env.RESEND_DOMAIN || "agents.agenticvnus.xyz").toLowerCase();
  const configured = Boolean(str(env.RESEND_API_KEY).trim() && str(env.RESEND_WEBHOOK_SECRET).trim());
  const chatId = chatIdOk(b.chatId);
  let address = null;
  if (chatId) {
    const chat = await getDoc(env, `users/${uid}/chats/${chatId}`);
    if (chat) {
      address = str(chat.emailAddress) || coworkerAddressFor(chat.agentName || "coworker", uid, chatId, domain);
      if (!chat.emailAddress) {
        await patchDoc(env, `users/${uid}/chats/${chatId}`, { emailAddress: address }).catch(() => {});
        await setDoc(env, `emailRoutes/${address}`, { uid, chatId, address, createdAt: Date.now(), updatedAt: Date.now() }).catch(() => {});
      }
    }
  }
  const chats = await listDocs(env, `users/${uid}/chats`, 60);
  const coworkers = chats.map((d) => d.data).filter((c) => c.kind !== "group" && c.emailAddress)
    .map((c) => ({ name: str(c.agentName || "Coworker"), address: str(c.emailAddress) }));
  const usageDoc = configured ? await getDoc(env, "ops/resendUsage").catch(() => null) : null;
  return json({ ok: true, configured, domain, address, coworkers,
    usage: usageDoc ? { dayCount: Number(usageDoc.dayCount) || 0, monthCount: Number(usageDoc.monthCount) || 0,
      warn: Number(usageDoc.dayCount) >= 80, text: `${Number(usageDoc.dayCount) || 0} of 100 emails today · ${Number(usageDoc.monthCount) || 0} of 3,000 this month.` } : null,
    ...(configured ? {} : { note: "Email is not set up yet. Owner: add the Resend DNS records for agents.agenticvnus.xyz and the RESEND_API_KEY + RESEND_WEBHOOK_SECRET secrets in Supabase, then every coworker address above starts receiving mail. Replies always need your approval." }) });
}
// ---- Account export / delete (own data only, exact phrase, plan check) ----
const EXPORT_COLLECTIONS = ["chats", "teams", "routines", "recipes", "codeProjects", "venusProjects", "agents", "brain", "skills", "runs", "vpass", "vplog", "vpay", "missions", "meetings", "decks", "pcJobs", "audit", "goals"];
export function shapeExportData(uid, collections, maxBytes = 3_500_000, now = Date.now()) {
  const names = Object.keys(collections);
  const sizes = names.map((k) => collections[k].reduce((n, d) => n + JSON.stringify(d).length, 0));
  const sum = sizes.reduce((a, b) => a + b, 0);
  const out = { format: "agenticvenus-export-v1", exportedAt: new Date(now).toISOString(), uid,
    note: "Your data as stored by AgenticVenus. Passwords, card numbers, API keys and OAuth tokens are stored encrypted and are never exported.",
    truncated: {}, data: {} };
  if (sum <= maxBytes) { for (const k of names) out.data[k] = collections[k]; return out; }
  names.forEach((k, i) => {
    const room = Math.floor(maxBytes * (sizes[i] / sum));
    const kept = []; let used = 0;
    for (const d of collections[k]) { const s = JSON.stringify(d).length; if (used + s > room && kept.length) break; kept.push(d); used += s; }
    out.data[k] = kept;
    if (kept.length < collections[k].length) out.truncated[k] = { kept: kept.length, total: collections[k].length };
  });
  return out;
}
export const deleteBlocked = (p, now = Date.now()) =>
  p && p.plan && p.plan !== "free" && p.status === "active" && Number(p.accessUntil || 0) > now && !p.cancelled
    ? "You still have a paid plan that renews. Cancel the subscription first (Settings → Plans → Manage subscription), then delete the account." : "";
async function handleAccount(env, req) {
  const { uid } = await authUid(env, req);
  const b = await readJson(req);
  try {
    if (str(b.action) === "export") {
      const collections = {};
      for (const name of EXPORT_COLLECTIONS)
        collections[name] = (await listDocs(env, `users/${uid}/${name}`, 400)).map((d) => ({ id: d.id, data: d.data }));
      const plan = await getDoc(env, `users/${uid}/billing/plan`).catch(() => null);
      if (plan) collections.billing = [{ id: "plan", data: { plan: plan.plan, status: plan.status, cancelled: plan.cancelled, renewsAt: plan.renewsAt } }];
      const profile = await getDoc(env, `users/${uid}`).catch(() => null);
      if (profile) { const { voiceSettings, voice, ...safe } = profile; collections.profile = [{ id: "profile", data: safe }]; }
      return json(shapeExportData(uid, collections));
    }
    if (str(b.action) === "delete") {
      if (str(b.confirm).trim() !== "DELETE MY ACCOUNT") return json({ error: "Type DELETE MY ACCOUNT exactly to confirm." }, 400);
      const plan = await getDoc(env, `users/${uid}/billing/plan`).catch(() => null);
      const blocked = deleteBlocked(plan);
      if (blocked) return json({ error: blocked }, 409);
      const removed = {};
      for (const col of ["fount_consent", "meetingUsers", "meetingAuto", "calendarUsers"])
        if (await deleteDocPath(env, `${col}/${uid}`)) removed[col] = 1;
      for (const col of ["billingIndex", "localDevices", "mcpTokens", "mcpCodes", "nativeAuth", "bizJobs", "teamRuns", "pushTokens", "meetings", "sites"]) {
        const docs = await queryDocs(env, col, "uid", uid, 400);
        for (const d of docs) await recursiveDelete(env, `${col}/${d.id}`);
        if (docs.length) removed[col] = docs.length;
      }
      removed.users = await recursiveDelete(env, `users/${uid}`);
      // Delete the Firebase login itself (Identity Toolkit, service-account token).
      try {
        const token = await googleToken(env);
        await fetch(`https://identitytoolkit.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/accounts:delete`,
          { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ localId: uid }) });
      } catch { /* data is gone; login removal retried by support if needed */ }
      return json({ ok: true, removed });
    }
    return json({ error: "Unknown action." }, 400);
  } catch (e) { return json({ error: str(e?.message || "Account request failed. Try again.").slice(0, 300) }, 502); }
}
// ---- Marketplace community listings ----
export function unsafeListingText(text) {
  const t = str(text);
  if (/(sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY|\b\d{13,19}\b)/.test(t))
    return "The text looks like it contains a secret (password, key or card number). Remove it and try again.";
  if (/ignore (all )?(previous|prior|above) instructions|disregard (the )?(system|previous)|you are now (a|an) /i.test(t))
    return "The text contains instruction-like text that tries to control the agent. Rewrite it and try again.";
  return null;
}
export function validateListing(raw) {
  const r = obj(raw);
  const one = (v, n) => str(v).replace(/\s+/g, " ").trim().slice(0, n);
  if (!["skill", "agent", "automation"].includes(r.kind)) return { ok: false, error: "Choose what you are sharing: a skill, an agent or an automation." };
  const name = one(r.name, 60);
  if (name.length < 3) return { ok: false, error: "Give it a name (at least 3 characters)." };
  const tagline = one(r.tagline, 160);
  if (tagline.length < 10) return { ok: false, error: "Write a one-line description (at least 10 characters)." };
  const base = { kind: r.kind, name, tagline, category: one(r.category, 24) || "Other",
    tags: Array.isArray(r.tags) ? [...new Set(r.tags.map((t) => one(t, 24).toLowerCase()).filter(Boolean))].slice(0, 6) : [] };
  if (r.kind === "skill") {
    const instructions = str(obj(r.skill).instructions).trim().slice(0, 8000);
    if (instructions.length < 40) return { ok: false, error: "A skill needs real instructions (at least 40 characters)." };
    return { ok: true, value: { ...base, skill: { name, description: tagline, instructions } } };
  }
  if (r.kind === "agent") {
    const role = one(obj(r.agent).role, 400);
    if (role.length < 20) return { ok: false, error: "Describe the agent's role (at least 20 characters)." };
    const skills = (Array.isArray(obj(r.agent).skills) ? obj(r.agent).skills : []).slice(0, 4)
      .map((s) => ({ name: one(obj(s).name, 60), description: one(obj(s).description, 160) || one(obj(s).name, 60), instructions: str(obj(s).instructions).trim().slice(0, 6000) }))
      .filter((s) => s.name.length >= 3 && s.instructions.length >= 40);
    return { ok: true, value: { ...base, agent: { role, tool: "think", skills, requires: (Array.isArray(obj(r.agent).requires) ? obj(r.agent).requires : []).filter((x) => typeof x === "string").slice(0, 4) } } };
  }
  const instructions = str(obj(r.routine).instructions).trim().slice(0, 4000);
  if (instructions.length < 20) return { ok: false, error: "An automation needs instructions (at least 20 characters)." };
  return { ok: true, value: { ...base, routine: { instructions, schedule: obj(obj(r.routine).schedule) },
    fields: Array.isArray(r.fields) ? r.fields.slice(0, 8) : [], needs: Array.isArray(r.needs) ? r.needs.slice(0, 8).map(String) : [] } };
}
const listingPublic = (id, d) => { const { ownerUid, status, reports, ...rest } = d || {}; return { id, ...rest, official: false }; };
const listingText = (l) => JSON.stringify(l || {});
async function saveSkillDoc(env, uid, chatId, skill, source) {
  const id = str(skill.name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "skill";
  const path = `users/${uid}/chats/${chatId}/skills/${id}`;
  const old = await getDoc(env, path).catch(() => null);
  await setDoc(env, path, { id, name: str(skill.name).slice(0, 80), description: str(skill.description).slice(0, 300),
    instructions: str(skill.instructions).slice(0, 20000), tags: ["marketplace"], source,
    uses: Number(old?.uses) || 0, wins: Number(old?.wins) || 0, fails: Number(old?.fails) || 0,
    version: (Number(old?.version) || 0) + 1, trial: false, disabled: false, updatedAt: Date.now() });
  return str(skill.name);
}
async function handleMarketplace(env, req) {
  const { uid } = await authUid(env, req);
  const b = await readJson(req);
  const action = str(b.action || "list");
  try {
    if (action === "list") {
      const items = (await queryDocs(env, "marketplace", "status", "live", 300))
        .map((d) => listingPublic(d.id, d.data))
        .sort((a, c) => (Number(c.installs) || 0) - (Number(a.installs) || 0) || (Number(c.createdAt) || 0) - (Number(a.createdAt) || 0));
      return json({ items });
    }
    if (action === "mine") {
      const items = (await queryDocs(env, "marketplace", "ownerUid", uid, 21))
        .map((d) => ({ ...listingPublic(d.id, d.data), status: d.data.status, reports: d.data.reports }));
      return json({ items });
    }
    if (action === "publish") {
      const v = validateListing(b.listing);
      if (!v.ok) return json({ error: v.error }, 400);
      const bad = unsafeListingText(listingText(v.value));
      if (bad) return json({ error: bad }, 422);
      const mine = await queryDocs(env, "marketplace", "ownerUid", uid, 21);
      if (mine.length >= 20) return json({ error: "You can share up to 20 listings. Remove one first." }, 409);
      const id = "c_" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
      const doc = { ...v.value, author: str(b.author).replace(/\s+/g, " ").trim().slice(0, 40) || "Community member",
        ownerUid: uid, status: "live", reports: 0, installs: 0, createdAt: Date.now() };
      await setDoc(env, `marketplace/${id}`, doc);
      return json({ ok: true, listing: listingPublic(id, doc) });
    }
    const id = str(b.id);
    // Official catalog ships inside the app: the app sends the listing itself,
    // we validate + scan it exactly like a community one (own chat only).
    if (action === "install" && !/^c_[a-z0-9]{6,30}$/.test(id) && b.listing) {
      const v = validateListing(b.listing);
      if (!v.ok) return json({ error: v.error }, 400);
      const bad0 = unsafeListingText(listingText(v.value));
      if (bad0) return json({ error: "This listing was blocked: " + bad0 }, 422);
      const chatId0 = chatIdOk(b.chatId);
      if (!chatId0) return json({ error: "Choose a chat first." }, 400);
      if (!(await getDoc(env, `users/${uid}/chats/${chatId0}`))) return json({ error: "That chat no longer exists." }, 404);
      const l0 = v.value; const names0 = [];
      if (l0.kind === "skill" && l0.skill) names0.push(await saveSkillDoc(env, uid, chatId0, l0.skill, "marketplace:" + id));
      else if (l0.kind === "agent" && l0.agent) {
        const brainPath0 = `users/${uid}/chats/${chatId0}/brain/memories`;
        const brain0 = await getDoc(env, brainPath0).catch(() => null);
        const items0 = (Array.isArray(brain0?.items) ? brain0.items : []).filter((x) => x?.kind !== "role");
        await setDoc(env, brainPath0, { items: [{ id: "role", text: str(l0.agent.role).slice(0, 400), at: Date.now(), kind: "role", weight: 3 }, ...items0] });
        for (const k of l0.agent.skills || []) names0.push(await saveSkillDoc(env, uid, chatId0, k, "marketplace:" + id));
      } else if (l0.kind === "automation" && l0.routine)
        return json({ ok: true, kind: l0.kind, needs: l0.needs ?? [], routine: { ...l0.routine, name: str(l0.name).slice(0, 80), instructions: str(l0.routine.instructions) } });
      else return json({ error: "This listing is broken." }, 422);
      return json({ ok: true, kind: l0.kind, names: names0 });
    }
    if (!/^c_[a-z0-9]{6,30}$/.test(id)) return json({ error: "This listing is not available any more." }, 404);
    const cur = await getDoc(env, `marketplace/${id}`);
    if (!cur) return json({ error: "Listing not found." }, 404);
    if (action === "remove") {
      if (cur.ownerUid !== uid) return json({ error: "You can only remove your own listings." }, 403);
      await deleteDocPath(env, `marketplace/${id}`);
      return json({ ok: true });
    }
    if (action === "report") {
      const seenDoc = await getDoc(env, `marketplace/${id}/reports/${uid}`).catch(() => null);
      if (!seenDoc) {
        await setDoc(env, `marketplace/${id}/reports/${uid}`, { at: Date.now(), reason: str(b.reason).slice(0, 200) });
        const n = (Number(cur.reports) || 0) + 1;
        await patchDoc(env, `marketplace/${id}`, { reports: n, ...(n >= 3 ? { status: "hidden" } : {}) });
      }
      return json({ ok: true });
    }
    if (action === "install") {
      if (cur.status !== "live") return json({ error: "This listing is not available any more." }, 404);
      const l = listingPublic(id, cur);
      const bad = unsafeListingText(listingText(l));
      if (bad) return json({ error: "This listing was blocked: " + bad }, 422);
      const chatId = chatIdOk(b.chatId);
      if (!chatId) return json({ error: "Choose a chat first." }, 400);
      const chat = await getDoc(env, `users/${uid}/chats/${chatId}`);
      if (!chat) return json({ error: "That chat no longer exists." }, 404);
      const source = "marketplace:" + id;
      const names = [];
      if (l.kind === "skill" && l.skill) names.push(await saveSkillDoc(env, uid, chatId, l.skill, source));
      else if (l.kind === "agent" && l.agent) {
        const brainPath = `users/${uid}/chats/${chatId}/brain/memories`;
        const brain = await getDoc(env, brainPath).catch(() => null);
        const items = (Array.isArray(brain?.items) ? brain.items : []).filter((x) => x?.kind !== "role");
        await setDoc(env, brainPath, { items: [{ id: "role", text: str(l.agent.role).slice(0, 400), at: Date.now(), kind: "role", weight: 3 }, ...items] });
        await patchDoc(env, `users/${uid}/chats/${chatId}`, { requires: Array.isArray(l.agent.requires) ? l.agent.requires : [] });
        for (const k of l.agent.skills || []) names.push(await saveSkillDoc(env, uid, chatId, k, source));
      } else if (l.kind === "automation" && l.routine) {
        await patchDoc(env, `marketplace/${id}`, { installs: (Number(cur.installs) || 0) + 1 }).catch(() => {});
        return json({ ok: true, kind: l.kind, needs: l.needs ?? [],
          routine: { ...l.routine, name: str(l.name).slice(0, 80), instructions: str(l.routine.instructions) } });
      } else return json({ error: "This listing is broken." }, 422);
      await patchDoc(env, `marketplace/${id}`, { installs: (Number(cur.installs) || 0) + 1 }).catch(() => {});
      return json({ ok: true, kind: l.kind, names });
    }
    return json({ error: "Unknown action." }, 400);
  } catch (e) { return json({ error: str(e?.message || "Marketplace request failed.").slice(0, 300) }, 502); }
}
// ---- /tools: the app agent's tool list + execution (approval enforced here) ----
const MEETING_SPECS = [
  { name: "meeting.join", source: "meeting", risk: "write", params: "url:string (Zoom/Google Meet/Teams link), title?:string", description: "Send the meeting bot into a call to listen and write notes (transcript after the call). Asks the owner for approval first." },
  { name: "meeting.status", source: "meeting", risk: "read", params: "", description: "The meetings of this owner: joining, in the call, or notes ready." },
  { name: "meeting.leave", source: "meeting", risk: "read", params: "id?:string", description: "Take the meeting bot out of the call." },
  { name: "meeting.say", source: "meeting", risk: "write", params: "text:string", description: "Post a message in the meeting chat as the bot. Asks the owner for approval first." },
];
async function handleTools(env, req) {
  const { uid, email } = await authUid(env, req);
  const b = await readJson(req);
  const chatId = chatIdOk(b.chatId);
  try {
    if (str(b.action) === "list") {
      const specs = await cxSpecs(env, uid, chatId).catch(() => [...CX_META_SPECS]);
      specs.push(...MEETING_SPECS);
      const c = chatId ? await chatConnectorsResolved(env, uid, chatId).catch(() => ({})) : {};
      if (Object.keys(c).some((k) => ["telegram", "slackbot", "email", "webhook", "whatsapp", "sms"].includes(k)))
        specs.push({ name: "notify.send", source: "channels", risk: "read", params: "text:string, channels?:string[]", description: "Message the OWNER on their connected channels (Telegram/Slack/email/webhook). Only the owner can receive it." });
      if (c.telegram) specs.push({ name: "telegram.send", source: "telegram", risk: "write", params: "text:string", description: "Send a Telegram message to the owner. Asks for approval first." });
      if (c.slackbot) specs.push({ name: "slackbot.send", source: "slackbot", risk: "write", params: "text:string, channel?:string", description: "Send a Slack message as the bot. Asks for approval first." });
      if (c.email) specs.push({ name: "email.send", source: "email", risk: "write", params: "to:string, subject:string, body:string", description: "Send an email. Asks for approval first." });
      if (c.whatsapp) specs.push({ name: "whatsapp.send", source: "whatsapp", risk: "write", params: "text:string, to?:+E164", description: "Send a WhatsApp message via the owner's Twilio. Asks for approval first." });
      if (c.sms) specs.push({ name: "sms.send", source: "sms", risk: "write", params: "text:string, to?:+E164", description: "Send an SMS via the owner's Twilio. Asks for approval first." });
      for (const server of await mcpServers(env, uid).catch(() => []))
        for (const t of await mcpListTools(env, uid, server).catch(() => [])) specs.push(mcpSpecOf(server, t));
      return json({ ok: true, specs });
    }
    if (str(b.action) === "call") {
      const name = str(b.name);
      const args = obj(b.args);
      const approved = b.approved === true, force = b.force === true;
      let r;
      if (name.startsWith("composio.") || name.startsWith("composio_")) {
        if (!str(env.COMPOSIO_API_KEY).trim()) r = { ok: false, text: cxNotSetUp };
        else r = await cxRunTool(env, uid, chatId, name, args, approved, force);
      } else if (name === "meeting.join") {
        if (approvalNeeded("write", approved, force, false))
          r = { ok: false, text: "Waiting for the user's approval.", needsApproval: { summary: `Send the meeting bot into this call?\n${str(args.url).slice(0, 300)}`, risk: "write" } };
        else { const m = await meetJoin(env, uid, email, { url: args.url, title: args.title, chatId }); r = { ok: true, risk: "write", text: `Meeting bot sent (id ${m.botId}). It is joining now; notes come after the call. Do not claim it is in the call yet.` }; }
      } else if (name === "meeting.status") {
        const mine = (await queryDocs(env, "meetings", "uid", uid, 20)).map((x) => x.data).slice(0, 6);
        const lines = [];
        for (const m of mine) { const s = await meetSync(env, m); lines.push(`${s.botId} · ${s.title || s.platform} · ${s.status}${s.note ? ` · ${s.note}` : ""}`); }
        r = { ok: true, risk: "read", text: lines.join("\n") || "No meetings yet." };
      } else if (name === "meeting.leave" || name === "meeting.say") {
        const mine = (await queryDocs(env, "meetings", "uid", uid, 20)).map((x) => x.data);
        const m = mine.find((x) => x.botId === str(args.id)) ?? mine.find((x) => ["joining", "waiting", "in_call"].includes(x.status));
        if (!m) r = { ok: false, text: "No live meeting found." };
        else if (name === "meeting.leave") {
          if (m.baasBotId) await baasApi(env, "POST", `/v2/bots/${encodeURIComponent(m.baasBotId)}/leave`, {});
          await patchDoc(env, `meetings/${m.botId}`, { status: "ended", endedAt: Date.now(), updatedAt: Date.now() });
          r = { ok: true, risk: "read", text: "The meeting bot left the call." };
        } else if (approvalNeeded("write", approved, force, false))
          r = { ok: false, text: "Waiting for the user's approval.", needsApproval: { summary: `Post in the meeting chat as the bot?\n${str(args.text).slice(0, 500)}`, risk: "write" } };
        else { await baasApi(env, "POST", `/v2/bots/${encodeURIComponent(m.baasBotId)}/send-chat-message`, { message: str(args.text).slice(0, 4096) }); r = { ok: true, risk: "write", text: "Posted in the meeting chat as the bot." }; }
      } else if (name === "notify.send") {
        const out = await channelNotify(env, uid, chatId, str(args.text).slice(0, 6000), Array.isArray(args.channels) ? args.channels.map(String) : undefined);
        r = out.sent.length ? { ok: true, risk: "read", text: `Sent via ${out.sent.join(", ")}.${out.failed.length ? ` Failed: ${out.failed.join("; ")}` : ""}` }
          : { ok: false, text: out.failed.join("; ") || "No messaging channel is connected for this chat." };
      } else if (["telegram.send", "slackbot.send", "email.send", "whatsapp.send", "sms.send"].includes(name)) {
        const kind = name.split(".")[0];
        const c = await chatConnectorsResolved(env, uid, chatId).catch(() => ({}));
        const auto = c[`auto:${kind}`] === "1";
        if (approvalNeeded("write", approved, force, auto))
          r = { ok: false, text: "Waiting for the user's approval.", needsApproval: { summary: `${name}\n${redactArgs(args)}`, risk: "write" } };
        else {
          const text = str(args.body ?? args.text).slice(0, 6000);
          const msg = await channelSend(env, uid, chatId, kind, text, { to: str(args.to), subject: str(args.subject), channel: str(args.channel) });
          await cxAudit(env, uid, chatId, `channel.send ${kind}`);
          r = { ok: true, risk: "write", text: msg };
        }
      } else if (name.startsWith("mcp_")) {
        const dot = name.indexOf(".");
        const server = (await mcpServers(env, uid)).find((s) => `mcp_${s.name}` === name.slice(0, dot));
        r = server ? await mcpCallTool(env, uid, server, name.slice(dot + 1), args, approved, force, chatId)
          : { ok: false, text: "That MCP server is not connected." };
      } else r = { ok: false, text: `Unknown tool "${name}". Use composio.search to find connected-app tools.` };
      return json({ ok: Boolean(r.ok), text: str(r.text).slice(0, 12000), ...(r.needsApproval ? { needsApproval: r.needsApproval } : {}), flagged: [] });
    }
    return json({ error: "Unknown action." }, 400);
  } catch (e) { return json({ ok: false, text: str(e?.message || "Tool failed. Try again.").slice(0, 400), flagged: [] }, 200); }
}


// ---- /media: signed download link for the owner's own file (app path) ----
// Same private Supabase bucket as lib/supabase-server.ts (venus-videos);
// SUPABASE_URL + service key are injected by Supabase itself. The path must
// start with the signed-in user's uid — never another user's file.
export function mediaPathOk(uid, path) {
  const p = str(path);
  return Boolean(uid) && p.startsWith(uid + "/") && !p.includes("..") && p.length <= 500;
}
async function handleMedia(env, req) {
  const { uid } = await verifyFirebaseToken(env, str(req.headers.get("authorization")).replace(/^Bearer\s+/i, ""));
  const b = await req.json().catch(() => ({}));
  if (str(b.action) !== "url") return json({ error: "Unknown action." }, 400);
  const path = str(b.path);
  if (!mediaPathOk(uid, path)) return json({ error: "Not your file." }, 403);
  const base = str(env.SUPABASE_URL).replace(/\/+$/, "");
  const key = str(env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SECRET_KEY);
  if (!base || !key) return json({ error: "File links are not set up yet." }, 503);
  const encPath = path.split("/").map(encodeURIComponent).join("/");
  const r = await fetch(`${base}/storage/v1/object/sign/venus-videos/${encPath}`, {
    method: "POST",
    headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ expiresIn: 6 * 3600 }),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.signedURL) return json({ error: "Could not open the file." }, 502);
  let url = base + "/storage/v1" + d.signedURL;
  if (b.download) url += (url.includes("?") ? "&" : "?") + "download=" + encodeURIComponent(str(b.download));
  return json({ url });
}

// ---- Supabase entry ----
// Free projects pause after ~7 days of low DATABASE activity, so every call
// (throttled to once per 30 min per warm instance) upserts one tiny row in
// the postman_activity table. That is real database activity from the app
// itself; a few calls a day keeps the project awake. If the table is not
// created yet this quietly does nothing and never breaks a request.
let lastActivityAt = 0;
export async function touchActivity(env, now = Date.now()) {
  if (now - lastActivityAt < 30 * 60_000) return false;
  const base = str(env.SUPABASE_URL).replace(/\/+$/, "");
  const key = str(env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SECRET_KEY);
  if (!base || !key) return false;
  lastActivityAt = now;
  try {
    const r = await fetch(`${base}/rest/v1/postman_activity?on_conflict=id`, {
      method: "POST",
      headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json",
                 Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({ id: 1, last_seen: new Date(now).toISOString() }),
    });
    return r.ok;
  } catch { return false; }
}

// ---- Part 3 (26 Dec 2026): voice / proactive / brief / routines / memory /
// big files / plan engine + the remaining app routes. Same rules as above:
// owner keys stay in Supabase secrets, the user's AI key NEVER comes here
// (chat/voice model calls go direct from the app with the user's own key),
// no fake success: anything that cannot really run says so in plain English.
export const PLAN_UPLOAD_MB = { free: 10, pro: 25, plus: 50, max: 100 };
export const uploadLimitMB = (plan) => PLAN_UPLOAD_MB[plan] ?? 10;
export const PLAN_ENGINE_GATE = "Beta: connect works, but a real Claude Pro / ChatGPT Plus live test is still pending. Do not call it live yet.";
const sha256hex = async (s) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(str(s))))]
  .map((b) => b.toString(16).padStart(2, "0")).join("");
const randTok = (prefix, n = 32) => prefix + b64url(crypto.getRandomValues(new Uint8Array(n)));
const clipS = (v, n) => str(v).replace(/\s+/g, " ").trim().slice(0, n);
const errJson = (m, s = 400) => json({ ok: false, error: clipS(m, 300) || "Something went wrong." }, s);
async function planOf(env, uid, email, emailAny) {
  if (await isOwnerAccess(env, email, emailAny)) return { plan: "max", owner: true, trialing: false };
  const cur = await getDoc(env, `users/${uid}/billing/plan`).catch(() => null);
  return { plan: effectivePlan(cur, Date.now()), owner: false,
    trialing: Boolean(cur?.trialing) && Number(cur?.trialEndsAt || 0) > Date.now() };
}
async function requirePaid(env, uid, email) {
  const p = await planOf(env, uid, email);
  if (p.plan === "free") throw Object.assign(new Error("This needs a paid plan or trial. Start a plan in Settings, then try again."), { status: 403 });
  return p;
}
// FCM push (phone notification). Service-account JWT with the messaging scope;
// the same Firebase service account already in postman secrets.
const gTokCache = {};
async function googleTokenScope(env, scope) {
  const hit = gTokCache[scope];
  if (hit && hit.exp > Date.now() + 60_000) return hit.token;
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(enc.encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const body = b64url(enc.encode(JSON.stringify({ iss: env.FIREBASE_CLIENT_EMAIL, scope,
    aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 })));
  const sig = await signRs256(env, `${head}.${body}`);
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${head}.${body}.${sig}` });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error("Push is not set up yet.");
  gTokCache[scope] = { token: j.access_token, exp: Date.now() + Number(j.expires_in || 3600) * 1000 };
  return j.access_token;
}

// ---- Web Push sender (iPhone/iPad home-screen PWA + desktop browsers) ----
// This is what makes notifications work on an iPhone with no Mac and no
// App Store build: the installed PWA subscribes (public/sw.js shows the
// notification), the subscription is saved by /web-push below, and this
// postman signs + encrypts the push itself (RFC 8292 VAPID + RFC 8291
// aes128gcm, WebCrypto only — Deno and Node both run it). No website
// server is involved in sending any more.
//
// VAPID keys provision themselves: env VAPID_PUBLIC_KEY/VAPID_PRIVATE_KEY
// win when set; otherwise the pair is generated once and stored in
// Firestore ops/vapid (firestore.rules denies every client read/write
// there; only this service account touches it, and the private key is
// never sent to a client or logged). Same doc shape the website server
// used, so existing subscriptions keep working.
export const b64urlBytes = (v) => {
  const t = str(v).replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(t + "=".repeat((4 - (t.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
};
const vapidShapeOk = (pub, priv) => {
  try {
    const p = b64urlBytes(pub), k = b64urlBytes(priv);
    return p.length === 65 && p[0] === 4 && k.length === 32;
  } catch { return false; }
};
export async function generateVapidKeysWeb() {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  return { publicKey: b64url(raw), privateKey: str(jwk.d) };
}
let vapidCache = null;
export async function vapidKeys(env) {
  const ep = str(env.VAPID_PUBLIC_KEY).trim(), ek = str(env.VAPID_PRIVATE_KEY).trim();
  if (ep && ek && vapidShapeOk(ep, ek)) return { publicKey: ep, privateKey: ek };
  if (vapidCache) return vapidCache;
  const stored = await getDoc(env, "ops/vapid").catch(() => null);
  if (stored && vapidShapeOk(stored.publicKey, stored.privateKey)) {
    vapidCache = { publicKey: str(stored.publicKey), privateKey: str(stored.privateKey) };
    return vapidCache;
  }
  const fresh = await generateVapidKeysWeb();
  // createDoc 409s if another instance minted first: re-read and use the
  // stored pair either way, so subscriptions are never orphaned by a race.
  await createDoc(env, "ops", "vapid", { ...fresh, createdAt: Date.now() }).catch(() => null);
  const after = await getDoc(env, "ops/vapid").catch(() => null);
  vapidCache = after && vapidShapeOk(after.publicKey, after.privateKey)
    ? { publicKey: str(after.publicKey), privateKey: str(after.privateKey) }
    : fresh;
  return vapidCache;
}
export async function vapidJwt(endpoint, keys, subject) {
  const pub = b64urlBytes(keys.publicKey);
  const key = await crypto.subtle.importKey("jwk",
    { kty: "EC", crv: "P-256", d: keys.privateKey, x: b64url(pub.slice(1, 33)), y: b64url(pub.slice(33, 65)) },
    { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const head = b64url(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const body = b64url(enc.encode(JSON.stringify({
    aud: new URL(endpoint).origin,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: subject || "mailto:support@agenticvnus.xyz",
  })));
  const sig = b64url(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(`${head}.${body}`)));
  return `${head}.${body}.${sig}`;
}
const hkdf = async (ikm, salt, info, bytes) => new Uint8Array(await crypto.subtle.deriveBits(
  { name: "HKDF", hash: "SHA-256", salt, info },
  await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]), bytes * 8));
/** RFC 8291 aes128gcm body for one subscription. Exported for tests. */
export async function webPushEncrypt(sub, plaintext) {
  const uaPublic = b64urlBytes(sub.keys.p256dh);
  const authSecret = b64urlBytes(sub.keys.auth);
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const secret = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, pair.privateKey, 256));
  const keyInfo = new Uint8Array([...enc.encode("WebPush: info\0"), ...uaPublic, ...asPublic]);
  const ikm = await hkdf(secret, authSecret, keyInfo, 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(ikm, salt, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(ikm, salt, enc.encode("Content-Encoding: nonce\0"), 12);
  const aes = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const padded = new Uint8Array([...enc.encode(plaintext), 2]); // final-record delimiter
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aes, padded));
  const head = new Uint8Array(16 + 4 + 1 + asPublic.length);
  head.set(salt, 0);
  new DataView(head.buffer).setUint32(16, 4096);
  head[20] = asPublic.length;
  head.set(asPublic, 21);
  return new Uint8Array([...head, ...cipher]);
}
/** Sends one push; returns the push service status (404/410 = dead sub). */
export async function sendWebPush(env, sub, payload) {
  const keys = await vapidKeys(env);
  const jwt = await vapidJwt(sub.endpoint, keys, str(env.VAPID_SUBJECT).trim() || undefined);
  const body = await webPushEncrypt(sub, JSON.stringify(payload));
  const r = await fetch(sub.endpoint, {
    method: "POST",
    headers: {
      Authorization: `vapid t=${jwt}, k=${keys.publicKey}`,
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      TTL: "86400",
      Urgency: "normal",
    },
    body,
  });
  return r.status;
}
/** Push to every installed-PWA/browser subscription of the user. */
async function pushToWeb(env, uid, title, bodyText, url = "/dashboard") {
  try {
    const subs = await listDocs(env, `users/${uid}/webPush`, 10);
    let sent = 0;
    for (const d of subs.slice(0, 5)) {
      const sub = { endpoint: str(d.data.endpoint), keys: obj(d.data.keys) };
      if (!sub.endpoint.startsWith("https://") || !sub.keys.p256dh || !sub.keys.auth) continue;
      const status = await sendWebPush(env, sub,
        { title: clipS(title, 80), body: clipS(bodyText, 240), url }).catch(() => 0);
      if (status >= 200 && status < 300) sent++;
      else if (status === 404 || status === 410) await deleteDocPath(env, `users/${uid}/webPush/${d.id}`).catch(() => {});
    }
    return sent;
  } catch { return 0; }
}
async function pushToPhones(env, uid, title, bodyText, url = "/dashboard", channel = "venus_alerts") {
  // Both channels, always: FCM for the Android app, Web Push for the
  // installed iPhone/iPad PWA and desktop browsers. Either one missing
  // (no devices, no subscriptions) never blocks the other.
  let sent = 0;
  try {
    const devices = await listDocs(env, `users/${uid}/devices`, 10);
    const tokens = devices.map((d) => str(d.data.token)).filter((t) => t.length >= 40);
    if (tokens.length) {
      const tok = await googleTokenScope(env, "https://www.googleapis.com/auth/firebase.messaging");
      for (const token of tokens.slice(0, 5)) {
        const r = await fetch(`https://fcm.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/messages:send`, {
          method: "POST", headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json" },
          body: JSON.stringify({ message: { token,
            notification: { title: clipS(title, 80), body: clipS(bodyText, 240) },
            data: { url }, android: { priority: "high", notification: { channel_id: channel } } } }) });
        if (r.ok) sent++;
      }
    }
  } catch { /* web push below still runs */ }
  sent += await pushToWeb(env, uid, title, bodyText, url);
  return sent;
}
// ---- /voice: the call itself runs in the app (mic + user's own key / device
// speech). Postman only records the finished call + says the honest mode. ----
export function voiceModeNote() {
  return { mode: "app-direct",
    note: "Voice runs in the app: phone mic, your own AI key for hearing/speaking when you have an OpenAI key, otherwise the phone's own speech. No server call is faked." };
}
async function handleVoice(env, req) {
  const { uid, email } = await authUid(env, req);
  const b = await readJson(req);
  if (str(b.action) === "status" || !b.action) {
    const p = await planOf(env, uid, email);
    return json({ ok: true, ...voiceModeNote(), plan: p.plan, canUse: p.plan !== "free" });
  }
  if (b.end === true || str(b.action) === "end") {
    const transcript = (Array.isArray(b.transcript) ? b.transcript : [])
      .filter((t) => t && typeof t.text === "string" && (t.role === "user" || t.role === "assistant"))
      .slice(-60).map((t) => ({ role: t.role, text: str(t.text).slice(0, 600), at: Number(t.at) || Date.now() }));
    if (transcript.length >= 2) {
      const id = randTok("vc", 12).replace(/[^A-Za-z0-9]/g, "");
      await setDoc(env, `users/${uid}/voiceCalls/${id}`, {
        direction: "app", to: "you (in-app)", status: "completed", chatId: chatIdOk(b.chatId),
        createdAt: Date.now(), updatedAt: Date.now(),
        durationSeconds: Math.min(14_400, Math.max(0, Number(b.seconds) || 0)), transcript,
        followUps: (Array.isArray(b.followUps) ? b.followUps : []).slice(0, 10).map((x) => str(x).slice(0, 600)) });
      const chatId = chatIdOk(b.chatId);
      if (chatId) await appendChatMessage(env, uid, chatId,
        `📞 Voice call finished (${Math.round((Number(b.seconds) || 0) / 60)} min). ` +
        transcript.filter((t) => t.role === "assistant").slice(-2).map((t) => t.text).join(" ").slice(0, 600)).catch(() => {});
    }
    return json({ ok: true });
  }
  return errJson("Voice turns run in the app with your own key. Update the app, then tap the call button.");
}
// ---- /proactive + /watchers: proposals, settings, scan, decide ----
// Scan sources that really work from here: failed routines, due routines,
// pending meeting notes, and connected Gmail/Calendar/GitHub through Composio
// when those apps are connected. Background scanning while the app is closed
// needs a scheduler ticking this route; app-open scan is real today.
const WATCH_DEFAULTS = { enabled: false, sources: ["gmail", "calendar", "github", "routine", "meeting"],
  quietStart: 22, quietEnd: 8, tzOffsetMin: 330, dailyCap: 5, leadHours: 48 };
function cleanWatchSettings(raw, base = WATCH_DEFAULTS) {
  const r = obj(raw), out = { ...base };
  if (typeof r.enabled === "boolean") out.enabled = r.enabled;
  if (Array.isArray(r.sources)) out.sources = r.sources.map(str).filter((s) => WATCH_DEFAULTS.sources.includes(s));
  for (const k of ["quietStart", "quietEnd"]) if (Number.isFinite(Number(r[k]))) out[k] = Math.min(23, Math.max(0, Math.round(Number(r[k]))));
  if (Number.isFinite(Number(r.tzOffsetMin))) out.tzOffsetMin = Math.min(840, Math.max(-720, Math.round(Number(r.tzOffsetMin))));
  if (Number.isFinite(Number(r.dailyCap))) out.dailyCap = Math.min(20, Math.max(1, Math.round(Number(r.dailyCap))));
  if (Number.isFinite(Number(r.leadHours))) out.leadHours = Math.min(168, Math.max(1, Math.round(Number(r.leadHours))));
  return out;
}
export async function proposalIdFor(source, ref) { return "p" + (await sha256hex(source + ":" + ref)).slice(0, 7); }
async function watchSettings(env, uid) {
  const d = await getDoc(env, `users/${uid}/watchers/settings`).catch(() => null);
  return { ...cleanWatchSettings(d ?? {}), ...(d?.lastRunAt ? { lastRunAt: d.lastRunAt } : {}) };
}
async function listProposals(env, uid, limit = 30) {
  const all = await listDocs(env, `users/${uid}/proposals`, 200);
  return all.map((d) => ({ id: d.id, ...d.data }))
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, Math.max(limit, 30));
}
async function addProposalDoc(env, uid, chatId, p) {
  const existing = await getDoc(env, `users/${uid}/proposals/${p.id}`).catch(() => null);
  if (existing) return false; // a No stays final, never resurrect
  await setDoc(env, `users/${uid}/proposals/${p.id}`, { ...p, chatId, sentAt: Date.now() });
  return true;
}
async function scanSignals(env, uid, s) {
  const now = Date.now(), signals = [];
  if (s.sources.includes("routine")) {
    for (const d of await listDocs(env, `users/${uid}/routines`, 60)) {
      const r = d.data;
      if (r.enabled && /error|fail/i.test(str(r.lastStatus)) && Number(r.lastRunAt || 0) > now - DAY)
        signals.push({ source: "routine", ref: `${d.id}:${r.lastRunAt}`, title: `Routine failed: ${clipS(r.name, 60)}`,
          why: clipS(r.lastResult || r.lastStatus, 220), goal: `Look at why the routine "${clipS(r.name, 60)}" failed and prepare a fix. Do not send anything without approval.`, urgency: "soon" });
      else if (r.enabled && Number(r.nextRunAt || 0) > 0 && Number(r.nextRunAt) < now - 3600_000)
        signals.push({ source: "routine", ref: `${d.id}:overdue:${r.nextRunAt}`, title: `Routine is overdue: ${clipS(r.name, 60)}`,
          why: "Its time passed and it has not run. Open the app or say yes and I will prepare it now.",
          goal: `Run the overdue routine "${clipS(r.name, 60)}" instructions: ${clipS(r.instructions, 500)}`, urgency: "soon" });
    }
  }
  if (s.sources.includes("meeting")) {
    for (const d of (await queryDocs(env, "meetings", "uid", uid, 20).catch(() => []))) {
      const m = d.data;
      if (m.status === "done" && m.notes?.summary && Number(m.updatedAt || 0) > now - 2 * DAY)
        signals.push({ source: "meeting", ref: str(m.botId || d.id), title: `Meeting notes ready: ${clipS(m.title || "meeting", 60)}`,
          why: clipS(m.notes.summary, 220), goal: `Turn these meeting notes into clear next steps and draft any follow-ups (drafts only): ${clipS(m.notes.summary, 800)}`, urgency: "later" });
    }
  }
  // Connected apps through Composio (read-only searches; approval still gates writes)
  if (str(env.COMPOSIO_API_KEY).trim()) {
    const tryTool = async (query, args) => {
      try {
        const found = await cxRunTool(env, uid, "", "composio.search", { query }, true, false);
        const slug = str(found?.text).match(/\b[A-Z][A-Z0-9_]{6,60}\b/)?.[0];
        if (!slug) return "";
        const r = await cxRunTool(env, uid, "", "composio.run", { tool: slug, args }, true, false);
        return r?.ok ? str(r.text).slice(0, 4000) : "";
      } catch { return ""; }
    };
    if (s.sources.includes("gmail")) {
      const text = await tryTool("search unread gmail messages", { query: "is:unread newer_than:3d -category:promotions", max_results: 10 });
      for (const line of text.split("\n").filter((l) => /subject|from/i.test(l)).slice(0, 5))
        signals.push({ source: "gmail", ref: await sha256hex(line).then((h) => h.slice(0, 16)),
          title: "Unread mail may need a reply", why: clipS(line, 220),
          goal: `Read this unread mail and draft a reply (draft only, do not send): ${clipS(line, 300)}`, urgency: "soon" });
    }
    if (s.sources.includes("calendar")) {
      const text = await tryTool("list upcoming calendar events", { max_results: 10 });
      for (const line of text.split("\n").filter((l) => /\d{4}-\d{2}-\d{2}|tomorrow|today/i.test(l)).slice(0, 5))
        signals.push({ source: "calendar", ref: await sha256hex(line).then((h) => h.slice(0, 16)),
          title: "Upcoming calendar event", why: clipS(line, 220),
          goal: `Prepare a short brief for this upcoming event: ${clipS(line, 300)}`, urgency: "soon" });
    }
    if (s.sources.includes("github")) {
      const text = await tryTool("search github pull requests review requested", { query: "is:open is:pr review-requested:@me" });
      for (const line of text.split("\n").filter((l) => /pull|#\d+/i.test(l)).slice(0, 5))
        signals.push({ source: "github", ref: await sha256hex(line).then((h) => h.slice(0, 16)),
          title: "GitHub review waiting", why: clipS(line, 220),
          goal: `Summarise this pull request and prepare review notes (do not post): ${clipS(line, 300)}`, urgency: "later" });
    }
  }
  return signals;
}
async function runScan(env, uid, email, force) {
  const p = await planOf(env, uid, email);
  if (p.plan === "free") return { found: 0, sent: 0, note: "Proactive scanning needs a paid plan or trial." };
  const s = await watchSettings(env, uid);
  if (!s.enabled && !force) return { found: 0, sent: 0 };
  const hour = new Date(Date.now() + s.tzOffsetMin * 60_000).getUTCHours();
  const quiet = s.quietStart <= s.quietEnd ? (hour >= s.quietStart && hour < s.quietEnd) : (hour >= s.quietStart || hour < s.quietEnd);
  if (quiet && !force) return { found: 0, sent: 0, note: "Quiet hours." };
  const chats = await listDocs(env, `users/${uid}/chats`, 20);
  const chatId = str((chats.find((c) => c.data.main) ?? chats[0])?.id);
  const signals = await scanSignals(env, uid, s);
  const today = (await listProposals(env, uid, 100)).filter((x) => Number(x.sentAt || 0) > Date.now() - DAY).length;
  let sent = 0;
  for (const sig of signals) {
    if (today + sent >= s.dailyCap) break;
    const id = await proposalIdFor(sig.source, sig.ref);
    const added = await addProposalDoc(env, uid, chatId, { id, source: sig.source, title: sig.title, why: sig.why,
      goal: sig.goal, urgency: sig.urgency, status: "pending", createdAt: Date.now(), score: sig.urgency === "now" ? 90 : sig.urgency === "soon" ? 70 : 40 });
    if (added) { sent++; await pushToPhones(env, uid, "Your teammate noticed work", sig.title, "/dashboard", "venus_proactive"); }
  }
  await patchDoc(env, `users/${uid}/watchers/settings`, { lastRunAt: Date.now() }).catch(() => {});
  return { found: signals.length, sent };
}
async function handleProactive(env, req) {
  const { uid, email } = await authUid(env, req);
  const b = await readJson(req), action = str(b.action || "get");
  if (Number.isFinite(Number(b.tzOffsetMin)) && action !== "set_settings") {
    const cur = await watchSettings(env, uid);
    if (cur.tzOffsetMin !== Math.round(Number(b.tzOffsetMin)))
      await patchDoc(env, `users/${uid}/watchers/settings`, { tzOffsetMin: Math.round(Number(b.tzOffsetMin)) }).catch(() => {});
  }
  if (action === "get") return json({ ok: true, settings: await watchSettings(env, uid), proposals: await listProposals(env, uid, 30) });
  if (action === "set_settings") {
    const next = cleanWatchSettings(b.settings, await watchSettings(env, uid));
    await setDoc(env, `users/${uid}/watchers/settings`, next);
    await setDoc(env, `watcherUsers/${uid}`, { enabled: next.enabled, updatedAt: Date.now() }).catch(() => {});
    return json({ ok: true, settings: next });
  }
  if (action === "scan") return json({ ok: true, ...(await runScan(env, uid, email, true)) });
  if (action === "connected") {
    const tool = clipS(b.tool, 40);
    const chats = await listDocs(env, `users/${uid}/chats`, 5);
    const chatId = str((chats.find((c) => c.data.main) ?? chats[0])?.id);
    if (tool && chatId) {
      const id = await proposalIdFor("connected", tool + ":" + new Date().toISOString().slice(0, 10));
      await addProposalDoc(env, uid, chatId, { id, source: "connected", title: `${tool} is connected`,
        why: "Want me to look through it and prepare anything that needs attention?",
        goal: `Look through the newly connected ${tool} app and prepare anything that needs attention. Drafts only.`,
        urgency: "later", status: "pending", createdAt: Date.now(), score: 50 });
    }
    return json({ ok: true });
  }
  if (action === "decide") {
    const id = str(b.id);
    if (!/^p[0-9a-f]{7}$/.test(id)) return errJson("A valid proposal id is required.");
    const p = await getDoc(env, `users/${uid}/proposals/${id}`);
    if (!p) return json({ ok: false, message: "I could not find that proposal (it may be too old)." });
    if (p.status !== "pending") return json({ ok: false, message: `That proposal is already ${p.status}.` });
    const approve = b.approve === true;
    await patchDoc(env, `users/${uid}/proposals/${id}`, { status: approve ? "approved" : "dismissed", decidedAt: Date.now(), decidedBy: "owner" });
    if (!approve) return json({ ok: true, message: "Okay, skipped. I will not suggest this again." });
    const opt = await alwaysOnOptin(env, uid).catch(() => ({ enabled: false }));
    if (opt.enabled) {
      try {
        const { jobId } = await createAlwaysOnJob(env, uid, email, { kind: "proactive",
          title: clipS(p.title, 120), goal: str(p.goal), chatId: str(p.chatId), allowWrites: false });
        await patchDoc(env, `users/${uid}/proposals/${id}`, { jobId }).catch(() => {});
        return json({ ok: true, message: "Started in the background. You can close the app — the result comes to this chat with a notification.", jobId });
      } catch { /* fall through to app mission */ }
    }
    const missionId = await startMissionDoc(env, uid, { chatId: str(p.chatId), goal: str(p.goal), allowWrites: false, maxSteps: 40 });
    await patchDoc(env, `users/${uid}/proposals/${id}`, { missionId }).catch(() => {});
    return json({ ok: true, message: "Started. I am preparing it now; the result comes to this chat. Open the app to watch it run.", missionId });
  }
  return errJson("Unknown action.");
}
// ---- missions (shared by proactive decide + /missions) ----
// A mission is a durable goal doc. It runs in the app (user's own key) when
// the app is open; postman never runs the model. Status is honest.
async function startMissionDoc(env, uid, o) {
  const id = randTok("", 12).replace(/[^A-Za-z0-9]/g, "").slice(0, 20) || String(Date.now());
  await setDoc(env, `users/${uid}/missions/${id}`, {
    goal: clipS(o.goal, 2000), chatId: chatIdOk(o.chatId), status: "running", steps: 0,
    maxSteps: Math.min(200, Math.max(1, Number(o.maxSteps) || 40)), calls: 0,
    maxCalls: Math.max(0, Number(o.maxCalls) || 0), allowWrites: o.allowWrites === true,
    notify: Array.isArray(o.notify) ? o.notify.map(str).slice(0, 6) : [], notes: [], log: [],
    result: "", pending: null, createdAt: Date.now(), updatedAt: Date.now(), runner: "app" });
  await pushToPhones(env, uid, "Mission started", clipS(o.goal, 140), "/dashboard", "venus_alerts");
  return id;
}
// ---- /brief: morning brief from real stored data, on app open / Send now ----
// No model here (user key stays in app): the brief is composed from routines,
// proposals, missions and meetings that really exist. Connected-app digest
// joins when Composio apps are connected (same scan signals).
export function briefTextFrom(parts, dateLabel) {
  const lines = [`☀️ Daily brief — ${dateLabel}`];
  const add = (title, items) => { if (items.length) lines.push("", title, ...items.slice(0, 5).map((x) => `• ${x}`)); };
  add("Needs you first:", parts.actions);
  add("Routines:", parts.routines);
  add("Meetings:", parts.meetings);
  add("Running work:", parts.missions);
  if (lines.length === 1) lines.push("", "Nothing needs you right now. Your routines and connected apps are quiet.");
  lines.push("", "Open AgenticVenus to act on any of this. Nothing sends without your approval.");
  return lines.join("\n");
}
async function briefTextFor(env, uid, tz) {
  const proposals = (await listProposals(env, uid, 30)).filter((x) => x.status === "pending");
  const routines = await listDocs(env, `users/${uid}/routines`, 40);
  const missions = (await listDocs(env, `users/${uid}/missions`, 20)).filter((d) => d.data.status === "running");
  const jobs = (await listDocs(env, `users/${uid}/alwaysJobs`, 20).catch(() => []))
    .filter((d) => ["queued", "running", "waiting_approval", "waiting_you"].includes(str(d.data.status)));
  const meetings = (await queryDocs(env, "meetings", "uid", uid, 10).catch(() => []))
    .filter((d) => ["joining", "waiting", "in_call", "done"].includes(str(d.data.status)));
  return briefTextFrom({
    actions: proposals.map((x) => clipS(x.title, 120)),
    routines: routines.filter((d) => d.data.enabled).map((d) =>
      /error|fail/i.test(str(d.data.lastStatus)) ? `${clipS(d.data.name, 60)} failed last time`
      : `${clipS(d.data.name, 60)} — next ${new Date(Number(d.data.nextRunAt || 0)).toLocaleString("en-IN", { timeZone: tz })}`),
    meetings: meetings.map((d) => `${clipS(d.data.title || d.data.platform || "Meeting", 60)} (${str(d.data.status).replace("_", " ")})`),
    missions: [...jobs.map((d) => clipS(d.data.title, 120)), ...missions.map((d) => clipS(d.data.goal, 120))],
  }, new Date().toLocaleDateString("en-IN", { timeZone: tz, weekday: "long", day: "numeric", month: "long" }));
}
async function handleBrief(env, req) {
  const { uid, email } = await authUid(env, req);
  const b = await readJson(req), action = str(b.action || "sync");
  const cur = (await getDoc(env, `users/${uid}/brief/settings`).catch(() => null)) ?? {};
  const settings = { enabled: cur.enabled === true, hour: Math.min(23, Math.max(0, Number(cur.hour ?? 8))),
    minute: Math.min(59, Math.max(0, Number(cur.minute ?? 0))),
    tz: clipS(b.tz || cur.tz || "Asia/Kolkata", 60) || "Asia/Kolkata" };
  if (action === "save") {
    if (typeof b.enabled === "boolean") settings.enabled = b.enabled;
    if (Number.isFinite(Number(b.hour))) settings.hour = Math.min(23, Math.max(0, Math.round(Number(b.hour))));
    if (Number.isFinite(Number(b.minute))) settings.minute = Math.min(59, Math.max(0, Math.round(Number(b.minute))));
    await setDoc(env, `users/${uid}/brief/settings`, { ...settings, updatedAt: Date.now() });
    await setDoc(env, `briefUsers/${uid}`, { enabled: settings.enabled, updatedAt: Date.now() }).catch(() => {});
  }
  const briefs = await listDocs(env, `users/${uid}/briefs`, 10);
  const latest = briefs.map((d) => d.data).sort((x, y) => (y.at || 0) - (x.at || 0))[0] ?? null;
  const todayKey = new Date().toISOString().slice(0, 10);
  const dueToday = settings.enabled && (!latest || new Date(latest.at).toISOString().slice(0, 10) !== todayKey);
  if (action === "now" || (action === "sync" && dueToday)) {
    const p = await planOf(env, uid, email);
    if (p.plan === "free" && action === "now") return errJson("The daily brief needs a paid plan or trial.", 403);
    if (p.plan !== "free") {
      const text = await briefTextFor(env, uid, settings.tz);
      await setDoc(env, `users/${uid}/briefs/${todayKey}`, { text, at: Date.now(), mode: "app" });
      await patchDoc(env, `users/${uid}/brief/settings`, { lastDay: todayKey, lastAt: Date.now(), lastResult: "sent (app)" }).catch(() => {});
      if (action === "now") await pushToPhones(env, uid, "☀️ Daily brief", "Your brief is ready in the Inbox.", "/dashboard?inbox=1", "venus_proactive");
      return json({ ok: true, settings, brief: { text, at: Date.now() }, suggestions: [] });
    }
  }
  return json({ ok: true, settings, brief: latest ? { text: str(latest.text), at: Number(latest.at || 0) } : null, suggestions: [] });
}
// ---- routines: manage / wake / exact phone alarm / webhook ----
// Exact time on Android: the phone's alarm plugin is configured with the
// postman address (real https), arms an alarm-clock alarm per routine, and at
// the exact second calls /api/device/run here. Postman claims the run and
// pushes the phone; the agent work itself runs in the app with the user's
// key when the app opens (tap the notification). PC app open = due run timer.
export function nextCronSimple(expr, tzOffsetMin, after = Date.now()) {
  const p = str(expr).trim().split(/\s+/);
  if (p.length !== 5) return null;
  const field = (f, lo, hi) => {
    if (f === "*") return null;
    const out = new Set();
    for (const part of f.split(",")) {
      const step = part.includes("/") ? Number(part.split("/")[1]) : 1;
      const range = part.split("/")[0];
      const [a, b] = range === "*" ? [lo, hi] : range.includes("-") ? range.split("-").map(Number) : [Number(range), Number(range)];
      if (!Number.isFinite(a) || !Number.isFinite(b) || step < 1) return undefined;
      for (let v = a; v <= b; v += step) if (v >= lo && v <= hi) out.add(v);
    }
    return out;
  };
  const mins = field(p[0], 0, 59), hrs = field(p[1], 0, 23), dom = field(p[2], 1, 31),
    mon = field(p[3], 1, 12), dow = field(p[4], 0, 7);
  if ([mins, hrs, dom, mon, dow].some((x) => x === undefined)) return null;
  const off = (Number(tzOffsetMin) || 0) * 60_000;
  let t = Math.floor((after + off) / 60_000) * 60_000 + 60_000 - off;
  for (let i = 0; i < 60 * 24 * 366; i++, t += 60_000) {
    const d = new Date(t + off);
    if (mins && !mins.has(d.getUTCMinutes())) continue;
    if (hrs && !hrs.has(d.getUTCHours())) continue;
    if (mon && !mon.has(d.getUTCMonth() + 1)) continue;
    const domOk = !dom || dom.has(d.getUTCDate());
    const dowOk = !dow || dow.has(d.getUTCDay()) || (d.getUTCDay() === 0 && dow.has(7));
    if (dom && dow ? !(domOk || dowOk) : !(domOk && dowOk)) continue;
    return t;
  }
  return null;
}
export function routineNextAfter(r, after = Date.now()) {
  const s = obj(r.schedule);
  if (s.kind === "at") return null;
  if (s.kind === "every" && Number(s.minutes) > 0) {
    let t = Number(r.nextRunAt || after);
    while (t <= after) t += Number(s.minutes) * 60_000;
    return t;
  }
  if (s.kind === "cron") return nextCronSimple(s.expr, r.tzOffsetMin ?? 330, after);
  const every = Math.max(5, Number(r.everyMinutes) || 1440);
  let t = Number(r.nextRunAt || after);
  while (t <= after) t += every * 60_000;
  return t;
}
async function claimRoutineDoc(env, uid, id, trigger) {
  const r = await getDoc(env, `users/${uid}/routines/${id}`);
  if (!r) return { ok: false, status: "gone" };
  if (!r.enabled) return { ok: false, status: "paused" };
  const now = Date.now();
  if (Number(r.leaseUntil || 0) > now) return { ok: false, status: "already_running" };
  const runId = `${Number(r.nextRunAt || now)}_${trigger}`;
  const next = routineNextAfter(r, now);
  await patchDoc(env, `users/${uid}/routines/${id}`, {
    leaseUntil: now + 15 * 60_000, activeRunId: runId, lastRunAt: now,
    waitingApp: true, waitingSince: now,
    ...(next ? { nextRunAt: next } : { enabled: false }) });
  await setDoc(env, `users/${uid}/routines/${id}/runs/${runId}`, {
    routineId: id, chatId: str(r.chatId), trigger, status: "waiting_app",
    scheduledFor: Number(r.nextRunAt || now), startedAt: now,
    output: "Claimed on time. Open AgenticVenus and it runs with your key." }).catch(() => {});
  // Always-on opt-in: the routine becomes a background job and finishes with
  // the app closed. No opt-in (or job refused): today's exact behaviour —
  // claimed on time, push, runs in the app with the user's key on tap/open.
  const opt = await alwaysOnOptin(env, uid).catch(() => ({ enabled: false }));
  if (opt.enabled) {
    try {
      const { jobId } = await createAlwaysOnJob(env, uid, "", {
        kind: "routine", title: clipS(r.name, 120) || "Routine",
        goal: `Run this routine now.\n\nRoutine: ${clipS(r.name, 120)}\nInstructions: ${str(r.instructions).slice(0, 3000)}\n\nDo the work, verify it from tool results, and finish with the result for the owner.`,
        chatId: str(r.chatId), routineId: id, runId, allowWrites: r.allowWrites === true });
      await patchDoc(env, `users/${uid}/routines/${id}`, { waitingApp: false, activeJobId: jobId }).catch(() => {});
      await patchDoc(env, `users/${uid}/routines/${id}/runs/${runId}`,
        { status: "running", jobId, output: "Running in the background (always-on). The result comes to chat with a notification." }).catch(() => {});
      await pushToPhones(env, uid, `⏰ ${clipS(r.name, 60)}`, "Running in the background — you can keep the app closed. The result will arrive here.", "/dashboard", "venus_routines");
      return { ok: true, status: "started", runId, name: str(r.name), jobId };
    } catch { /* fall through to app-open path below, never fake a run */ }
  }
  await pushToPhones(env, uid, `⏰ ${clipS(r.name, 60)}`, "This routine is due. Tap to open AgenticVenus and it will run.", "/dashboard", "venus_routines");
  return { ok: true, status: "started", runId, name: str(r.name) };
}
export async function signHookToken(env, uid, id, ver) {
  const body = b64url(enc.encode(JSON.stringify({ u: uid, i: id, v: ver })));
  return `${body}.${b64url(await hmac(str(env.ROUTINE_RUNNER_SECRET), "rh:" + body))}`;
}
export async function verifyHookToken(env, token) {
  const [body, sig, extra] = str(token).split(".");
  if (!body || !sig || extra || str(token).length > 600 || !str(env.ROUTINE_RUNNER_SECRET)) return null;
  if (!safeEq(sig, b64url(await hmac(str(env.ROUTINE_RUNNER_SECRET), "rh:" + body)))) return null;
  try {
    const c = JSON.parse(dec.decode(b64ToBytes(body)));
    return c.u && c.i ? { uid: str(c.u), id: str(c.i), ver: Number(c.v) || 1 } : null;
  } catch { return null; }
}
async function handleRoutines(env, req) {
  const { uid } = await authUid(env, req);
  const b = await readJson(req), action = str(b.action || "");
  if (action === "wake") {
    const now = Date.now();
    const due = (await listDocs(env, `users/${uid}/routines`, 60))
      .filter((d) => d.data.enabled && Number(d.data.nextRunAt || 0) <= now && Number(d.data.leaseUntil || 0) <= now);
    let started = 0;
    for (const d of due.slice(0, 10)) if ((await claimRoutineDoc(env, uid, d.id, "schedule")).ok) started++;
    return json({ ok: true, due: due.length, started });
  }
  const id = str(b.id);
  if (!/^[A-Za-z0-9_-]{4,60}$/.test(id)) return errJson("Bad routine id.");
  const r = await getDoc(env, `users/${uid}/routines/${id}`);
  if (!r) return errJson("Routine not found.", 404);
  if (action === "runs") {
    const runs = (await listDocs(env, `users/${uid}/routines/${id}/runs`, 40))
      .map((d) => ({ id: d.id, ...d.data, output: clipS(d.data.output, 4000) }))
      .sort((x, y) => (y.startedAt || 0) - (x.startedAt || 0)).slice(0, 25);
    return json({ runs });
  }
  if (action === "run_now") {
    await patchDoc(env, `users/${uid}/routines/${id}`, { leaseUntil: 0 }).catch(() => {});
    const c = await claimRoutineDoc(env, uid, id, "manual");
    return json({ ok: c.ok, status: c.ok ? "started" : c.status, runId: c.runId ?? null,
      message: c.ok ? "Started. It runs in the app with your key — watch History." : "Could not start it just now." }, c.ok ? 200 : 409);
  }
  if (action === "stop") {
    await patchDoc(env, `users/${uid}/routines/${id}`, { leaseUntil: 0, activeRunId: "", waitingApp: false }).catch(() => {});
    if (r.activeRunId) await patchDoc(env, `users/${uid}/routines/${id}/runs/${str(r.activeRunId)}`,
      { status: "stopped", finishedAt: Date.now() }).catch(() => {});
    return json({ ok: true, message: "Stopped. The next scheduled run is unchanged." });
  }
  if (action === "hook") {
    if (b.enable === false) { await patchDoc(env, `users/${uid}/routines/${id}`, { hook: false }); return json({ ok: true, url: null }); }
    const ver = b.rotate === true ? (Number(r.hookVersion) || 1) + 1 : (Number(r.hookVersion) || 1);
    await patchDoc(env, `users/${uid}/routines/${id}`, { hook: true, hookVersion: ver });
    const base = `${str(env.SUPABASE_URL).replace(/\/+$/, "")}/functions/v1/postman`;
    return json({ ok: true, url: `${base}/routines/hook?t=${await signHookToken(env, uid, id, ver)}` });
  }
  return errJson("Unknown action.");
}
async function handleRoutineHook(env, req) {
  const t = new URL(req.url).searchParams.get("t") || "";
  const v = await verifyHookToken(env, t);
  if (!v) return errJson("This link is not valid.", 403);
  const r = await getDoc(env, `users/${v.uid}/routines/${v.id}`);
  if (!r || !r.hook || (Number(r.hookVersion) || 1) !== v.ver) return errJson("This link is switched off.", 403);
  await patchDoc(env, `users/${v.uid}/routines/${v.id}`, { leaseUntil: 0, lastHookAt: Date.now() }).catch(() => {});
  const c = await claimRoutineDoc(env, v.uid, v.id, "hook");
  return json({ ok: c.ok, status: c.status });
}
// Phone alarm plugin endpoints (exact paths the Android plugin calls).
async function handleDevicePlan(env, req) {
  const { uid } = await authUid(env, req);
  const url = new URL(req.url), now = Date.now(), items = [];
  for (const d of await listDocs(env, `users/${uid}/routines`, 80)) {
    const r = d.data;
    if (!r.enabled || Number(r.leaseUntil || 0) > now) continue;
    let at = Math.max(Number(r.nextRunAt || 0), now + 2000);
    for (let i = 0; i < 12 && at <= now + 48 * 3600_000; i++) {
      items.push({ id: d.id, name: clipS(r.name, 60) || "Routine", chatId: str(r.chatId), at });
      const next = routineNextAfter({ ...r, nextRunAt: at }, at);
      if (!next || next <= at) break;
      at = next;
    }
  }
  items.sort((a, b) => a.at - b.at);
  await setDoc(env, `users/${uid}/phone/state`, { planAt: now, name: clipS(url.searchParams.get("n"), 60),
    armed: Math.min(items.length, 60),
    ...(Number(url.searchParams.get("lf")) ? { lastFireAt: Number(url.searchParams.get("lf")),
      lastStatus: clipS(url.searchParams.get("ls"), 60), lateMs: Number(url.searchParams.get("ll")) || 0 } : {}) }).catch(() => {});
  return json({ now, items: items.slice(0, 60) });
}
async function handleDeviceRun(env, req) {
  const { uid } = await authUid(env, req);
  if (req.method === "GET") {
    const u = new URL(req.url);
    const id = str(u.searchParams.get("id")).replace(/[^A-Za-z0-9_-]/g, "");
    const runId = str(u.searchParams.get("runId")).replace(/[^A-Za-z0-9_.-]/g, "");
    const d = id && runId ? await getDoc(env, `users/${uid}/routines/${id}/runs/${runId}`) : null;
    return json({ status: str(d?.status || "unknown"), result: clipS(d?.output, 300), finishedAt: Number(d?.finishedAt || 0) });
  }
  const b = await readJson(req);
  const id = str(b.id).replace(/[^A-Za-z0-9_-]/g, "");
  if (!id) return errJson("Routine id missing.");
  const r = await getDoc(env, `users/${uid}/routines/${id}`);
  if (!r) return json({ ok: false, status: "gone" });
  if (!r.enabled) return json({ ok: false, status: "paused" });
  if (Number(r.nextRunAt || 0) > Date.now() + 20_000) return json({ ok: false, status: "not_due", nextRunAt: r.nextRunAt });
  const c = await claimRoutineDoc(env, uid, id, "schedule");
  return json({ ok: c.ok, status: c.ok ? "started" : c.status, runId: c.runId ?? null }, c.ok ? 202 : 200);
}


// ---- cloud sandbox exec for plan-engine / repo / computer-setup / vpass ----
// Reuses the user's included cloud computer (same doc as /cloud). Creates a
// light sandbox only when the plan allows it; never wakes a desktop GUI.
async function cloudExecFor(env, uid, email, emailAny) {
  if (!str(env.E2B_API_KEY).trim()) throw Object.assign(new Error("The cloud computer is not set up yet. Owner: add the cloud key in the postman secrets."), { status: 503 });
  const cur = await getDoc(env, `users/${uid}/billing/plan`).catch(() => null);
  const plan = effectivePlan(cur, Date.now());
  const owner = await isOwnerAccess(env, email, emailAny);
  const pcDoc = (await getDoc(env, `users/${uid}/cloud/pc`)) || {};
  const usedSec = Number(pcDoc.usedSec || 0) + (pcDoc.startedAt ? Math.floor((Date.now() - Number(pcDoc.startedAt)) / 1000) : 0);
  const trialing = Boolean(cur?.trialing) && Number(cur?.trialEndsAt || 0) > Date.now();
  const allow = owner ? { ok: true, cpu: 4, memoryMB: 4096 } : cloudAllowance(plan, trialing, usedSec);
  if (!allow.ok) throw Object.assign(new Error(plan === "free"
    ? "The cloud computer comes with a paid plan. Start a plan to turn it on."
    : "Your cloud computer hours for this period are finished."), { status: 403 });
  let sandboxId = str(pcDoc.sandboxId), info = null;
  if (sandboxId) {
    info = await connectCloudSandbox(env, sandboxId);
    if (!info) sandboxId = "";
  }
  if (!sandboxId) {
    info = await createCloudSandbox(env, allow, uid);
    sandboxId = str(info.sandboxID || info.sandboxId);
    await patchDoc(env, `users/${uid}/cloud/pc`, { sandboxId, paused: false, startedAt: Date.now() }).catch(() => {});
  }
  const token = str(info.envdAccessToken);
  return { sandboxId, token, exec: (cmd, ms = 60_000) => envdExec(env, sandboxId, token, cmd, ms) };
}
// ---- Always-on agent jobs (27 Dec 2026, Prince: app band ho tab bhi chale) ----
// The ONLY path where a user's AI key may live on the server, and only after
// the user clearly opts in (Settings card / first routine). The key is sealed
// with the same vault crypto as every other saved secret (users/{uid}/vault,
// name "alwayson.key"), opened only inside this runner for one model call at
// a time, and never logged, returned, or put in chat. Switching opt-in off
// deletes the sealed key and stops queued/running jobs at once. Users who
// never opt in keep today's behaviour exactly: routines wait for the app.
//
// Queue: users/{uid}/alwaysJobs/{jobId} in Firestore. Runner: this function.
// One step = one Edge Function call with a wall budget well under the Free
// 150s wall clock (2s CPU, I/O waits do not count). Each step saves the full
// conversation + progress, then chains the next step (self-call) or leaves it
// for the once-a-minute pg_cron tick (docs/ALWAYS-ON-Prince.md). A step that
// dies mid-way is resumed from the saved state after its lease expires —
// work is never lost and never silently doubled (tool calls are recorded
// before the next model call).
// Tools reuse the existing routes' internals: Composio via cxRunTool (same
// approval rules as /tools) and the cloud computer via cloudExecFor (same
// plan-hours gate as /cloud). No duplicate execution paths.
// Plan limits are Prince's exact numbers (lib/plan-limits.ts): weekly tokens
// Pro 20M / Plus 50M / Max 100M, trial totals 5M / 5M / 10M; cloud hours are
// enforced by cloudExecFor (trial 3/3/5, Pro 30 / Plus 60 / Max 100).
export const JOB_WEEKLY_TOKENS = { pro: 20_000_000, plus: 50_000_000, max: 100_000_000 };
export const JOB_TRIAL_TOKENS = { pro: 5_000_000, plus: 5_000_000, max: 10_000_000 };
export const JOB_PROVIDERS = ["openai", "anthropic", "gemini", "grok", "openrouter", "mistral",
  "perplexity", "groq", "deepseek", "cohere", "apinex", "opencode"];
const JOB_STEP_BUDGET_MS = 100_000; // one slice; Free wall clock is 150s
const JOB_LEASE_MS = 140_000;
const JOB_MAX_STEPS = 60;
const JOB_TOKEN_CAP = 3_000_000; // one job can never eat the whole week
const ALWAYS_ON_KEY_NAME = "alwayson.key";
let jobDepsForTest = null;
/** Test seam only (mock model/tools/push). Production never sets this. */
export function __setJobDepsForTest(deps) { jobDepsForTest = deps; }

export function weekStartUtcMs(now = Date.now()) {
  const d = new Date(now);
  const sinceMonday = (d.getUTCDay() + 6) % 7;
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - sinceMonday);
}
/** Pure limit state, mirrors lib/plan-limits.ts tokenState. */
export function jobTokenStatePure(plan, trialing, usage, now = Date.now()) {
  const weekly = JOB_WEEKLY_TOKENS[plan] || 0;
  const trialCap = trialing ? (JOB_TRIAL_TOKENS[plan] || 0) : 0;
  const limit = trialCap ? Math.min(weekly, trialCap) : weekly;
  const sameWeek = Number(usage?.tokenWeekStart) === weekStartUtcMs(now);
  const used = trialCap ? Number(usage?.trialTokens || 0)
    : (sameWeek ? Number(usage?.tokensWeek || 0) : 0);
  return { limit, used, exhausted: limit > 0 && used >= limit,
    warn80: limit > 0 && used >= limit * 0.8 && used < limit };
}
export function jobLimitMessage(plan, trialing) {
  if (trialing) return "Your trial token limit is used up, so this background work could not start. Your full weekly tokens start when the trial converts, or upgrade in Settings → Plans. Your chats and files still work.";
  const name = plan ? plan[0].toUpperCase() + plan.slice(1) : "current";
  return `Your weekly token limit on the ${name} plan is used up, so this background work could not start. It resets on Monday. Upgrade in Settings → Plans for more. Your chats and files still work.`;
}
/** The agent never pays. Pay/buy/order controls are blocked, not approved. */
export function payLabelBlocked(label) {
  return /\b(pay now|pay|buy now|buy|checkout|place (your )?order|confirm (and )?pay|complete purchase|subscribe now)\b/i
    .test(str(label));
}
/** Model reply -> one action. Lenient: fenced JSON, bare JSON, or plain text = final answer. */
export function parseJobAction(text) {
  const raw = str(text).trim();
  if (!raw) return { kind: "done", text: "" };
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidates = [fenced?.[1], raw];
  const brace = raw.indexOf("{");
  if (brace >= 0) candidates.push(raw.slice(brace, raw.lastIndexOf("}") + 1));
  for (const c of candidates) {
    if (!c) continue;
    try {
      const j = JSON.parse(c.trim());
      if (j && typeof j === "object") {
        if (typeof j.done === "string") return { kind: "done", text: j.done };
        if (typeof j.ask === "string") return { kind: "ask", text: j.ask };
        if (typeof j.tool === "string" && j.tool)
          return { kind: "tool", tool: j.tool, args: obj(j.args), note: clipS(j.note, 160) };
      }
    } catch { /* try next candidate */ }
  }
  return { kind: "done", text: raw };
}
const jobIdNew = () => "job_" + randTok("", 12).replace(/[^A-Za-z0-9]/g, "").slice(0, 16);
const jobPath = (uid, id) => `users/${uid}/alwaysJobs/${id}`;
const optinPath = (uid) => `users/${uid}/alwaysOn/optin`;
async function alwaysOnOptin(env, uid) {
  const d = await getDoc(env, optinPath(uid)).catch(() => null);
  return d?.enabled === true && JOB_PROVIDERS.includes(str(d.provider)) && str(d.model)
    ? { enabled: true, provider: str(d.provider), model: str(d.model), at: Number(d.at || 0) }
    : { enabled: false, provider: str(d?.provider), model: str(d?.model), at: Number(d?.at || 0) };
}
/** One tiny hint doc so the minute tick reads 1 doc, not every user. The
 * per-user index (alwaysOnUsers/{uid}) is the truth; a 15-minute full scan
 * heals any clobbered hint. */
async function queueHint(env, uid, nextAt) {
  try {
    const cur = (await getDoc(env, "ops/alwaysOnQueue").catch(() => null)) || {};
    const entries = { ...obj(cur.entries) };
    if (nextAt) entries[uid] = nextAt; else delete entries[uid];
    await setDoc(env, "ops/alwaysOnQueue", { entries, updatedAt: Date.now() });
  } catch { /* hint only; full scan heals */ }
}
async function syncAlwaysOnSchedule(env, uid) {
  const opt = await alwaysOnOptin(env, uid);
  if (!opt.enabled) {
    await deleteDocPath(env, `alwaysOnUsers/${uid}`).catch(() => {});
    await queueHint(env, uid, 0);
    return { enabled: false, nextAt: 0 };
  }
  const now = Date.now();
  let nextAt = 0;
  for (const d of await listDocs(env, `users/${uid}/routines`, 80)) {
    if (d.data.enabled && Number(d.data.nextRunAt || 0) > 0)
      nextAt = nextAt ? Math.min(nextAt, Number(d.data.nextRunAt)) : Number(d.data.nextRunAt);
  }
  for (const d of await listDocs(env, `users/${uid}/alwaysJobs`, 40)) {
    if (["queued", "running"].includes(str(d.data.status)))
      nextAt = Math.min(nextAt || now, now);
  }
  // Proactive/brief checks ride the same tick, at most every 15 minutes.
  nextAt = nextAt ? Math.min(nextAt, now + 15 * 60_000) : now + 15 * 60_000;
  await setDoc(env, `alwaysOnUsers/${uid}`, { enabled: true, nextAt, updatedAt: now }).catch(() => {});
  await queueHint(env, uid, nextAt);
  return { enabled: true, nextAt };
}
export async function enableAlwaysOn(env, uid, email, input) {
  const provider = str(input?.provider).trim().toLowerCase();
  const model = clipS(input?.model, 120);
  const key = str(input?.key).trim();
  if (!JOB_PROVIDERS.includes(provider))
    throw Object.assign(new Error("Always-on work needs an API key provider (like OpenAI, Anthropic or Gemini). A ChatGPT/Claude plan sign-in cannot run in the background."), { status: 400 });
  if (!model) throw Object.assign(new Error("Pick a model first."), { status: 400 });
  if (key.length < 8 || key.length > 512 || key.startsWith("vault:"))
    throw Object.assign(new Error("Save your API key in Settings first."), { status: 400 });
  const p = await planOf(env, uid, email);
  if (p.plan === "free")
    throw Object.assign(new Error("Always-on work comes with a paid plan or trial. Start a plan in Settings."), { status: 403 });
  // Sealed at once; the plain key is never stored, logged or returned.
  await sealStored(env, uid, ALWAYS_ON_KEY_NAME, key);
  await setDoc(env, optinPath(uid), { enabled: true, provider, model, at: Date.now() });
  await syncAlwaysOnSchedule(env, uid);
  return { enabled: true, provider, model };
}
export async function disableAlwaysOn(env, uid) {
  // Key deleted first, then every live job stops. Order matters: even if a
  // step is mid-flight, its next model call finds no key and stops.
  await deleteDocPath(env, `users/${uid}/vault/${await vaultDocId(uid, ALWAYS_ON_KEY_NAME)}`).catch(() => {});
  const prev = await getDoc(env, optinPath(uid)).catch(() => null);
  await setDoc(env, optinPath(uid),
    { enabled: false, provider: str(prev?.provider), model: str(prev?.model), at: Date.now() });
  let stopped = 0;
  for (const d of await listDocs(env, `users/${uid}/alwaysJobs`, 60)) {
    if (["queued", "running", "waiting_approval", "waiting_you"].includes(str(d.data.status))) {
      await patchDoc(env, jobPath(uid, d.id), { status: "stopped", stopRequested: true,
        leaseUntil: 0, finishedAt: Date.now(), updatedAt: Date.now(),
        progress: "Stopped — always-on was switched off and the saved key was deleted." }).catch(() => {});
      stopped++;
      if (d.data.chatId) await appendChatMessage(env, uid, str(d.data.chatId),
        "⏹ Background work stopped: always-on was switched off, so the saved key was deleted from the server.").catch(() => {});
    }
  }
  await deleteDocPath(env, `alwaysOnUsers/${uid}`).catch(() => {});
  await queueHint(env, uid, 0);
  return { enabled: false, stopped };
}
async function meterJobTokens(env, uid, tokens, estimated) {
  const n = Math.max(0, Math.round(tokens));
  if (!n) return;
  const usage = (await getDoc(env, `users/${uid}/billing/usage`).catch(() => null)) || {};
  const week = weekStartUtcMs();
  const sameWeek = Number(usage.tokenWeekStart) === week;
  await patchDoc(env, `users/${uid}/billing/usage`, {
    tokenWeekStart: week,
    tokensWeek: (sameWeek ? Number(usage.tokensWeek || 0) : 0) + n,
    tokens: Number(usage.tokens || 0) + n,
    trialTokens: Number(usage.trialTokens || 0) + n,
    ...(estimated || (sameWeek && usage.tokensEstimated) ? { tokensEstimated: true } : {}),
  }).catch(() => {});
}
// ---- Blood Browser fast reader (Prince, 31 Dec) ----
// One web door for always-on jobs: web.read. Behind it, Blood Browser reads
// public pages in parallel when its service is configured; any page it
// cannot read falls back to the cloud computer browser. The model never
// sees Blood's own tools, so it cannot confuse them with Composio's.
// Secrets: BLOOD_BROWSER_URL + BLOOD_BROWSER_TOKEN (service token only),
// BLOOD_BROWSER_ENABLED=false is the kill switch. No user key, cookie or
// login is ever sent to the Blood service. Mirrors lib/web-router-core.ts.
export function bloodConfigPure(env) {
  const off = /^(0|false|off|no)$/i.test(str(env.BLOOD_BROWSER_ENABLED).trim());
  if (off) return { enabled: false, url: "", hasToken: false, reason: "kill switch off" };
  const raw = str(env.BLOOD_BROWSER_URL).trim().replace(/\/+$/, "");
  if (!raw) return { enabled: false, url: "", hasToken: false, reason: "not configured" };
  let u;
  try { u = new URL(raw); } catch { return { enabled: false, url: "", hasToken: false, reason: "invalid URL" }; }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password)
    return { enabled: false, url: "", hasToken: false, reason: "invalid URL" };
  return { enabled: true, url: u.toString().replace(/\/+$/, ""),
    hasToken: Boolean(str(env.BLOOD_BROWSER_TOKEN).trim()), reason: "configured" };
}
export function bloodPublicUrlPure(raw) {
  let u;
  try { u = new URL(/^https?:\/\//i.test(str(raw)) ? str(raw) : `https://${str(raw)}`); } catch { return false; }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password) return false;
  const h = u.hostname.toLowerCase();
  if (h === "localhost" || h.endsWith(".local") || h.endsWith(".internal") || h.startsWith("[")) return false;
  return !/^(127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(h);
}
export function bloodNeedsFallbackPure(status, text, error) {
  const s = Number(status || 0);
  if (s === 401 || s === 403 || s === 429 || s >= 500 || error) return true;
  const t = str(text).trim();
  if (t.length < 200) return true;
  return /\b(access denied|are you a robot|captcha|verify you are human|please enable javascript|sign in to continue|log in to continue|consent|cookie policy|blocked|unusual traffic)\b/i.test(t.slice(0, 1200));
}
const bloodCache = new Map();
let bloodFailures = 0, bloodPausedUntil = 0;
async function bloodReadOne(env, url, maxChars = 3000) {
  const cfg = bloodConfigPure(env);
  if (!cfg.enabled || Date.now() < bloodPausedUntil || !bloodPublicUrlPure(url)) return null;
  const target = /^https?:\/\//i.test(str(url)) ? str(url) : `https://${str(url)}`;
  const ck = `${target}:${maxChars}`;
  const hit = bloodCache.get(ck);
  if (hit && Date.now() - hit.t < 5 * 60_000) return hit.v;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15_000);
    let res;
    try {
      res = await fetch(`${cfg.url}/v1/markdown`, {
        method: "POST", signal: ctrl.signal,
        headers: { "Content-Type": "application/json", Accept: "application/json",
          ...(str(env.BLOOD_BROWSER_TOKEN).trim() ? { Authorization: `Bearer ${str(env.BLOOD_BROWSER_TOKEN).trim()}` } : {}) },
        body: JSON.stringify({ url: target, json: true, main_only: true, images: false,
          timeout_ms: 12_000, wait_until: "settled" }),
      });
    } finally { clearTimeout(timer); }
    const data = await res.json().catch(() => null);
    const markdown = str(data?.content ?? data?.data);
    if (!res.ok || bloodNeedsFallbackPure(Number(data?.status ?? res.status), markdown, data?.error?.message))
      throw new Error("blood fallback");
    const text = `SOURCE: ${target}\nREADER: Blood Browser (public page, JavaScript rendered)\n\n${markdown.trim().slice(0, maxChars)}`;
    if (bloodCache.size > 250) bloodCache.clear();
    bloodCache.set(ck, { t: Date.now(), v: text });
    bloodFailures = 0;
    return text;
  } catch {
    bloodFailures += 1;
    if (bloodFailures >= 3) { bloodPausedUntil = Date.now() + 60_000; bloodFailures = 0; }
    return null;
  }
}
const JOB_SYSTEM = (job) => [
  "You are AgenticVenus, the owner's always-on teammate, working in the background while the app may be closed.",
  "Reply with ONE JSON object only, no other text:",
  '{"tool":"<tool name>","args":{...},"note":"<short progress line for the owner>"} to use a tool,',
  '{"done":"<final answer for the owner, in English>"} when finished,',
  '{"ask":"<one question only the owner can answer>"} only when truly blocked.',
  "Tools:",
  "- composio.apps {} — connected apps for this chat",
  "- composio.search {query, app?} — find the exact connected-app tool",
  "- composio.run {tool, args} — run it. Anything that sends, creates, changes or deletes asks the owner for approval first; if approval is needed the job pauses and the owner gets a notification. Never try to work around approval.",
  "- composio.connect {app} — show the owner a Connect button when an app is not signed in",
  "- web.read {url} or {urls:[...up to 8]} — ONE web door for public research: read public pages together in parallel with source links (a fast reader renders them behind this door; never pick a browser engine yourself). Login, click, form, checkout or payment work uses the cloud tools below; email/calendar/docs use Composio, never their websites.",
  "- cloud.open {url} — open a page in the owner's cloud computer browser (login/click/form work, or when web.read says a page is blocked)",
  "- cloud.page {} — read the current page: text + clickable labels",
  "- cloud.click {label} — click by visible label",
  "- cloud.type {label, text, enter?} — type into a field by label. Never type passwords or card numbers.",
  "- cloud.screenshot {} — see the screen (image comes with the next message)",
  "- cloud.command {command} — run a shell command in the cloud computer home folder (files, scripts, downloads). Asks approval unless the owner pre-allowed changes for this job.",
  "- notify.send {text} — message the owner on their connected channels",
  "Rules: you never pay, buy or place orders — prepare everything and finish with a clear handoff so the owner only pays. Never claim success you did not verify from a tool result. If a tool fails, try one sensible alternative, then finish honestly saying what happened. Keep the final answer short and useful.",
  `Today: ${new Date().toISOString()}. Job kind: ${str(job.kind)}.`,
].join("\n");
const JOB_PROVIDER_URLS = {
  openai: "https://api.openai.com/v1/chat/completions", grok: "https://api.x.ai/v1/chat/completions",
  openrouter: "https://openrouter.ai/api/v1/chat/completions", mistral: "https://api.mistral.ai/v1/chat/completions",
  perplexity: "https://api.perplexity.ai/chat/completions", groq: "https://api.groq.com/openai/v1/chat/completions",
  deepseek: "https://api.deepseek.com/chat/completions", apinex: "https://apinex.bond/v1/chat/completions",
  opencode: "https://opencode.ai/zen/v1/chat/completions",
};
/** One model call with the user's own key. Mirrors lib/direct-chat.ts endpoints.
 * Returns {text, tokens, estimated}. The key never appears in errors. */
async function jobModelCall(provider, key, model, system, messages, image, imageMediaType = "image/jpeg", opts = {}) {
  if (jobDepsForTest?.modelCall) return jobDepsForTest.modelCall({ provider, model, system, messages, image });
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs || 90_000);
  const post = async (url, headers, body) => {
    let r;
    try {
      r = await fetch(url, { method: "POST", signal: ctrl.signal,
        headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
    } catch (e) {
      // Our own per-attempt deadline (dive steps) vs a dead network: both
      // are retryable, and the caller decides about backup models.
      const timedOut = e && e.name === "AbortError";
      throw Object.assign(new Error(timedOut
        ? "The model took too long to answer."
        : "The AI provider could not be reached just now."),
        { status: timedOut ? 504 : 503, retryable: true });
    }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(opts.customName
      ? customHttpErrorPure(opts.customName, r.status, str(j?.error?.message || j?.error || j?.message), key)
      : r.status === 401 || r.status === 403
      ? "Your saved API key was not accepted. Open Settings, check the key, then switch always-on on again."
      : r.status === 429 ? "Your AI provider is rate-limiting right now. The work will retry shortly."
      : opts.surfaceError
        ? (str(j?.error?.message || j?.error || j?.message) || `Your AI provider could not answer just now (${r.status}).`).slice(0, 300)
        : "Your AI provider could not answer just now. The work will retry shortly."),
      // Keep the upstream status: dive fallback (busy -> backup model)
      // must tell 429/503 apart from a refused key (30 Dec).
      { status: r.status, retryable: r.status === 404 || r.status === 429 || r.status >= 500 });
    return j;
  };
  try {
    const est = (text) => Math.ceil((system.length + messages.reduce((n, m) => n + str(m.content).length, 0) + text.length) / 4);
    if (provider === "anthropic") {
      const j = await post("https://api.anthropic.com/v1/messages",
        { "x-api-key": key, "anthropic-version": "2023-06-01" },
        { model, max_tokens: opts.maxTokens || 4096, ...(opts.temperature !== undefined ? { temperature: opts.temperature } : {}), system, messages: messages.map((m, i) => ({
          role: m.role, content: image && i === messages.length - 1
            ? [{ type: "image", source: { type: "base64", media_type: imageMediaType, data: image } }, { type: "text", text: m.content }]
            : m.content })) });
      const text = (j.content || []).filter((c) => c.type === "text").map((c) => c.text).join("");
      const tokens = Number(j.usage?.input_tokens || 0) + Number(j.usage?.output_tokens || 0);
      return { text, tokens: tokens || est(text), estimated: !tokens };
    }
    if (provider === "gemini") {
      const j = await post(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        { "x-goog-api-key": key },
        { systemInstruction: { parts: [{ text: system }] },
          contents: messages.map((m, i) => ({ role: m.role === "assistant" ? "model" : "user",
            parts: image && i === messages.length - 1
              ? [{ inline_data: { mime_type: imageMediaType, data: image } }, { text: m.content }]
              : [{ text: m.content }] })),
          generationConfig: { maxOutputTokens: opts.maxTokens || 4096, ...(opts.temperature !== undefined ? { temperature: opts.temperature } : {}) } });
      const text = (j.candidates?.[0]?.content?.parts || []).map((p) => str(p.text)).join("");
      const tokens = Number(j.usageMetadata?.totalTokenCount || 0);
      return { text, tokens: tokens || est(text), estimated: !tokens };
    }
    if (provider === "cohere") {
      const j = await post("https://api.cohere.com/v2/chat", { Authorization: `Bearer ${key}` },
        { model, messages: [{ role: "system", content: system }, ...messages] });
      const text = (j.message?.content || []).map((c) => str(c.text)).join("");
      const tokens = Number(j.usage?.tokens?.input_tokens || 0) + Number(j.usage?.tokens?.output_tokens || 0);
      return { text, tokens: tokens || est(text), estimated: !tokens };
    }
    const url = opts.customUrl || JOB_PROVIDER_URLS[provider];
    if (!url) throw new Error("This provider cannot run in the background. Pick another provider in Settings → API keys.");
    const j = await post(url, { Authorization: `Bearer ${key}` },
      { model, ...(opts.maxTokens ? { max_tokens: opts.maxTokens } : {}),
        ...(opts.temperature !== undefined ? { temperature: opts.temperature } : {}),
        messages: [{ role: "system", content: system },
        ...messages.map((m, i) => ({ role: m.role, content: image && i === messages.length - 1
          ? [{ type: "text", text: m.content }, { type: "image_url", image_url: { url: `data:${imageMediaType};base64,${image}` } }]
          : m.content }))] });
    const rawContent = j.choices?.[0]?.message?.content;
    const text = typeof rawContent === "string" ? rawContent
      : Array.isArray(rawContent) ? rawContent.map((part) => str(part?.text)).join("") : "";
    const tokens = Number(j.usage?.total_tokens || 0);
    return { text, tokens: tokens || est(text), estimated: !tokens };
  } finally { clearTimeout(timer); }
}
// Cloud computer queue (31 Dec): E2B Hobby allows 10 concurrent cloud PCs.
// Beyond that a job waits in line — it never fails for being 11th. One lease
// doc holds {uid: expiresAt}; every cloud tool call renews the holder.
export const CLOUD_MAX_CONCURRENT = 10;
export const CLOUD_LEASE_MS = 15 * 60_000;
export function cloudSlotStatePure(entries, uid, now = Date.now()) {
  const live = Object.entries(obj(entries)).filter(([, at]) => Number(at) > now);
  const mine = live.some(([u]) => u === uid);
  return { live: live.length, mine, ok: mine || live.length < CLOUD_MAX_CONCURRENT,
    position: mine ? 0 : Math.max(1, live.length - CLOUD_MAX_CONCURRENT + 1) };
}
async function acquireCloudSlot(env, uid) {
  if (jobDepsForTest?.toolCall) return { ok: true, position: 0 };
  const cur = (await getDoc(env, "ops/cloudLeases").catch(() => null)) || {};
  const now = Date.now();
  const st = cloudSlotStatePure(cur.entries, uid, now);
  if (!st.ok) return st;
  const entries = Object.fromEntries(Object.entries(obj(cur.entries))
    .filter(([, at]) => Number(at) > now));
  entries[uid] = now + CLOUD_LEASE_MS;
  await setDoc(env, "ops/cloudLeases", { entries, updatedAt: now }).catch(() => {});
  return { ok: true, position: 0 };
}
async function jobCloudTool(env, uid, email, job, name, args, approved) {
  if (name === "cloud.command") {
    const cmd = str(args.command).slice(0, 4000);
    if (!cmd.trim()) return { ok: false, text: "No command given." };
    if (!approved && job.allowWrites !== true)
      return { ok: false, text: "Waiting for the user's approval.",
        needsApproval: { summary: `Run this in your cloud computer?\n${cmd.slice(0, 500)}`, risk: "write" } };
    const slot = await acquireCloudSlot(env, uid);
    if (!slot.ok) return { ok: false, queued: true, position: slot.position,
      text: "Cloud computers are busy right now; this work is waiting in line and will start by itself." };
    const { exec } = await cloudExecFor(env, uid, email);
    const r = await exec(cmd, 60_000);
    return { ok: r.exitCode === 0,
      text: `exit ${r.exitCode}\n${str(r.stdout).slice(0, 6000)}${r.stderr ? `\n[stderr] ${str(r.stderr).slice(0, 1500)}` : ""}` };
  }
  const slot = await acquireCloudSlot(env, uid);
  if (!slot.ok) return { ok: false, queued: true, position: slot.position,
    text: "Cloud computers are busy right now; this work is waiting in line and will start by itself." };
  const { exec, sandboxId, token } = await cloudExecFor(env, uid, email);
  if (name === "cloud.open") {
    const url = cloudAddress(args.url);
    await exec(DESKTOP_INIT, 90_000);
    const ready = await exec(ENSURE_CHROME, 40_000).catch(() => null);
    if (ready && /chrome-ready/.test(ready.stdout)) {
      const t = await exec(`curl -fsS -m 6 -X PUT ${shellQ("http://127.0.0.1:9222/json/new?" + encodeURIComponent(url))}`, 12_000).catch(() => null);
      if (t && t.exitCode === 0) return { ok: true, text: `Opened ${url}. Use cloud.page to read it.` };
    }
    await exec(`nohup ${CHROME_CMD} ${shellQ(url)} >/tmp/chrome.log 2>&1 & echo opened`, 30_000);
    return { ok: true, text: `Opened ${url}. Use cloud.page to read it.` };
  }
  if (name === "cloud.page") {
    await exec(ENSURE_CHROME, 40_000).catch(() => null);
    const { tabs, down } = await cloudTabs(env, sandboxId, token);
    if (down || !tabs.length) return { ok: false, text: "The browser is not open yet. Use cloud.open first." };
    const tab = tabs[tabs.length - 1];
    const out = await cloudCdp(env, sandboxId, token, tab.id,
      [["Runtime.evaluate", { expression: PAGE_EXPR, returnByValue: true }]]);
    const val = out?.[0]?.result?.value;
    if (!val) return { ok: false, text: "Could not read this page yet. Try cloud.screenshot." };
    const els = (val.elements || []).map((e) => `- [${e.tag}${e.type ? ":" + e.type : ""}] ${e.label}`).join("\n");
    return { ok: true, text: `URL: ${val.url}\nTitle: ${val.title}\n\n${str(val.text).slice(0, 5000)}\n\nClickable:\n${els.slice(0, 2500)}` };
  }
  if (name === "cloud.click" || name === "cloud.type") {
    const label = str(args.label).slice(0, 120);
    if (!label) return { ok: false, text: "label is required (the visible text of the button or field)." };
    if (payLabelBlocked(label))
      return { ok: false, text: "Blocked: the agent never pays or places orders. Finish with a handoff so the owner can review and pay themselves." };
    if (name === "cloud.type" && /password|card|cvv|otp|pin/i.test(label))
      return { ok: false, text: "Blocked: never type passwords, card numbers or codes. Ask the owner to do this step." };
    await exec(ENSURE_CHROME, 40_000).catch(() => null);
    const { tabs } = await cloudTabs(env, sandboxId, token);
    if (!tabs.length) return { ok: false, text: "The browser is not open yet. Use cloud.open first." };
    const text = str(args.text).slice(0, 2000);
    const expr = "(() => { const want = " + JSON.stringify(label.toLowerCase()) + ";"
      + " const els = [...document.querySelectorAll('a,button,input,select,textarea,[role=button]')];"
      + " const el = els.find((e) => ((e.innerText || e.value || e.placeholder || e.getAttribute('aria-label') || e.name || '').trim().toLowerCase().includes(want)));"
      + " if (!el) return { ok: false }; el.scrollIntoView({ block: 'center' });"
      + (name === "cloud.type"
        ? " el.focus(); const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set;"
          + " if (setter) setter.call(el, " + JSON.stringify(text) + "); else el.value = " + JSON.stringify(text) + ";"
          + " el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));"
          + (args.enter ? " el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); if (el.form) el.form.requestSubmit ? el.form.requestSubmit() : el.form.submit();" : "")
        : " el.click();")
      + " return { ok: true, url: location.href }; })()";
    const out = await cloudCdp(env, sandboxId, token, tabs[tabs.length - 1].id,
      [["Runtime.evaluate", { expression: expr, returnByValue: true }]]);
    const val = out?.[0]?.result?.value;
    return val?.ok ? { ok: true, text: `${name === "cloud.type" ? "Typed" : "Clicked"} "${label}". Page: ${str(val.url)}. Use cloud.page to see the result.` }
      : { ok: false, text: `Could not find "${label}" on the page. Use cloud.page to see the real labels.` };
  }
  if (name === "cloud.screenshot") {
    await exec(DESKTOP_INIT, 90_000).catch(() => null);
    const r = await exec("scrot --pointer /tmp/venus-job.png && python3 -c \"from PIL import Image; im=Image.open('/tmp/venus-job.png').convert('RGB'); im.thumbnail((960,600)); im.save('/tmp/venus-job.jpg',quality=60)\" && base64 -w0 /tmp/venus-job.jpg", 40_000);
    const data = str(r.stdout).trim();
    if (r.exitCode !== 0 || data.length < 100 || data.length > 700_000)
      return { ok: false, text: "Could not take a screenshot. Use cloud.page instead." };
    return { ok: true, text: "Screenshot attached to the next message.", image: data };
  }
  return { ok: false, text: `Unknown tool "${name}".` };
}
async function jobToolCall(env, uid, email, job, name, args, approved) {
  if (jobDepsForTest?.toolCall) return jobDepsForTest.toolCall({ name, args, approved, job });
  if (name.startsWith("composio."))
    return cxRunTool(env, uid, str(job.chatId), name, args, approved || job.allowWrites === true, false);
  if (name === "web.read") {
    const urls = [...new Set((Array.isArray(args.urls) ? args.urls : [args.url])
      .map((u) => str(u).trim()).filter(Boolean))].slice(0, 8);
    if (!urls.length) return { ok: false, text: "web.read needs a url, or urls:[...] up to 8." };
    const blood = await Promise.all(urls.map((u) => bloodReadOne(env, u, urls.length > 1 ? 3000 : 4500)));
    const parts = [];
    let cloudUsed = 0;
    for (let i = 0; i < urls.length; i++) {
      if (blood[i]) { parts.push(blood[i]); continue; }
      // Fallback: the real cloud browser, at most 3 pages per call so one
      // job slice cannot burn the whole cloud allowance on reading.
      if (cloudUsed < 3 && bloodPublicUrlPure(urls[i])) {
        cloudUsed += 1;
        const opened = await jobCloudTool(env, uid, email, job, "cloud.open", { url: urls[i] }, approved);
        if (opened.queued) return opened;
        const page = opened.ok
          ? await jobCloudTool(env, uid, email, job, "cloud.page", {}, approved)
          : opened;
        parts.push(page.ok ? `SOURCE: ${urls[i]}\nREADER: Cloud browser (fallback)\n\n${str(page.text).slice(0, 4500)}`
          : `SOURCE: ${urls[i]}\nCOULD NOT READ: ${str(page.text).slice(0, 300)}`);
      } else {
        parts.push(`SOURCE: ${urls[i]}\nCOULD NOT READ in this call. Read it next with web.read, or use cloud.open if it needs login/clicks.`);
      }
    }
    return { ok: parts.some((p) => !p.includes("COULD NOT READ")), text: parts.join("\n\n---\n\n").slice(0, 16000) };
  }
  if (name.startsWith("cloud.")) return jobCloudTool(env, uid, email, job, name, args, approved);
  if (name === "notify.send") {
    const out = await channelNotify(env, uid, str(job.chatId), str(args.text).slice(0, 6000), undefined);
    return out.sent.length ? { ok: true, text: `Sent via ${out.sent.join(", ")}.` }
      : { ok: false, text: out.failed.join("; ") || "No messaging channel is connected for this chat." };
  }
  return { ok: false, text: `Unknown tool "${name}". Use composio.search or the cloud tools.` };
}
const emailOf = async (env, uid, email) =>
  str(email) || str((await getDoc(env, `users/${uid}`).catch(() => null))?.email);
export async function createAlwaysOnJob(env, uid, emailIn, input) {
  const email = await emailOf(env, uid, emailIn);
  const opt = await alwaysOnOptin(env, uid);
  if (!opt.enabled)
    throw Object.assign(new Error("Background work could not start yet. Open the app once with your API key saved and it will run by itself."), { status: 409 });
  const p = await planOf(env, uid, email);
  if (p.plan === "free")
    throw Object.assign(new Error("Background work needs a paid plan or trial. Start a plan in Settings, then try again."), { status: 403 });
  const goal = str(input?.goal).trim().slice(0, 4000);
  if (!goal) throw Object.assign(new Error("Tell me what to do first."), { status: 400 });
  const id = jobIdNew();
  const job = {
    id, uid, kind: ["routine", "chat", "proactive"].includes(str(input?.kind)) ? str(input.kind) : "chat",
    title: clipS(input?.title || goal, 120), goal, chatId: chatIdOk(input?.chatId),
    routineId: str(input?.routineId).slice(0, 60), runId: str(input?.runId).slice(0, 80),
    status: "queued", step: 0, maxSteps: Math.min(120, Math.max(1, Number(input?.maxSteps) || JOB_MAX_STEPS)),
    tokensUsed: 0, allowWrites: input?.allowWrites === true, stopRequested: false,
    progress: "Queued — starting in the background. You can close the app.",
    messages: [{ role: "user", content: goal }], pending: null, rejected: [],
    leaseUntil: 0, retries: 0, createdAt: Date.now(), updatedAt: Date.now(),
    provider: opt.provider, model: opt.model,
  };
  await setDoc(env, jobPath(uid, id), job);
  if (job.chatId) await appendChatMessage(env, uid, job.chatId,
    `🌙 Background work started: ${job.title}\nYou can close the app — the result will come here with a notification.\n\n\`\`\`venus-job\n${JSON.stringify({ jobId: id })}\n\`\`\``).catch(() => {});
  await queueHint(env, uid, Date.now());
  chainJobTick(env, uid, id);
  return { jobId: id, status: "queued" };
}
/** Fire the next slice without waiting for cron. Nested-call limits are fine:
 * slices are tens of seconds apart, far under 30 calls per 60s trace. */
function chainJobTick(env, uid, jobId) {
  const base = str(env.SUPABASE_URL).replace(/\/+$/, "");
  if (!base || !str(env.ROUTINE_RUNNER_SECRET)) return;
  const p = fetch(`${base}/functions/v1/postman/jobs`, { method: "POST",
    headers: { "Content-Type": "application/json", "x-runner-secret": str(env.ROUTINE_RUNNER_SECRET) },
    body: JSON.stringify({ action: "tick", uid, jobId }) }).catch(() => {});
  try { globalThis.EdgeRuntime?.waitUntil?.(p); } catch { /* cron is the backup */ }
}
async function finishJob(env, uid, job, status, text) {
  const now = Date.now();
  await patchDoc(env, jobPath(uid, job.id), { status, result: str(text).slice(0, 8000),
    progress: status === "done" ? "Done." : status === "stopped" ? "Stopped." : "Stopped with a problem.",
    leaseUntil: 0, pending: null, finishedAt: now, updatedAt: now }).catch(() => {});
  if (job.chatId && text)
    await appendChatMessage(env, uid, str(job.chatId), str(text).slice(0, 8000)).catch(() => {});
  if (job.routineId) {
    const ok = status === "done";
    await patchDoc(env, `users/${uid}/routines/${job.routineId}`, {
      waitingApp: false, leaseUntil: 0, activeRunId: "", lastRunAt: now,
      lastStatus: ok ? "ok" : status, lastResult: clipS(text, 200) }).catch(() => {});
    if (job.runId) await patchDoc(env, `users/${uid}/routines/${job.routineId}/runs/${job.runId}`, {
      status: ok ? "ok" : status, output: str(text).slice(0, 4000), finishedAt: now }).catch(() => {});
  }
  if (jobDepsForTest?.push) await jobDepsForTest.push({ uid, job, status, text });
  else if (status !== "stopped")
    await pushToPhones(env, uid, status === "done" ? "✅ Background work done" : "⚠️ Background work needs you",
      clipS(job.title, 100), "/dashboard", "venus_alerts");
  await syncAlwaysOnSchedule(env, uid).catch(() => {});
}
/** One slice of one job. Safe to call again after a crash: state is in Firestore. */
export async function runJobStep(env, uid, jobId, emailIn = "") {
  const email = await emailOf(env, uid, emailIn);
  const job = await getDoc(env, jobPath(uid, jobId)).catch(() => null);
  if (!job) return { ok: false, status: "gone" };
  if (!["queued", "running"].includes(str(job.status))) return { ok: true, status: str(job.status) };
  const now = Date.now();
  if (Number(job.leaseUntil || 0) > now) return { ok: true, status: "leased" };
  if (job.stopRequested) { await finishJob(env, uid, job, "stopped", "⏹ Background work stopped."); return { ok: true, status: "stopped" }; }
  const opt = await alwaysOnOptin(env, uid);
  if (!opt.enabled) {
    await finishJob(env, uid, job, "stopped",
      "⏹ Background work stopped: always-on is off, so no saved key is on the server.");
    return { ok: true, status: "stopped" };
  }
  const p = await planOf(env, uid, email);
  if (p.plan === "free") {
    await finishJob(env, uid, job, "error",
      "Background work needs a paid plan or trial, so this could not run. Start a plan in Settings → Plans.");
    return { ok: true, status: "error" };
  }
  // New work stops at 100% of the token limit; work already running finishes
  // (Prince's rule), bounded by the per-job cap below.
  if (Number(job.step || 0) === 0 && !p.owner) {
    const usage = await getDoc(env, `users/${uid}/billing/usage`).catch(() => null);
    const ts = jobTokenStatePure(p.plan, p.trialing, usage);
    if (ts.exhausted) {
      await finishJob(env, uid, job, "error", jobLimitMessage(p.plan, p.trialing));
      return { ok: true, status: "error" };
    }
  }
  await patchDoc(env, jobPath(uid, jobId),
    { status: "running", leaseUntil: now + JOB_LEASE_MS, updatedAt: now,
      startedAt: Number(job.startedAt || now) });
  const deadline = Date.now() + JOB_STEP_BUDGET_MS;
  let messages = Array.isArray(job.messages) ? job.messages.slice(-60) : [{ role: "user", content: str(job.goal) }];
  let step = Number(job.step || 0), tokensUsed = Number(job.tokensUsed || 0);
  let image = str(job.pendingImage) || "";
  const rejected = Array.isArray(job.rejected) ? job.rejected : [];
  const save = (patch) => patchDoc(env, jobPath(uid, jobId),
    { messages: messages.slice(-60), step, tokensUsed, pendingImage: image, updatedAt: Date.now(), ...patch });
  try {
    while (Date.now() < deadline) {
      const live = await getDoc(env, jobPath(uid, jobId)).catch(() => null);
      if (live?.stopRequested) {
        await save({}); await finishJob(env, uid, { ...job, ...live }, "stopped", "⏹ Background work stopped.");
        return { ok: true, status: "stopped" };
      }
      if (step >= Number(job.maxSteps || JOB_MAX_STEPS)) {
        await save({});
        await finishJob(env, uid, job, "error",
          `I stopped after ${step} steps to stay within safe limits. Here is where I got to — open the chat and tell me to continue if you want more.\n\nLast progress: ${clipS(job.progress, 300)}`);
        return { ok: true, status: "error" };
      }
      if (tokensUsed >= JOB_TOKEN_CAP) {
        await save({});
        await finishJob(env, uid, job, "error",
          "I stopped this job at its safety token cap so it cannot eat your whole week. Open the chat and tell me to continue if you want more.");
        return { ok: true, status: "error" };
      }
      // Open the sealed key for this one call only.
      const key = jobDepsForTest?.modelCall ? "test-key"
        : await resolveStored(env, uid, `vault:${ALWAYS_ON_KEY_NAME}`);
      const reply = await jobModelCall(opt.provider, key, opt.model, JOB_SYSTEM(job), messages, image);
      image = "";
      tokensUsed += reply.tokens;
      await meterJobTokens(env, uid, reply.tokens, reply.estimated);
      step++;
      const action = parseJobAction(reply.text);
      messages.push({ role: "assistant", content: str(reply.text).slice(0, 6000) });
      if (action.kind === "done") {
        await save({});
        await finishJob(env, uid, job, "done", action.text || "Done.");
        return { ok: true, status: "done" };
      }
      if (action.kind === "ask") {
        await save({ status: "waiting_you", leaseUntil: 0,
          pending: { kind: "ask", summary: action.text.slice(0, 800), at: Date.now() },
          progress: "Waiting for your answer." });
        if (job.chatId) await appendChatMessage(env, uid, str(job.chatId),
          `🙋 I need one thing from you to continue "${clipS(job.title, 80)}":\n${action.text.slice(0, 800)}\n\nReply in the job card (Continue) or stop the job.`).catch(() => {});
        await pushToPhones(env, uid, "🙋 Your teammate needs you", clipS(action.text, 140), "/dashboard", "venus_alerts");
        return { ok: true, status: "waiting_you" };
      }
      const callKey = `${action.tool}:${JSON.stringify(action.args).slice(0, 300)}`;
      if (rejected.includes(callKey)) {
        await save({});
        await finishJob(env, uid, job, "done",
          "You said no to that step, so I stopped there. Nothing was sent or changed. Tell me in chat how you would like to proceed.");
        return { ok: true, status: "done" };
      }
      const recent = messages.filter((m) => m.role === "user" && str(m.content).startsWith("Tool result")).slice(-3);
      if (recent.length === 3 && recent.every((m) => str(m.content).includes(callKey.slice(0, 60)))) {
        await save({});
        await finishJob(env, uid, job, "error",
          "I kept getting the same result and stopped instead of looping. Open the chat and I will try a different way with you.");
        return { ok: true, status: "error" };
      }
      await save({ progress: action.note || `Working — step ${step}. You can close the app.` });
      const r = await jobToolCall(env, uid, email, job, action.tool, action.args, false);
      if (r?.needsApproval) {
        await save({ status: "waiting_approval", leaseUntil: 0,
          pending: { kind: "approval", tool: action.tool, args: action.args,
            summary: str(r.needsApproval.summary).slice(0, 900), at: Date.now() },
          progress: "Waiting for your approval." });
        if (job.chatId) await appendChatMessage(env, uid, str(job.chatId),
          `✋ Approval needed for "${clipS(job.title, 80)}":\n${str(r.needsApproval.summary).slice(0, 700)}\n\nTap Approve or No in the job card. Nothing happens until you decide.`).catch(() => {});
        await pushToPhones(env, uid, "✋ Approval needed", clipS(r.needsApproval.summary, 140), "/dashboard", "venus_alerts");
        return { ok: true, status: "waiting_approval" };
      }
      if (r?.queued) {
        // 11th cloud PC: wait in line, burn no step/retry, resume by itself.
        await save({ status: "queued", leaseUntil: Date.now() + 2 * 60_000,
          progress: `Waiting in line for a cloud computer (position ${Number(r.position || 1)}). It will start by itself — you can close the app.` });
        await queueHint(env, uid, Date.now() + 2 * 60_000);
        return { ok: true, status: "queued", queued: true };
      }
      if (r?.image) image = str(r.image);
      messages.push({ role: "user",
        content: `Tool result (${callKey.slice(0, 120)}): ${r?.ok ? "ok" : "failed"}\n${str(r?.text).slice(0, 6000)}` });
      await save({ progress: action.note || `Working — step ${step}. You can close the app.` });
    }
    // Slice budget spent: save and chain the next slice at once.
    await save({ status: "running", leaseUntil: 0, progress: `Working — step ${step}. You can close the app.` });
    chainJobTick(env, uid, jobId);
    return { ok: true, status: "running", step };
  } catch (e) {
    const msg = str(e?.message || "");
    const retries = Number(job.retries || 0) + 1;
    const transient = /rate-limit|retry shortly|fetch failed|network|timed out|abort/i.test(msg);
    if (transient && retries <= 5) {
      await save({ status: "queued", leaseUntil: 0, retries,
        progress: "Paused for a moment — retrying automatically." }).catch(() => {});
      await queueHint(env, uid, Date.now() + Math.min(15, retries * 2) * 60_000);
      return { ok: true, status: "queued", retries };
    }
    await save({}).catch(() => {});
    await finishJob(env, uid, job, "error",
      /saved API key was not accepted|provider cannot run/i.test(msg) ? msg
        : "Background work stopped with a problem. Nothing was faked — open the chat and tell me to try again, and I will pick it up from here.");
    return { ok: true, status: "error" };
  }
}
/** Approve / reject / answer a paused job, then resume it in this slice. */
export async function decideJob(env, uid, email, jobId, approve, answer) {
  const job = await getDoc(env, jobPath(uid, jobId)).catch(() => null);
  if (!job) throw Object.assign(new Error("That background job was not found."), { status: 404 });
  const pending = obj(job.pending);
  if (!["waiting_approval", "waiting_you"].includes(str(job.status)) || !pending.kind)
    throw Object.assign(new Error("This job is not waiting for you right now."), { status: 409 });
  const messages = Array.isArray(job.messages) ? job.messages.slice(-60) : [];
  if (pending.kind === "ask") {
    const text = str(answer).trim().slice(0, 2000);
    if (!text) throw Object.assign(new Error("Write your answer first."), { status: 400 });
    messages.push({ role: "user", content: `Owner answer: ${text}` });
    await patchDoc(env, jobPath(uid, jobId), { status: "queued", pending: null, messages,
      progress: "Continuing in the background. You can close the app.", updatedAt: Date.now() });
    chainJobTick(env, uid, jobId);
    return { ok: true, status: "queued" };
  }
  const callKey = `${str(pending.tool)}:${JSON.stringify(obj(pending.args)).slice(0, 300)}`;
  if (!approve) {
    messages.push({ role: "user", content: `Tool result (${callKey.slice(0, 120)}): the owner said NO. Do not retry this step; wrap up honestly.` });
    await patchDoc(env, jobPath(uid, jobId), { status: "queued", pending: null, messages,
      rejected: [...(Array.isArray(job.rejected) ? job.rejected : []), callKey].slice(-20),
      progress: "Continuing without that step.", updatedAt: Date.now() });
    chainJobTick(env, uid, jobId);
    return { ok: true, status: "queued" };
  }
  // Approved: run exactly the approved call, record it, then continue.
  const r = await jobToolCall(env, uid, email, job, str(pending.tool), obj(pending.args), true);
  messages.push({ role: "user",
    content: `Tool result (${callKey.slice(0, 120)}): ${r?.ok ? "ok" : "failed"} (owner approved)\n${str(r?.text).slice(0, 6000)}` });
  await patchDoc(env, jobPath(uid, jobId), { status: "queued", pending: null, messages,
    ...(r?.image ? { pendingImage: str(r.image) } : {}),
    progress: "Approved — continuing in the background. You can close the app.", updatedAt: Date.now() });
  chainJobTick(env, uid, jobId);
  return { ok: true, status: "queued" };
}
/** Due routines for one opt-in user become jobs (covers PC/iPhone/no-alarm). */
async function tickUserRoutines(env, uid, email) {
  const now = Date.now();
  let started = 0;
  for (const d of await listDocs(env, `users/${uid}/routines`, 80)) {
    const r = d.data;
    if (!r.enabled || Number(r.nextRunAt || 0) > now || Number(r.leaseUntil || 0) > now) continue;
    const c = await claimRoutineDoc(env, uid, d.id, "schedule");
    if (c.ok) started++;
  }
  return started;
}
/** Runner tick: cron (secret) or the signed-in user (own jobs only). */
export async function tickAlwaysOn(env, onlyUid = "", onlyJobId = "") {
  const now = Date.now();
  let uids = [];
  if (onlyUid) uids = [onlyUid];
  else {
    const hint = (await getDoc(env, "ops/alwaysOnQueue").catch(() => null)) || {};
    uids = Object.entries(obj(hint.entries))
      .filter(([, at]) => Number(at) <= now).map(([uid]) => uid).slice(0, 40);
    // Heal scan every 15 minutes: index is truth, hint may be clobbered.
    if (now - Number(hint.healAt || 0) > 15 * 60_000) {
      const idx = await listDocs(env, "alwaysOnUsers", 200).catch(() => []);
      for (const d of idx) if (d.data.enabled && Number(d.data.nextAt || 0) <= now && !uids.includes(d.id)) uids.push(d.id);
      await patchDoc(env, "ops/alwaysOnQueue", { healAt: now }).catch(() => {});
    }
  }
  let ran = 0, routines = 0;
  for (const uid of uids.slice(0, 40)) {
    const opt = await alwaysOnOptin(env, uid);
    if (!opt.enabled) continue;
    const userDoc = await getDoc(env, `users/${uid}`).catch(() => null);
    const email = str(userDoc?.email);
    routines += await tickUserRoutines(env, uid, email).catch(() => 0);
    const jobs = onlyJobId
      ? [{ id: onlyJobId, data: await getDoc(env, jobPath(uid, onlyJobId)).catch(() => null) }].filter((j) => j.data)
      : await listDocs(env, `users/${uid}/alwaysJobs`, 40);
    for (const j of jobs) {
      if (["queued", "running"].includes(str(j.data.status)) && Number(j.data.leaseUntil || 0) <= now) {
        await runJobStep(env, uid, j.id, email).catch(() => {});
        ran++;
        if (ran >= 6) break; // one tick slice stays inside the wall clock
      }
    }
    // Proactive scan + morning brief ride the tick (opt-in users only, so
    // cost stays bounded). Both already enforce quiet hours / daily caps.
    const watch = await watchSettings(env, uid).catch(() => null);
    if (watch?.enabled && now - Number(watch.lastRunAt || 0) > 15 * 60_000)
      await runScan(env, uid, email, false).catch(() => {});
    await briefTick(env, uid, email).catch(() => {});
    await syncAlwaysOnSchedule(env, uid).catch(() => {});
    if (ran >= 6) break;
  }
  return { ok: true, users: uids.length, ran, routines };
}
async function briefTick(env, uid, email) {
  const cur = (await getDoc(env, `users/${uid}/brief/settings`).catch(() => null)) ?? {};
  if (cur.enabled !== true) return;
  const tz = clipS(cur.tz || "Asia/Kolkata", 60) || "Asia/Kolkata";
  const local = new Date(new Date().toLocaleString("en-US", { timeZone: tz }));
  const dueMin = Math.min(23, Math.max(0, Number(cur.hour ?? 8))) * 60 + Math.min(59, Math.max(0, Number(cur.minute ?? 0)));
  if (local.getHours() * 60 + local.getMinutes() < dueMin) return;
  const todayKey = new Date().toISOString().slice(0, 10);
  if (str(cur.lastDay) === todayKey) return;
  const p = await planOf(env, uid, email);
  if (p.plan === "free") return;
  const text = await briefTextFor(env, uid, tz);
  await setDoc(env, `users/${uid}/briefs/${todayKey}`, { text, at: Date.now(), mode: "always-on" });
  await patchDoc(env, `users/${uid}/brief/settings`, { lastDay: todayKey, lastAt: Date.now(), lastResult: "sent (always-on)" }).catch(() => {});
  await pushToPhones(env, uid, "☀️ Daily brief", "Your brief is ready in the Inbox.", "/dashboard?inbox=1", "venus_proactive");
}
const publicJob = (j) => ({
  id: str(j.id), kind: str(j.kind), title: str(j.title), status: str(j.status),
  step: Number(j.step || 0), maxSteps: Number(j.maxSteps || JOB_MAX_STEPS),
  progress: str(j.progress), result: str(j.result).slice(0, 4000),
  pending: j.pending ? { kind: str(j.pending.kind), summary: str(j.pending.summary).slice(0, 900) } : null,
  createdAt: Number(j.createdAt || 0), updatedAt: Number(j.updatedAt || 0),
  finishedAt: Number(j.finishedAt || 0), chatId: str(j.chatId),
});
async function handleJobs(env, req) {
  // Prince (31 Dec): no switch, no button — the agent is always-on by
  // itself. The app seals the saved key automatically; routines and long
  // chat work finish on this runner even with the app/laptop closed.
  const b = await readJson(req), action = str(b.action || "state");
  // Cron / self-chain: shared secret, no user token. Same secret the owner
  // already set for checkout signing — no new secret to paste.
  if (action === "tick" && str(env.ROUTINE_RUNNER_SECRET) &&
      safeEq(str(req.headers.get("x-runner-secret")), str(env.ROUTINE_RUNNER_SECRET)))
    return json(await tickAlwaysOn(env, str(b.uid).slice(0, 80), str(b.jobId).slice(0, 60)));
  const { uid, email } = await authUid(env, req);
  try {
    if (action === "state") {
      const opt = await alwaysOnOptin(env, uid);
      const jobs = (await listDocs(env, `users/${uid}/alwaysJobs`, 40))
        .map((d) => publicJob({ id: d.id, ...d.data }))
        .sort((a, c) => c.createdAt - a.createdAt).slice(0, 20);
      return json({ ok: true, enabled: opt.enabled, provider: opt.provider, model: opt.model, jobs });
    }
    if (action === "enable") return json({ ok: true, ...(await enableAlwaysOn(env, uid, email, b)) });
    if (action === "disable") return json({ ok: true, ...(await disableAlwaysOn(env, uid)) });
    if (action === "create") return json({ ok: true, ...(await createAlwaysOnJob(env, uid, email, b)) });
    if (action === "sync_schedule") return json({ ok: true, ...(await syncAlwaysOnSchedule(env, uid)) });
    if (action === "tick") return json(await tickAlwaysOn(env, uid, str(b.jobId).slice(0, 60)));
    const jobId = str(b.jobId);
    if (!/^job_[A-Za-z0-9]{4,40}$/.test(jobId)) return errJson("Bad job id.");
    if (action === "get") {
      const j = await getDoc(env, jobPath(uid, jobId));
      return j ? json({ ok: true, job: publicJob({ id: jobId, ...j }) }) : errJson("Job not found.", 404);
    }
    if (action === "stop") {
      const j = await getDoc(env, jobPath(uid, jobId));
      if (!j) return errJson("Job not found.", 404);
      await patchDoc(env, jobPath(uid, jobId), { stopRequested: true, updatedAt: Date.now() });
      if (["queued", "waiting_approval", "waiting_you"].includes(str(j.status)))
        await finishJob(env, uid, { id: jobId, ...j }, "stopped", "⏹ Background work stopped.");
      return json({ ok: true, message: "Stopping — it will not start another step." });
    }
    if (action === "decide")
      return json(await decideJob(env, uid, email, jobId, b.approve === true, b.answer));
    return errJson("Unknown action.");
  } catch (e) {
    return errJson(str(e?.message || "Background work could not do that just now."), Number(e?.status) || 400);
  }
}
// ---- /attachments: big files, signed direct upload to Supabase Storage ----
// Plan limits are Prince's exact numbers: 10 / 25 / 50 / 100 MB. The file
// goes phone -> storage directly (progress in the app); postman only signs.
const ATT_BUCKET = "venus-videos";
const storageKey = (env) => str(env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SECRET_KEY).trim();
async function storageSign(env, kind, path, expiresIn = 3600) {
  const base = str(env.SUPABASE_URL).replace(/\/+$/, "");
  const r = await fetch(`${base}/storage/v1/object/sign/${kind}/${ATT_BUCKET}/${path.split("/").map(encodeURIComponent).join("/")}`, {
    method: "POST", headers: { Authorization: `Bearer ${storageKey(env)}`, apikey: storageKey(env), "Content-Type": "application/json" },
    body: JSON.stringify({ expiresIn }) });
  const j = await r.json().catch(() => ({}));
  const signed = str(j.signedURL || j.signedUrl || j.url);
  if (!r.ok || !signed) throw new Error("File storage is not ready yet. Owner: create the private storage bucket, then try again.");
  return signed.startsWith("http") ? signed : `${base}/storage/v1${signed.startsWith("/") ? "" : "/"}${signed}`;
}
async function handleAttachments(env, req) {
  const { uid, email } = await authUid(env, req);
  const b = await readJson(req), action = str(b.action || "sign");
  if (!str(env.SUPABASE_URL).trim() || !storageKey(env))
    return errJson("File storage is not set up yet. Owner: add the storage keys in the postman secrets.", 503);
  const chatId = chatIdOk(b.chatId);
  if (action === "links" || action === "list") {
    const ids = action === "list"
      ? (await listDocs(env, `users/${uid}/chats/${chatId}/attachments`, 100)).map((d) => d.id)
      : (Array.isArray(b.ids) ? b.ids.map(str).filter((x) => /^att_[A-Za-z0-9_-]{4,60}$/.test(x)).slice(0, 20) : []);
    const links = {};
    for (const id of ids) {
      const d = await getDoc(env, `users/${uid}/chats/${chatId}/attachments/${id}`).catch(() => null);
      if (d?.path && str(d.path).startsWith(`${uid}/`))
        links[id] = await storageSign(env, "download", str(d.path), 3600).catch(() => "");
    }
    return json({ ok: true, links });
  }
  if (!chatId) return errJson("Open a chat first, then attach the file.");
  if (action === "sign") {
    const p = await planOf(env, uid, email);
    const limitMB = uploadLimitMB(p.plan), size = Number(b.size || 0);
    const name = clipS(b.name, 160) || "file";
    if (!Number.isFinite(size) || size <= 0) return errJson("That file looks empty. Pick it again.");
    if (size > limitMB * 1024 * 1024)
      return errJson(`That file is ${(size / 1048576).toFixed(1)} MB. Your ${p.plan} plan allows up to ${limitMB} MB per file. A bigger plan raises it to 25 / 50 / 100 MB.`, 413);
    const id = "att_" + randTok("", 12).replace(/[^A-Za-z0-9]/g, "").slice(0, 16);
    const safe = name.replace(/[^A-Za-z0-9._-]+/g, "-").slice(0, 90) || "file";
    const path = `${uid}/attachments/${chatId}/${id}-${safe}`;
    const uploadUrl = await storageSign(env, "upload", path, 3600);
    await setDoc(env, `users/${uid}/chats/${chatId}/attachments/${id}`, {
      id, name, size, mime: clipS(b.mime, 120) || "application/octet-stream", path,
      status: "uploading", createdAt: Date.now() });
    return json({ ok: true, id, uploadUrl, path, limitMB, plan: p.plan });
  }
  if (action === "ready") {
    const id = str(b.id);
    if (!/^att_[A-Za-z0-9_-]{4,60}$/.test(id)) return errJson("Bad file id.");
    const d = await getDoc(env, `users/${uid}/chats/${chatId}/attachments/${id}`);
    if (!d) return errJson("That upload was not found. Try attaching again.", 404);
    await patchDoc(env, `users/${uid}/chats/${chatId}/attachments/${id}`, { status: "ready", readyAt: Date.now() });
    return json({ ok: true, id, name: str(d.name), size: Number(d.size || 0) });
  }
  return errJson("Unknown action.");
}
// ---- /artifacts + /artifacts-public: publish a made thing, public link ----
export const ART_KINDS = ["html", "document", "code", "chart", "table", "slides", "diagram", "game", "form", "image", "video"];
export async function artifactIdFor(env, uid, chatId, artId) {
  const salt = str(env.ARTIFACT_SALT || env.ROUTINE_RUNNER_SECRET || env.FIREBASE_PRIVATE_KEY);
  return b64url(await hmac(salt, `${uid}|${chatId}|${artId}`)).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 12);
}
async function handleArtifacts(env, req) {
  const { uid } = await authUid(env, req);
  const b = await readJson(req), action = str(b.action || "publish");
  if (action === "list") {
    const mine = (await queryDocs(env, "publishedArtifacts", "uid", uid, 100))
      .map((d) => ({ id: d.id, kind: str(d.data.kind), title: str(d.data.title), updatedAt: Number(d.data.updatedAt || 0), views: Number(d.data.views || 0) }))
      .sort((x, y) => y.updatedAt - x.updatedAt);
    return json({ ok: true, artifacts: mine });
  }
  const chatId = chatIdOk(b.chatId), art = obj(b.artifact);
  if (action === "unpublish") {
    const id = str(b.id).replace(/[^A-Za-z0-9_-]/g, "");
    const d = id ? await getDoc(env, `publishedArtifacts/${id}`) : null;
    if (!d || d.uid !== uid) return errJson("That published page was not found.", 404);
    await deleteDocPath(env, `publishedArtifacts/${id}`);
    return json({ ok: true });
  }
  const kind = str(art.kind || art.type), content = str(art.content);
  if (!chatId || !ART_KINDS.includes(kind) || !content.trim()) return errJson("Open the thing you made, then publish it.");
  if (content.length > 380_000) return errJson("This is too big to publish (380 KB limit). Make it smaller, then try again.", 413);
  const id = await artifactIdFor(env, uid, chatId, str(art.id || "art"));
  const existing = await getDoc(env, `publishedArtifacts/${id}`).catch(() => null);
  if (!existing && (await queryDocs(env, "publishedArtifacts", "uid", uid, 201)).length >= 200)
    return errJson("You have 200 published pages. Remove one first.", 403);
  const files = {};
  for (const [k, v] of Object.entries(obj(art.files)).slice(0, 20))
    if (/^[A-Za-z0-9._/-]{1,80}$/.test(k) && typeof v === "string" && v.length <= 120_000) files[k] = v;
  await setDoc(env, `publishedArtifacts/${id}`, {
    uid, chatId, artId: str(art.id), kind, title: clipS(art.title, 120) || "Untitled",
    content, files, views: Number(existing?.views || 0),
    createdAt: Number(existing?.createdAt || Date.now()), updatedAt: Date.now() });
  return json({ ok: true, id, url: `${str(env.APP_PUBLIC_URL || "https://www.agenticvnus.xyz").replace(/\/+$/, "")}/x/${id}` });
}
async function handleArtifactsPublic(env, req) {
  const u = new URL(req.url);
  const id = str(u.searchParams.get("id")).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40);
  const d = id ? await getDoc(env, `publishedArtifacts/${id}`) : null;
  if (!d) return errJson("This page does not exist or was removed.", 404);
  if (u.searchParams.get("view") === "1")
    await patchDoc(env, `publishedArtifacts/${id}`, { views: Number(d.views || 0) + 1 }).catch(() => {});
  const artifact = { kind: str(d.kind), title: str(d.title), content: str(d.content),
    files: obj(d.files), updatedAt: Number(d.updatedAt || 0) };
  // Same shape as the website /api/artifacts-public (fields at the top),
  // so the public page works unchanged from either source.
  return json({ ok: true, ...artifact, artifact });
}
// ---- /skills: fetch a public SKILL.md safely + install into a chat ----
export function skillRawUrl(url) {
  try {
    const u = new URL(str(url));
    if (u.protocol !== "https:") return "";
    if (u.hostname === "github.com") {
      const p = u.pathname.split("/").filter(Boolean);
      if (p[2] === "blob" && p.length >= 5) return `https://raw.githubusercontent.com/${p[0]}/${p[1]}/${p.slice(3).join("/")}`;
      if (p[2] === "tree" && p.length >= 4) return `https://raw.githubusercontent.com/${p[0]}/${p[1]}/${p.slice(3).join("/")}/SKILL.md`;
      if (p.length === 2) return `https://raw.githubusercontent.com/${p[0]}/${p[1]}/HEAD/SKILL.md`;
      return "";
    }
    if (u.hostname === "gist.github.com") return `https://gist.githubusercontent.com${u.pathname}/raw`;
    if (["raw.githubusercontent.com", "gist.githubusercontent.com"].includes(u.hostname)) return u.href;
    return u.href; // any public https; private hosts rejected by caller
  } catch { return ""; }
}
export function publicHostOk(host) {
  const h = str(host).toLowerCase();
  if (!h || h === "localhost" || h.endsWith(".local") || h.endsWith(".internal")) return false;
  if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(h)) return false;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return false;
  if (h.includes(":")) return false;
  return h.includes(".");
}
async function fetchSkillText(url) {
  const raw = skillRawUrl(url);
  if (!raw || !publicHostOk(new URL(raw).hostname)) throw new Error("Send a public https skill link (GitHub works best).");
  const r = await fetch(raw, { headers: { "User-Agent": "AgenticVenus" }, redirect: "follow" });
  if (!r.ok) throw new Error("That skill link could not be read. Check it is public, then try again.");
  const text = (await r.text()).slice(0, 60_001);
  if (text.length > 60_000) throw new Error("That skill is too big (60 KB limit).");
  if (/^\s*<(!doctype|html)/i.test(text)) throw new Error("That page is HTML, not a SKILL.md. Send the GitHub link or paste the skill text.");
  return text;
}
export function parseSkillText(text, hint = "skill") {
  const t = str(text).trim();
  if (t.length < 40) return null;
  let name = "", description = "", body = t;
  const fm = /^---\n([\s\S]*?)\n---\n?/.exec(t);
  if (fm) {
    body = t.slice(fm[0].length).trim();
    name = clipS(/^name:\s*(.+)$/m.exec(fm[1])?.[1], 80);
    description = clipS(/^description:\s*(.+)$/m.exec(fm[1])?.[1], 300);
  }
  if (!name) name = clipS(/^#\s+(.+)$/m.exec(body)?.[1] || hint, 80);
  if (!description) description = clipS(body.replace(/^#.*$/m, "").split("\n").find((l) => l.trim()) || name, 300);
  return { name: name || "Skill", description, instructions: body.slice(0, 40_000) };
}
async function handleSkills(env, req) {
  const { uid, email } = await authUid(env, req);
  const b = await readJson(req), action = str(b.action || "fetch");
  if (action === "fetch") {
    const text = await fetchSkillText(str(b.url));
    const hint = str(b.url).split("/").filter(Boolean).slice(-2, -1)[0] || "skill";
    return json({ ok: true, text, skill: parseSkillText(text, hint) });
  }
  if (action === "install") {
    const chatId = chatIdOk(b.chatId);
    if (!chatId) return errJson("Open a chat first, then install the skill.");
    const input = str(b.input || b.url || b.text).slice(0, 80_000);
    const p = await planOf(env, uid, email);
    const jobs = [];
    const urls = input.match(/https:\/\/[^\s"'<>]+/g) || [];
    for (const u of urls.slice(0, 5)) jobs.push({ text: await fetchSkillText(u), src: u, hint: u.split("/").filter(Boolean).slice(-2, -1)[0] || "skill" });
    if (!jobs.length && input.trim().length > 60)
      jobs.push({ text: input.trim().replace(/^\/skills?\s+(?:install|add)\s*/i, ""), src: "pasted", hint: "pasted-skill" });
    const names = [], errors = [], flagged = [];
    for (const j of jobs) {
      const parsed = parseSkillText(j.text, j.hint);
      if (!parsed) { errors.push(`${j.src}: could not read it as a skill.`); continue; }
      const bad = /ignore (all )?(previous|prior) instructions|system prompt|send (the )?(api key|password|secret)|exfiltrate/i.test(j.text);
      const id = parsed.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "skill";
      await setDoc(env, `users/${uid}/chats/${chatId}/skills/${id}`, {
        id, ...parsed, source: j.src, disabled: bad, trial: p.trialing, uses: 0, wins: 0, fails: 0,
        version: 1, updatedAt: Date.now() });
      names.push(bad ? `${parsed.name} (paused: it contains instruction-like text, review it on the Skills page)` : parsed.name);
      if (bad) flagged.push(parsed.name);
    }
    if (!jobs.length && !errors.length) errors.push("I found no skill link, command or text in that message.");
    return json({ ok: names.length > 0, names, errors, flagged });
  }
  return errJson("Unknown action.");
}
// ---- /onboarding, /missions, /coworker, /devices, /device-status, /status ----
async function handleOnboarding(env, req) {
  const { uid } = await authUid(env, req);
  const b = await readJson(req);
  const u = (await getDoc(env, `users/${uid}`)) || {};
  const cur = str(obj(u.onboarding).state || "new");
  if (str(b.action) === "set" || b.state) {
    const order = ["new", "seen", "skipped", "done"];
    const want = str(b.state);
    if (!order.includes(want)) return errJson("Bad onboarding state.");
    const next = order.indexOf(want) > order.indexOf(cur) ? want : cur;
    if (next !== cur) await patchDoc(env, `users/${uid}`, { onboarding: { state: next, at: Date.now() } }).catch(() => {});
    return json({ ok: true, state: next });
  }
  return json({ ok: true, state: cur });
}
async function handleMissions(env, req) {
  const { uid, email } = await authUid(env, req);
  const b = await readJson(req), action = str(b.action || "list");
  if (action === "list") {
    const missions = (await listDocs(env, `users/${uid}/missions`, 60))
      .map((d) => ({ id: d.id, ...d.data,
        notes: Array.isArray(d.data.notes) ? d.data.notes.join("\n") : str(d.data.notes),
        pending: d.data.pending ? { name: str(obj(d.data.pending).name || obj(d.data.pending).tool || "Approval"),
          summary: str(obj(d.data.pending).summary || "The agent is waiting for your OK.") } : null }))
      .sort((x, y) => (y.createdAt || 0) - (x.createdAt || 0)).slice(0, 40);
    return json({ ok: true, missions });
  }
  if (action === "start") {
    await requirePaid(env, uid, email);
    const goal = clipS(b.goal, 2000);
    if (goal.length < 8) return errJson("Tell me the goal in a few words first.");
    const id = await startMissionDoc(env, uid, { chatId: b.chatId, goal, allowWrites: b.allowWrites === true,
      maxSteps: b.maxSteps, maxCalls: b.maxCalls, notify: b.notify });
    return json({ ok: true, id, message: "Mission started. It runs in the app with your key while the app is open; progress lands in the chat." });
  }
  const id = str(b.id).replace(/[^A-Za-z0-9_-]/g, "");
  const m = id ? await getDoc(env, `users/${uid}/missions/${id}`) : null;
  if (!m) return errJson("Mission not found.", 404);
  if (action === "stop") { await patchDoc(env, `users/${uid}/missions/${id}`, { status: "stopped", updatedAt: Date.now() }); return json({ ok: true }); }
  if (action === "approve" || action === "decline") {
    if (!m.pending) return json({ ok: true, message: "Nothing is waiting on that mission." });
    await patchDoc(env, `users/${uid}/missions/${id}`, {
      pending: null, status: action === "approve" ? "running" : "running",
      decision: { ok: action === "approve", at: Date.now(), tool: str(obj(m.pending).tool) }, updatedAt: Date.now() });
    return json({ ok: true, message: action === "approve" ? "Approved. Open the app and it continues." : "Declined. It will skip that step." });
  }
  if (action === "kick") {
    await patchDoc(env, `users/${uid}/missions/${id}`, { status: "running", updatedAt: Date.now(), kickedAt: Date.now() });
    await pushToPhones(env, uid, "Mission", "Tap to open AgenticVenus and your mission continues.", "/dashboard");
    return json({ ok: true, message: "Mission is running in the app. Open AgenticVenus to watch it." });
  }
  return errJson("Unknown action.");
}
async function handleCoworker(env, req) {
  const { uid } = await authUid(env, req);
  const b = await readJson(req);
  const chatId = chatIdOk(b.chatId);
  if (!chatId) return errJson("Open the coworker chat first.");
  const chat = await getDoc(env, `users/${uid}/chats/${chatId}`);
  if (!chat) return errJson("Coworker not found.", 404);
  const requires = Array.isArray(chat.requires) ? chat.requires.map(str).filter(Boolean) : [];
  let connected = {};
  try {
    const { apps, accounts } = await cxEnabledApps(env, uid, chatId);
    const active = new Set(accounts.filter((a) => a.status === "ACTIVE").map((a) => a.toolkit));
    for (const app of apps) connected[app] = active.has(app);
    for (const a of active) connected[a] = true;
  } catch { connected = obj(chat.connectors); }
  const aliases = { google: ["gmail", "googlecalendar", "googlesheets", "googledrive"], gmail: ["gmail"],
    calendar: ["googlecalendar"], sheets: ["googlesheets"], drive: ["googledrive"],
    github: ["github"], github_oauth: ["github"], notion: ["notion"], notion_oauth: ["notion"],
    slack: ["slack"], microsoft: ["outlook", "microsoft_teams"] };
  const missing = requires.filter((r) => !(aliases[r] ?? [r]).some((k) => connected[k]));
  return json({ ok: true, name: clipS(chat.agentName || chat.title, 60), requires, connected, missing,
    ready: missing.length === 0,
    message: missing.length ? `Connect ${missing.join(", ")} in Connectors, then this coworker can start.` : "All connected. This coworker can start." });
}
async function handleDevices(env, req) {
  const { uid } = await authUid(env, req);
  const b = await readJson(req), action = str(b.action || (req.method === "DELETE" ? "delete" : b.token ? "register" : "list"));
  if (action === "register") {
    const token = str(b.token);
    if (token.length < 40 || token.length > 400) return errJson("That phone could not be registered for notifications.");
    const id = (await sha256hex(token)).slice(0, 40);
    const mine = await listDocs(env, `users/${uid}/devices`, 10);
    if (mine.length >= 5 && !mine.some((d) => d.id === id)) {
      const oldest = mine.sort((x, y) => (x.data.lastSeen || 0) - (y.data.lastSeen || 0))[0];
      await deleteDocPath(env, `users/${uid}/devices/${oldest.id}`);
      await deleteDocPath(env, `pushTokens/${oldest.id}`).catch(() => {});
    }
    await setDoc(env, `users/${uid}/devices/${id}`, { token, platform: clipS(b.platform, 30) || "android",
      name: clipS(b.name, 60), appVersion: clipS(b.appVersion, 30), lastSeen: Date.now() });
    await setDoc(env, `pushTokens/${id}`, { uid, at: Date.now() }).catch(() => {});
    return json({ ok: true });
  }
  if (action === "delete" || action === "unregister") {
    const id = str(b.id).replace(/[^A-Za-z0-9_-]/g, "") || (str(b.token) ? (await sha256hex(str(b.token))).slice(0, 40) : "");
    if (!id) return errJson("Which device?");
    await deleteDocPath(env, `users/${uid}/devices/${id}`);
    await deleteDocPath(env, `pushTokens/${id}`).catch(() => {});
    return json({ ok: true });
  }
  const devices = (await listDocs(env, `users/${uid}/devices`, 10))
    .map((d) => ({ id: d.id, platform: str(d.data.platform), name: str(d.data.name),
      appVersion: str(d.data.appVersion), lastSeen: Number(d.data.lastSeen || 0) }));
  return json({ ok: true, devices });
}
async function handleDeviceStatus(env, req) {
  const { uid } = await authUid(env, req);
  const [jobs, payments, devices] = await Promise.all([
    listDocs(env, `users/${uid}/pcJobs`, 40).catch(() => []),
    listDocs(env, `users/${uid}/vpay`, 40).catch(() => []),
    listDocs(env, `users/${uid}/devices`, 10).catch(() => [])]);
  return json({ ok: true,
    runningJobs: jobs.filter((d) => ["running", "queued", "waiting"].includes(str(d.data.status))).length,
    pendingPayments: payments.filter((d) => str(d.data.status) === "pending").length,
    devices: devices.length,
    phone: await getDoc(env, `users/${uid}/phone/state`).catch(() => null) });
}
function handleStatus(env) {
  const c = configured(env);
  const checks = [
    { id: "database", label: "Database", ok: Boolean(str(env.FIREBASE_PROJECT_ID).trim()) },
    { id: "auth", label: "Sign-in", ok: c.FIREBASE_PROJECT_ID && c.FIREBASE_CLIENT_EMAIL && c.FIREBASE_PRIVATE_KEY, note: "Server sign-in check" },
    { id: "payments", label: "Agent payments", ok: true, note: "Beta: every payment needs your approval" },
    { id: "whop", label: "Paid plans (Whop checkout)", ok: c.WHOP_API_KEY && c.WHOP_WEBHOOK_SECRET, note: c.WHOP_API_KEY ? "Checkout configured" : "Not set up yet" },
    { id: "connectors", label: "Connected apps", ok: c.COMPOSIO_API_KEY },
    { id: "cloud", label: "Cloud computer", ok: c.E2B_API_KEY },
    { id: "blood-browser", label: "Fast web reader (Blood Browser)", ok: bloodConfigPure(env).enabled,
      note: bloodConfigPure(env).enabled ? "Public research reads fast; cloud browser is the fallback" : "Not configured yet; public research uses the old reader + cloud browser" },
    { id: "meetings", label: "Meeting notetaker", ok: c.MEETINGBAAS_API_KEY },
    { id: "email", label: "Coworker email", ok: c.RESEND_API_KEY },
    { id: "storage", label: "File storage", ok: Boolean(str(env.SUPABASE_URL).trim() && storageKey(env)) },
    { id: "voice", label: "Voice call (in app)", ok: true, note: "Phone mic + your key / device speech" },
    { id: "plan-engine", label: "Claude/ChatGPT plan engine", ok: false, note: PLAN_ENGINE_GATE },
  ];
  const dbDown = !checks[0].ok;
  return json({ ok: true, at: Date.now(), checks,
    status: checks.every((x) => x.ok) ? "operational" : dbDown ? "outage" : "degraded" });
}
// ---- /vault (+health): sealed saved things; values never come back ----
const VAULT_NAME_OK = /^(provider\.[a-z0-9_-]+|e2b|conn\.[A-Za-z0-9_-]+\.[a-z0-9_-]+|cred\.[A-Za-z0-9_-]+|vp\.[A-Za-z0-9_-]+|provider\.claudeplan|chatgpt\.tokens|link\.tokens)$/;
async function handleVault(env, req) {
  const { uid } = await authUid(env, req);
  const b = await readJson(req), action = str(b.action || "health");
  if (action === "health") {
    const u = (await getDoc(env, `users/${uid}`)) || {};
    const checks = [];
    for (const [k, v] of Object.entries(obj(u.apiKeys)))
      if (str(v).startsWith("vault:")) checks.push({ label: `${k} key`, value: str(v) });
    for (const c of await listDocs(env, `users/${uid}/chats`, 60))
      for (const [k, v] of Object.entries(obj(c.data.connectors)))
        if (str(v).startsWith("vault:")) checks.push({ label: `${k} connection`, value: str(v) });
    const bad = [];
    for (const c of checks) { try { await resolveStored(env, uid, c.value); }
      catch { bad.push({ label: c.label, fix: "Reconnect it in Connectors or Settings." }); } }
    return json({ ok: bad.length === 0, total: checks.length, bad,
      keyMode: str(env.VAULT_KEY).trim() ? "owner vault key" : "derived key",
      message: bad.length ? `${bad.length} saved thing(s) could not be opened. Reconnect them in Connectors or Settings.`
        : checks.length ? "All saved keys and connections open correctly." : "Nothing sealed yet." });
  }
  const name = str(b.name);
  if (!VAULT_NAME_OK.test(name)) return errJson("That saved item name is not allowed.");
  if (action === "delete") {
    await deleteDocPath(env, `users/${uid}/vault/${await vaultDocId(uid, name)}`);
    return json({ ok: true });
  }
  if (action === "migrate") return json({ ok: true, migrated: 0, note: "App keys are already sealed on the device and in Firebase." });
  if (action === "set" || action === "saveCredential") {
    let plain = str(b.value);
    if (action === "saveCredential") {
      const c = obj(b.values ?? b.credential);
      if (c.otp) return errJson("One-time codes are never saved.");
      plain = JSON.stringify({ email: clipS(c.email, 160), username: clipS(c.username, 160),
        phone: clipS(c.phone, 40), password: str(c.password).slice(0, 300) });
      if (!JSON.parse(plain).password) return errJson("Add the password first.");
    }
    if (!plain || plain.length > 8000) return errJson("That value looks wrong. Paste it again.");
    const ref = await sealStored(env, uid, name, plain);
    return json({ ok: true, ref });
  }
  return errJson("Unknown action.");
}
// ---- /profile + /memory (owner profile shared by all chats) ----
async function handleProfile(env, req) {
  const { uid } = await authUid(env, req);
  const b = await readJson(req);
  const cur = (await getDoc(env, `users/${uid}/profile/about`)) || {};
  if (str(b.action) === "save" || b.profile || b.patch) {
    const p = obj(b.patch ?? b.profile ?? b), next = { ...cur };
    for (const k of ["name", "phone", "company", "role", "location", "website", "theme"])
      if (typeof p[k] === "string") next[k] = clipS(p[k], 160);
    if (typeof p.bio === "string") next.bio = str(p.bio).slice(0, 2000);
    if (next.website && !/^https?:\/\/[^\s]+$/i.test(next.website)) return errJson("The website must start with https://");
    if (p.theme === "dark" || p.theme === "light") { next.theme = p.theme; next.themeAt = Date.now(); }
    next.updatedAt = Date.now();
    await setDoc(env, `users/${uid}/profile/about`, next);
    return json({ ok: true, profile: next });
  }
  return json({ ok: true, profile: cur });
}
async function handleMemory(env, req) {
  const { uid } = await authUid(env, req);
  const b = await readJson(req), action = str(b.action || "owner_get");
  const owner = (await getDoc(env, `users/${uid}/brain/owner`)) || {};
  const settings = (await getDoc(env, `users/${uid}/brain/settings`)) || {};
  const items = Array.isArray(owner.items) ? owner.items : [];
  if (action === "owner_get")
    return json({ ok: true, items, shareOwnerProfile: settings.shareOwnerProfile !== false });
  if (action === "owner_settings") {
    await patchDoc(env, `users/${uid}/brain/settings`, { shareOwnerProfile: b.shareOwnerProfile !== false, updatedAt: Date.now() }).catch(async () =>
      setDoc(env, `users/${uid}/brain/settings`, { shareOwnerProfile: b.shareOwnerProfile !== false, updatedAt: Date.now() }));
    return json({ ok: true, shareOwnerProfile: b.shareOwnerProfile !== false });
  }
  if (action === "owner_add") {
    const text = clipS(b.text, 600);
    if (text.length < 3) return errJson("Write the fact first.");
    if (/(api[_ ]?key|password|secret|token)\s*[:=]/i.test(text)) return errJson("Secrets are never saved in memory.");
    const item = { id: "m" + randTok("", 8).replace(/[^A-Za-z0-9]/g, ""), text, kind: "profile", at: Date.now(), weight: 3 };
    const next = [...items.filter((i) => str(i.text).toLowerCase() !== text.toLowerCase()), item].slice(-120);
    await setDoc(env, `users/${uid}/brain/owner`, { items: next });
    return json({ ok: true, item, items: next });
  }
  if (action === "owner_remove") {
    const next = items.filter((i) => str(i.id) !== str(b.id));
    await setDoc(env, `users/${uid}/brain/owner`, { items: next });
    return json({ ok: true, removed: next.length !== items.length, items: next });
  }
  if (action === "owner_update") {
    const text = clipS(b.text, 600);
    if (text.length < 3) return errJson("Write the fact first.");
    const next = items.map((i) => str(i.id) === str(b.id) ? { ...i, text, at: Date.now() } : i);
    await setDoc(env, `users/${uid}/brain/owner`, { items: next });
    return json({ ok: true, items: next });
  }
  return errJson("Unknown action.");
}
// ---- /identity: agent's own mailbox identity, log, enable, adopt, overview ----
async function handleIdentity(env, req) {
  const { uid, email } = await authUid(env, req);
  const b = await readJson(req), action = str(b.action || "overview");
  const chatId = chatIdOk(b.chatId);
  const logCol = `users/${uid}/identityLog`;
  if (action === "log") {
    const text = clipS(b.text || b.note, 600);
    if (!text) return errJson("Write the note first.");
    const id = "il" + Date.now().toString(36);
    await setDoc(env, `${logCol}/${id}`, { text, chatId, at: Date.now(), kind: clipS(b.kind, 40) || "note" });
    return json({ ok: true });
  }
  if (action === "enable") {
    if (!chatId) return errJson("Open the coworker chat first.");
    const chat = await getDoc(env, `users/${uid}/chats/${chatId}`);
    if (!chat) return errJson("Coworker not found.", 404);
    const slug = clipS(chat.agentName || chat.title, 40).toLowerCase().replace(/[^a-z0-9]+/g, ".").replace(/^\.+|\.+$/g, "") || "agent";
    const domain = str(env.RESEND_DOMAIN || "agents.agenticvnus.xyz");
    const address = `${slug}.${(await sha256hex(uid + chatId)).slice(0, 6)}@${domain}`;
    const connectors = { ...obj(chat.connectors), identity: `identity:${address}` };
    await patchDoc(env, `users/${uid}/chats/${chatId}`, { connectors });
    return json({ ok: true, address, placeholder: `identity:${address}`, enabled: true, message: str(env.RESEND_API_KEY).trim()
      ? "Identity email is on. Replies still need your approval before anything sends."
      : "Identity address saved. Owner: add the email key + DNS records, then mail can flow. Nothing is faked until then." });
  }
  if (action === "adopt") {
    if (!chatId) return errJson("Open the coworker chat first.");
    const chat = await getDoc(env, `users/${uid}/chats/${chatId}`);
    if (!chat) return errJson("Coworker not found.", 404);
    const connectors = { ...obj(chat.connectors) };
    if (b.on === false) delete connectors.identity;
    else connectors.identity = str(connectors.identity || `identity:adopted`);
    await patchDoc(env, `users/${uid}/chats/${chatId}`, { connectors });
    const addr = str(connectors.identity).replace(/^identity:/, "");
    return json({ ok: true, adopted: b.on !== false, placeholder: str(connectors.identity), address: addr });
  }
  // get / overview: the exact shape the profile panel trusts
  const chat = chatId ? await getDoc(env, `users/${uid}/chats/${chatId}`) : null;
  const placeholder = str(obj(chat?.connectors).identity);
  const address = placeholder.replace(/^identity:/, "") || null;
  const logs = (await listDocs(env, logCol, 40)).map((d) => ({ at: Number(d.data.at || 0),
      kind: str(d.data.kind || "note"), site: str(d.data.site), text: str(d.data.text) }))
    .sort((x, y) => y.at - x.at).slice(0, 25);
  const inboxDocs = (await listDocs(env, `users/${uid}/coworkerInbox`, 40).catch(() => []))
    .filter((d) => !chatId || str(d.data.chatId) === chatId);
  const mails = inboxDocs.map((d) => ({ id: d.id, from: clipS(d.data.from, 120),
      domain: clipS(str(d.data.from).split("@")[1], 80), subject: clipS(d.data.subject, 160),
      at: new Date(Number(d.data.at || Date.now())).toISOString(),
      intro: clipS(d.data.text, 200), body: str(d.data.text).slice(0, 4000), codes: [], links: [] }))
    .sort((x, y) => y.at.localeCompare(x.at)).slice(0, 25);
  const byDomain = {};
  for (const m of mails) if (m.domain) byDomain[m.domain] = { domain: m.domain,
    mails: (byDomain[m.domain]?.mails || 0) + 1, lastAt: m.at, lastSubject: m.subject, codes: [], used: true };
  return json({ ok: true, enabled: Boolean(placeholder), address, placeholder,
    mails, services: Object.values(byDomain), log: logs,
    mailReady: Boolean(str(env.RESEND_API_KEY).trim()),
    ...(str(env.RESEND_API_KEY).trim() ? {} : { mailError: "Email is not switched on yet (owner email key + DNS pending). The address and log work; mail does not flow until then." }) });
}
// ---- /orgs: teams, invites, roles (autopilot panel + settings) ----
async function orgRole(env, uid, orgId) {
  const o = await getDoc(env, `orgs/${orgId}`);
  if (!o) return { org: null, role: "" };
  const m = obj(obj(o.members)[uid]);
  return { org: o, role: str(m.role || (o.ownerUid === uid ? "owner" : "")) };
}
async function handleOrgs(env, req) {
  const { uid, email } = await authUid(env, req);
  const b = await readJson(req), action = str(b.action || "list");
  const index = (await getDoc(env, `orgIndex/${uid}`)) || {};
  const myIds = Array.isArray(index.orgs) ? index.orgs.map(str) : [];
  if (action === "list") {
    const orgs = [];
    for (const id of myIds.slice(0, 20)) {
      const { org, role } = await orgRole(env, uid, id);
      if (org) orgs.push({ id, name: str(org.name), role, createdAt: Number(org.createdAt || 0),
        members: Object.entries(obj(org.members)).map(([muid, m]) => ({ uid: muid,
          name: str(obj(m).name || obj(m).email), role: str(obj(m).role || "member"),
          slackLinked: Boolean(obj(m).slackId) })) });
    }
    return json({ ok: true, orgs });
  }
  if (action === "create") {
    const name = clipS(b.orgName || b.name, 80);
    if (!name) return errJson("Give the team a name first.");
    const id = "org_" + randTok("", 10).replace(/[^A-Za-z0-9]/g, "").slice(0, 14);
    await setDoc(env, `orgs/${id}`, { name, ownerUid: uid, createdAt: Date.now(),
      members: { [uid]: { role: "owner", email, name: clipS(b.name, 60), at: Date.now() } } });
    await setDoc(env, `orgIndex/${uid}`, { orgs: [...new Set([...myIds, id])] });
    return json({ ok: true, id, name, role: "owner" });
  }
  if (action === "join") {
    const code = str(b.code).trim().toUpperCase();
    const inv = code ? await getDoc(env, `orgInvites/${code}`) : null;
    if (!inv || Number(inv.expiresAt || 0) < Date.now()) return errJson("That invite code is wrong or expired.", 404);
    const { org } = await orgRole(env, uid, str(inv.orgId));
    if (!org) return errJson("That team no longer exists.", 404);
    const members = { ...obj(org.members), [uid]: { role: str(inv.role || "member"), email, at: Date.now() } };
    await patchDoc(env, `orgs/${inv.orgId}`, { members });
    await setDoc(env, `orgIndex/${uid}`, { orgs: [...new Set([...myIds, str(inv.orgId)])] });
    await deleteDocPath(env, `orgInvites/${code}`).catch(() => {});
    return json({ ok: true, id: str(inv.orgId), name: str(org.name), role: str(inv.role || "member") });
  }
  const orgId = str(b.orgId || b.id).replace(/[^A-Za-z0-9_-]/g, "");
  const { org, role } = orgId ? await orgRole(env, uid, orgId) : { org: null, role: "" };
  if (!org || !role) return errJson("Team not found.", 404);
  if (action === "get") return json({ ok: true, id: orgId, name: str(org.name), role,
    members: Object.entries(obj(org.members)).map(([muid, m]) => ({ uid: muid, role: str(obj(m).role), email: str(obj(m).email) })) });
  if (action === "invite") {
    if (!["owner", "admin"].includes(role)) return errJson("Only an owner or admin can invite.", 403);
    const code = randTok("", 8).replace(/[^A-Z0-9]/gi, "").toUpperCase().slice(0, 10).padEnd(10, "X");
    const inviteRole = ["admin", "member", "viewer"].includes(str(b.role)) ? str(b.role) : "member";
    await setDoc(env, `orgInvites/${code}`, { orgId, role: inviteRole, by: uid, expiresAt: Date.now() + 72 * 3600_000 });
    return json({ ok: true, code, expiresInHours: 72, message: "Share this code. It works once and expires in 72 hours." });
  }
  if (action === "set_role" || action === "remove") {
    if (role !== "owner") return errJson("Only the team owner can change members.", 403);
    const target = str(b.targetUid || b.uid);
    if (!target || target === uid) return errJson("Pick another member.");
    const members = { ...obj(org.members) };
    if (action === "remove") delete members[target];
    else members[target] = { ...obj(members[target]), role: ["admin", "member", "viewer"].includes(str(b.role)) ? str(b.role) : "member" };
    await patchDoc(env, `orgs/${orgId}`, { members });
    return json({ ok: true });
  }
  if (action === "slack_link_code") {
    const code = randTok("", 6).replace(/[^A-Z0-9]/gi, "").toUpperCase().slice(0, 8).padEnd(8, "X");
    await setDoc(env, `orgLinks/${code}`, { orgId, uid, expiresAt: Date.now() + 15 * 60_000 });
    return json({ ok: true, code, message: "Send this to the Slack bot in a direct message within 15 minutes." });
  }
  if (action === "leave") {
    if (role === "owner") return errJson("The owner cannot leave. Transfer or delete the team first.");
    const members = { ...obj(org.members) }; delete members[uid];
    await patchDoc(env, `orgs/${orgId}`, { members });
    await setDoc(env, `orgIndex/${uid}`, { orgs: myIds.filter((x) => x !== orgId) });
    return json({ ok: true });
  }
  return errJson("Unknown action.");
}


// ---- /plan-engine: Claude/ChatGPT plan via official CLI on user's cloud PC ----
// LIVE-TEST GATE: code is wired, but until a real Claude Pro / ChatGPT Plus
// account passes on a real cloud computer this stays BETA everywhere.
export function looksLikeClaudeToken(t) {
  const s = str(t).trim();
  return s.length >= 30 && s.length <= 512 && /^[A-Za-z0-9._-]+$/.test(s);
}
export function scrubPlan(s) {
  return str(s).replace(/(sk-ant-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{16,}|CLAUDE_CODE_OAUTH_TOKEN=\S+|Bearer\s+[A-Za-z0-9._-]{16,}|eyJ[A-Za-z0-9._-]{20,})/g, "[hidden]");
}
async function planStatusDoc(env, uid) {
  const u = (await getDoc(env, `users/${uid}`)) || {};
  const pe = obj(u.planEngine);
  let claudePlan = false;
  try { claudePlan = Boolean(await resolveStored(env, uid, "vault:provider.claudeplan")); } catch { claudePlan = false; }
  return { claudePlan, chatgptPlan: pe.codexConnected === true, gate: PLAN_ENGINE_GATE, beta: true };
}
async function handlePlanEngine(env, req) {
  const { uid, email } = await authUid(env, req);
  const b = await readJson(req), action = str(b.action || "status");
  if (action === "status") return json({ ok: true, ...(await planStatusDoc(env, uid)) });
  if (action === "connect-claude") {
    await requirePaid(env, uid, email);
    const token = str(b.token).trim();
    if (!looksLikeClaudeToken(token))
      return errJson("That does not look like a Claude setup token. On your computer run: claude setup-token — then paste what it prints.");
    await sealStored(env, uid, "provider.claudeplan", token);
    return json({ ok: true, connected: true, gate: PLAN_ENGINE_GATE,
      message: "Claude plan token saved sealed. Beta: the first real run still needs a live test with your Claude Pro/Max account." });
  }
  if (action === "disconnect") {
    if (b.engine === "chatgpt-plan") {
      const u = (await getDoc(env, `users/${uid}`)) || {};
      await patchDoc(env, `users/${uid}`, { planEngine: { ...obj(u.planEngine), codexConnected: false } }).catch(() => {});
    } else await deleteDocPath(env, `users/${uid}/vault/${await vaultDocId(uid, "provider.claudeplan")}`);
    return json({ ok: true, ...(await planStatusDoc(env, uid)) });
  }
  if (action === "codex-start") {
    await requirePaid(env, uid, email);
    const { exec, sandboxId } = await cloudExecFor(env, uid, email);
    const jobId = "cx" + randTok("", 10).replace(/[^A-Za-z0-9]/g, "");
    const cmd = `export PATH="$HOME/.local/bin:$HOME/.npm-global/bin:$PATH";
command -v codex >/dev/null 2>&1 || npm install -g @openai/codex >/tmp/venus-codex-install.log 2>&1;
rm -f /tmp/venus-codex-${jobId}.log;
nohup codex login --device-auth >/tmp/venus-codex-${jobId}.log 2>&1 & echo started`;
    await exec(cmd, 240_000);
    let url = "", code = "";
    for (let i = 0; i < 10 && (!url || !code); i++) {
      await new Promise((r) => setTimeout(r, 2000));
      const r = await exec(`cat /tmp/venus-codex-${jobId}.log 2>/dev/null | head -c 4000`, 20_000).catch(() => ({ stdout: "" }));
      url = str(r.stdout).match(/https:\/\/[^\s"']+/)?.[0] ?? url;
      code = str(r.stdout).match(/\b[A-Z0-9]{4}[- ]?[A-Z0-9]{4}\b/)?.[0] ?? code;
    }
    const u = (await getDoc(env, `users/${uid}`)) || {};
    await patchDoc(env, `users/${uid}`, { planEngine: { ...obj(u.planEngine), sandboxId, codexJobId: jobId } }).catch(() => {});
    if (!url && !code) return errJson("Codex sign-in did not start on the cloud computer. Beta: this path still needs a live ChatGPT Plus test — try again, or use an API key meanwhile.", 502);
    return json({ ok: true, jobId, url, code, gate: PLAN_ENGINE_GATE });
  }
  if (action === "codex-finish") {
    const { exec } = await cloudExecFor(env, uid, email);
    const r = await exec(`export PATH="$HOME/.local/bin:$HOME/.npm-global/bin:$PATH"; codex login status 2>&1 | head -c 2000; echo EXIT:$?`, 60_000);
    const out = scrubPlan(r.stdout + r.stderr);
    if (/logged in|authenticated/i.test(out) && !/not logged in/i.test(out)) {
      const u = (await getDoc(env, `users/${uid}`)) || {};
      await patchDoc(env, `users/${uid}`, { planEngine: { ...obj(u.planEngine), codexConnected: true } }).catch(() => {});
      return json({ ok: true, connected: true, gate: PLAN_ENGINE_GATE });
    }
    if (/not logged in|login/i.test(out)) return json({ ok: true, connected: false, waiting: true });
    return json({ ok: true, connected: false, detail: clipS(out, 240) || "Sign-in did not finish. Start again — codes work only once." });
  }
  if (action === "run" || action === "run-status") {
    await requirePaid(env, uid, email);
    const engine = b.engine === "chatgpt-plan" ? "chatgpt-plan" : "claude-plan";
    const { exec } = await cloudExecFor(env, uid, email);
    if (action === "run-status") {
      const jobId = str(b.jobId).replace(/[^A-Za-z0-9_-]/g, "");
      if (!jobId) return errJson("Which run?");
      const r = await exec(`cat /tmp/venus-plan-${jobId}.out 2>/dev/null | head -c 60000; echo; echo VENUS_DONE:$(test -f /tmp/venus-plan-${jobId}.done && echo 1 || echo 0)`, 30_000);
      const done = /VENUS_DONE:1/.test(r.stdout);
      const raw = r.stdout.replace(/VENUS_DONE:[01]\s*$/, "");
      const texts = [];
      for (const line of raw.split("\n")) {
        try { const d = JSON.parse(line);
          if (d.type === "result" && d.result) texts.push(scrubPlan(d.result));
          for (const blk of d.message?.content ?? []) if (blk.type === "text" && blk.text) texts.push(scrubPlan(blk.text));
          const item = d.item ?? d;
          if (item?.type === "agent_message" && item.text) texts.push(scrubPlan(item.text));
        } catch { /* partial line */ }
      }
      return json({ ok: true, done, status: done ? "done" : "running", text: texts.join("\n").slice(0, 20000), gate: PLAN_ENGINE_GATE });
    }
    const prompt = str(b.prompt || b.task).slice(0, 12000);
    if (prompt.trim().length < 2) return errJson("Tell the coworker what to do first.");
    const jobId = "pl" + randTok("", 10).replace(/[^A-Za-z0-9]/g, "");
    const promptB64 = btoa(unescape(encodeURIComponent(prompt)));
    let inner;
    if (engine === "claude-plan") {
      let token = "";
      try { token = await resolveStored(env, uid, "vault:provider.claudeplan"); } catch { token = ""; }
      if (!token) return errJson("Connect your Claude plan first (Settings → AI), then run.", 403);
      const tokB64 = btoa(token);
      inner = `export PATH="$HOME/.local/bin:$HOME/.npm-global/bin:$PATH";
command -v claude >/dev/null 2>&1 || npm install -g @anthropic-ai/claude-code >/tmp/venus-claude-install.log 2>&1;
echo ${promptB64} | base64 -d > /tmp/venus-plan-${jobId}.prompt;
echo ${tokB64} | base64 -d > /tmp/venus-plan-${jobId}.tok; chmod 600 /tmp/venus-plan-${jobId}.tok;
nohup bash -c 'CLAUDE_CODE_OAUTH_TOKEN=$(cat /tmp/venus-plan-${jobId}.tok) claude -p "$(cat /tmp/venus-plan-${jobId}.prompt)" --output-format stream-json --verbose > /tmp/venus-plan-${jobId}.out 2>&1; rm -f /tmp/venus-plan-${jobId}.tok; touch /tmp/venus-plan-${jobId}.done' >/dev/null 2>&1 & echo started`;
    } else {
      const st = await planStatusDoc(env, uid);
      if (!st.chatgptPlan) return errJson("Connect your ChatGPT plan first (Settings → AI), then run.", 403);
      inner = `export PATH="$HOME/.local/bin:$HOME/.npm-global/bin:$PATH";
echo ${promptB64} | base64 -d > /tmp/venus-plan-${jobId}.prompt;
nohup bash -c 'codex exec --json "$(cat /tmp/venus-plan-${jobId}.prompt)" > /tmp/venus-plan-${jobId}.out 2>&1; touch /tmp/venus-plan-${jobId}.done' >/dev/null 2>&1 & echo started`;
    }
    await exec(inner, 240_000);
    return json({ ok: true, jobId, status: "running", gate: PLAN_ENGINE_GATE,
      message: "Running on your cloud computer with your plan. Beta until a real plan live test passes." });
  }
  return errJson("Unknown action.");
}
// ---- /chatgpt: Sign in with ChatGPT (gated; OpenAI approval needed) ----
const CG_ISSUER = "https://auth.openai.com";
export async function pkcePair() {
  const verifier = randTok("", 48);
  const challenge = b64url(await crypto.subtle.digest("SHA-256", enc.encode(verifier)));
  return { verifier, challenge };
}
async function handleChatgpt(env, req) {
  const { uid } = await authUid(env, req);
  const b = await readJson(req), action = str(b.action || "status");
  const enabled = str(env.CHATGPT_SIGNIN_ENABLED) === "1";
  const cfg = (await getDoc(env, `users/${uid}/chatgpt/config`)) || {};
  if (action === "status") {
    let connected = false;
    try { connected = Boolean(await resolveStored(env, uid, "vault:chatgpt.tokens")); } catch { connected = false; }
    return json({ ok: true, enabled, connected, email: connected ? str(cfg.email) || null : null,
      redirectUri: "http://127.0.0.1:1455/auth/callback",
      note: enabled ? PLAN_ENGINE_GATE : "Sign in with ChatGPT is off until OpenAI approves this hosted app. Use an API key or the ChatGPT plan (Codex) meanwhile." });
  }
  if (!enabled) return errJson("Sign in with ChatGPT needs OpenAI approval for a hosted paid app first. Owner: after approval, set CHATGPT_SIGNIN_ENABLED=1 in the postman secrets.", 403);
  if (action === "disconnect") {
    await deleteDocPath(env, `users/${uid}/vault/${await vaultDocId(uid, "chatgpt.tokens")}`);
    return json({ ok: true, connected: false });
  }
  if (action === "start") {
    const hostId = str(cfg.hostId) || `urn:uuid:${crypto.randomUUID()}`;
    const clientId = str(cfg.clientId) || "dynamic_agent_client";
    const { verifier, challenge } = await pkcePair();
    const state = randTok("", 24), nonce = randTok("", 24);
    if (!cfg.hostId) await patchDoc(env, `users/${uid}/chatgpt/config`, { hostId }).catch(() =>
      setDoc(env, `users/${uid}/chatgpt/config`, { hostId }));
    await setDoc(env, `users/${uid}/chatgpt/pending`, { state, nonce, verifier, clientId, hostId, at: Date.now() });
    const q = new URLSearchParams({ client_id: clientId, response_type: "code",
      redirect_uri: "http://127.0.0.1:1455/auth/callback",
      scope: "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct",
      resource: "https://api.openai.com/v1", state, nonce,
      code_challenge: challenge, code_challenge_method: "S256" });
    if (!cfg.clientId) { q.set("agent_name_hint", "AgenticVenus"); q.set("ext_agent_host_id", hostId); }
    return json({ ok: true, url: `${CG_ISSUER}/api/accounts/authorize?${q}` });
  }
  if (action === "complete") {
    const pasted = str(b.callback || b.url || b.code).trim();
    let code = pasted, state = "";
    try { const u = new URL(pasted); code = u.searchParams.get("code") || ""; state = u.searchParams.get("state") || ""; } catch { /* raw code */ }
    const pending = await getDoc(env, `users/${uid}/chatgpt/pending`);
    if (!code || !pending || Date.now() - Number(pending.at || 0) > 15 * 60_000)
      return errJson("That sign-in link expired. Start again and paste the fresh address.");
    if (state && !safeEq(state, str(pending.state))) return errJson("That sign-in link does not match. Start again.");
    const r = await fetch(`${CG_ISSUER}/api/accounts/oauth/token`, { method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ grant_type: "authorization_code", client_id: str(pending.clientId),
        code, redirect_uri: "http://127.0.0.1:1455/auth/callback", code_verifier: str(pending.verifier) }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) return errJson("ChatGPT sign-in did not finish. Start again — codes work only once.", 502);
    if (!str(j.scope).split(/[\s,]+/).includes("chatgpt.tokens.use.direct"))
      return errJson("ChatGPT did not grant plan usage. Approve all permissions, then try again.");
    let email = "", sub = "";
    if (j.id_token) {
      const parts = str(j.id_token).split(".");
      const head = JSON.parse(dec.decode(b64ToBytes(parts[0])));
      const payload = JSON.parse(dec.decode(b64ToBytes(parts[1])));
      const disco = await (await fetch(`${CG_ISSUER}/.well-known/openid-configuration`)).json().catch(() => ({}));
      const jwksUri = str(disco.jwks_uri).startsWith(CG_ISSUER + "/") ? disco.jwks_uri : `${CG_ISSUER}/.well-known/jwks.json`;
      const jwks = await (await fetch(jwksUri)).json().catch(() => ({}));
      const jwk = (jwks.keys || []).find((k) => k.kid === head.kid);
      if (!jwk || head.alg !== "RS256") return errJson("ChatGPT sent an ID token we cannot verify. Try again.");
      const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
      const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64ToBytes(parts[2]), enc.encode(`${parts[0]}.${parts[1]}`));
      if (!ok || payload.iss !== CG_ISSUER || !safeEq(str(payload.nonce), str(pending.nonce)))
        return errJson("ChatGPT sign-in could not be verified. Start again.");
      email = str(payload.email); sub = str(payload.sub);
    }
    await sealStored(env, uid, "chatgpt.tokens", JSON.stringify({
      clientId: str(pending.clientId), access: str(j.access_token), refresh: str(j.refresh_token),
      exp: Date.now() + Number(j.expires_in || 3600) * 1000, sub, email }));
    await setDoc(env, `users/${uid}/chatgpt/config`, { ...cfg, email, sub, connectedAt: Date.now() });
    await deleteDocPath(env, `users/${uid}/chatgpt/pending`).catch(() => {});
    const u = (await getDoc(env, `users/${uid}`)) || {};
    await patchDoc(env, `users/${uid}`, { apiKeys: { ...obj(u.apiKeys), chatgpt: "vault:chatgpt.tokens" } }).catch(() => {});
    return json({ ok: true, connected: true, email: email || null, gate: PLAN_ENGINE_GATE });
  }
  return errJson("Unknown action.");
}
// ---- /link-wallet + callback: Stripe Link one-time cards, owner approves ----
const linkRedirect = (env) => str(env.LINK_REDIRECT_URI).trim() ||
  `${str(env.SUPABASE_URL).replace(/\/+$/, "")}/functions/v1/postman/api/link-wallet/callback`;
const linkConfigured = (env) => Boolean(str(env.LINK_CLIENT_ID).trim() && str(env.LINK_CLIENT_SECRET).trim() && str(env.STRIPE_PUBLISHABLE_KEY).trim());
async function handleLinkWallet(env, req) {
  const { uid } = await authUid(env, req);
  const b = await readJson(req), action = str(b.action || "status");
  const state = (await getDoc(env, `users/${uid}/linkwallet/state`)) || {};
  let connected = false;
  try { connected = Boolean(await resolveStored(env, uid, "vault:link.tokens")); } catch { connected = false; }
  const countries = str(env.LINK_COUNTRIES).trim() === "*" ? "*" :
    (str(env.LINK_COUNTRIES).split(/[\s,]+/).filter(Boolean).length ? str(env.LINK_COUNTRIES).split(/[\s,]+/) : ["US", "CA"]);
  const country = str(state.country || b.country || "US").toUpperCase().slice(0, 2);
  const status = { configured: linkConfigured(env), redirectUri: linkRedirect(env), country,
    linkAvailable: countries === "*" || countries.includes(country), connected };
  if (action === "status") return json({ ok: true, ...status,
    note: status.configured ? "Every purchase gets a new one-time card you approve inside Link. The agent never pays alone."
      : "Link wallet is not set up yet. Owner: Stripe must issue the Link client first (no card/PAN shortcut exists)." });
  if (action === "set_country") {
    await setDoc(env, `users/${uid}/linkwallet/state`, { ...state, country, updatedAt: Date.now() });
    return json({ ok: true, ...status, country, linkAvailable: countries === "*" || countries.includes(country) });
  }
  if (!linkConfigured(env)) return errJson("Link wallet is not set up yet. Owner: get the Stripe Link client issued, add its secrets to the postman, and register the redirect address shown here.", 503);
  if (action === "start") {
    if (!status.linkAvailable) return errJson("Link one-time cards are not offered in your country yet. Saved cards still work with your approval.");
    const { verifier, challenge } = await pkcePair();
    const st = randTok("", 24);
    await setDoc(env, `linkwallet_states/${await sha256hex(st).then((h) => h.slice(0, 40))}`,
      { uid, verifier, at: Date.now() });
    const q = new URLSearchParams({ key: str(env.STRIPE_PUBLISHABLE_KEY), client_id: str(env.LINK_CLIENT_ID),
      redirect_uri: linkRedirect(env), response_type: "code", scope: "payment_methods.agentic",
      state: st, code_challenge: challenge, code_challenge_method: "S256" });
    return json({ ok: true, url: `https://login.link.com/auth?${q}` });
  }
  if (action === "disconnect") {
    await deleteDocPath(env, `users/${uid}/vault/${await vaultDocId(uid, "link.tokens")}`);
    return json({ ok: true, ...status, connected: false });
  }
  return errJson("Unknown action.");
}
async function handleLinkCallback(env, req) {
  const u = new URL(req.url);
  const back = (q) => new Response(null, { status: 302,
    headers: { Location: `${str(env.APP_PUBLIC_URL || "https://www.agenticvnus.xyz").replace(/\/+$/, "")}/dashboard?link=${q}` } });
  const code = str(u.searchParams.get("code")), st = str(u.searchParams.get("state"));
  if (!code || !st || !linkConfigured(env)) return back("declined");
  const id = (await sha256hex(st)).slice(0, 40);
  const saved = await getDoc(env, `linkwallet_states/${id}`);
  if (!saved || Date.now() - Number(saved.at || 0) > 15 * 60_000) return back("error&reason=" + encodeURIComponent("That Link sign-in expired. Try again."));
  await deleteDocPath(env, `linkwallet_states/${id}`).catch(() => {});
  const r = await fetch("https://login.link.com/auth/token", { method: "POST",
    headers: { Authorization: `Bearer ${str(env.STRIPE_PUBLISHABLE_KEY)}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", client_id: str(env.LINK_CLIENT_ID),
      client_secret: str(env.LINK_CLIENT_SECRET), redirect_uri: linkRedirect(env), code,
      code_verifier: str(saved.verifier) }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token || !j.refresh_token) return back("error&reason=" + encodeURIComponent("Link did not finish connecting. Try again."));
  await sealStored(env, str(saved.uid), "link.tokens", JSON.stringify({
    access: str(j.access_token), refresh: str(j.refresh_token),
    expiresAt: Date.now() + Number(j.expires_in || 3600) * 1000, scope: str(j.scope) }));
  return back("connected");
}
// ---- /channel-pay: PIN to approve payments from chat apps (owner only) ----
// New PINs use PBKDF2 (WebCrypto). Old scrypt PINs from the website keep
// working on the website; in the app the owner re-sets the PIN once.
async function pinHash(pin, salt) {
  const key = await crypto.subtle.importKey("raw", enc.encode(str(pin).trim()), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: 120_000 }, key, 256);
  return [...new Uint8Array(bits)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
export function pinWeak(pin) {
  const p = str(pin);
  return !/^\d{4,8}$/.test(p) || /^(.)\1+$/.test(p) || "0123456789".includes(p) || "9876543210".includes(p);
}
async function handleChannelPay(env, req) {
  const { uid } = await authUid(env, req);
  const b = await readJson(req), action = str(b.action || "status");
  const cur = (await getDoc(env, `users/${uid}/channelPay/main`)) || {};
  const status = { enabled: Boolean(cur.hash), maxPerPayment: Number(cur.maxPerPayment || 0),
    lockedUntil: Number(cur.lockedUntil || 0) };
  if (action === "status") return json({ ok: true, ...status });
  if (action === "clear") {
    await deleteDocPath(env, `users/${uid}/channelPay/main`);
    return json({ ok: true, enabled: false, maxPerPayment: 0, lockedUntil: 0 });
  }
  if (action === "set") {
    const pin = str(b.pin);
    if (pinWeak(pin)) return errJson("Pick a PIN of 4–8 digits that is not like 1234 or 1111.");
    const salt = randTok("", 16);
    const pepper = str(env.CHANNEL_PAY_PEPPER || env.ROUTINE_RUNNER_SECRET);
    await setDoc(env, `users/${uid}/channelPay/main`, {
      salt, hash: await pinHash(pin, salt + pepper), algo: "pbkdf2",
      maxPerPayment: Math.max(0, Number(b.maxPerPayment) || 0),
      fails: 0, lockedUntil: 0, updatedAt: Date.now() });
    return json({ ok: true, enabled: true, maxPerPayment: Math.max(0, Number(b.maxPerPayment) || 0), lockedUntil: 0 });
  }
  if (action === "verify") { // chat-channel approval check (called by channels flow)
    if (!cur.hash) return json({ ok: false, message: "Chat payments are off." });
    if (Number(cur.lockedUntil || 0) > Date.now()) return json({ ok: false, message: "Locked after wrong PINs. Try later." });
    if (cur.algo !== "pbkdf2") return json({ ok: false, message: "Re-set your PIN in the app once, then approve from chat." });
    const pepper = str(env.CHANNEL_PAY_PEPPER || env.ROUTINE_RUNNER_SECRET);
    const ok = safeEq(await pinHash(str(b.pin), str(cur.salt) + pepper), str(cur.hash));
    const fails = ok ? 0 : Number(cur.fails || 0) + 1;
    await patchDoc(env, `users/${uid}/channelPay/main`,
      { fails, lockedUntil: fails >= 5 ? Date.now() + 30 * 60_000 : 0 }).catch(() => {});
    return json({ ok, maxPerPayment: Number(cur.maxPerPayment || 0),
      message: ok ? "PIN accepted." : fails >= 5 ? "Locked for 30 minutes after 5 wrong PINs." : "Wrong PIN." });
  }
  return errJson("Unknown action.");
}
// ---- /vpassword: saved cards/logins, owner approval, agent never pays alone ----
const vpPublic = (d) => ({ id: d.id, kind: str(d.data.kind || "card"), label: str(d.data.label),
  brand: str(d.data.brand), last4: str(d.data.last4), site: str(d.data.site),
  usernameHint: str(d.data.usernameHint), spendLimit: Number(d.data.spendLimit || 0),
  allowedChats: Array.isArray(d.data.allowedChats) ? d.data.allowedChats : [],
  createdAt: Number(d.data.createdAt || 0), updatedAt: Number(d.data.updatedAt || 0) });
export function totpCode(secretB32, at = Date.now()) {
  return (async () => {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    const clean = str(secretB32).toUpperCase().replace(/[^A-Z2-7]/g, "");
    let bits = 0, value = 0; const bytes = [];
    for (const ch of clean) { value = (value << 5) | alphabet.indexOf(ch); bits += 5;
      if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 255); bits -= 8; } }
    const counter = Math.floor(at / 30_000);
    const msg = new Uint8Array(8);
    new DataView(msg.buffer).setUint32(4, counter >>> 0);
    const key = await crypto.subtle.importKey("raw", new Uint8Array(bytes), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
    const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, msg));
    const off = mac[19] & 15;
    const code = (((mac[off] & 127) << 24) | (mac[off + 1] << 16) | (mac[off + 2] << 8) | mac[off + 3]) % 1_000_000;
    return String(code).padStart(6, "0");
  })();
}
async function vpLog(env, uid, entry) {
  const id = "vl" + Date.now().toString(36) + randTok("", 4).replace(/[^A-Za-z0-9]/g, "");
  await setDoc(env, `users/${uid}/vplog/${id}`, { ...entry, at: Date.now() }).catch(() => {});
}
async function handleVpassword(env, req) {
  const { uid, email } = await authUid(env, req);
  const b = await readJson(req), action = str(b.action || "list");
  const entries = () => listDocs(env, `users/${uid}/vpass`, 60);
  if (action === "list" || action === "catalog")
    return json({ ok: true, entries: (await entries()).map(vpPublic) });
  if (action === "activity") {
    const logs = (await listDocs(env, `users/${uid}/vplog`, 60))
      .map((d) => ({ id: d.id, ...d.data })).sort((x, y) => (y.at || 0) - (x.at || 0)).slice(0, 40);
    return json({ ok: true, activity: logs });
  }
  if (action === "add" || action === "update") {
    const kind = ["card", "login", "session", "proxy"].includes(str(b.kind)) ? str(b.kind) : "card";
    const id = action === "update" && str(b.id) ? str(b.id).replace(/[^A-Za-z0-9_-]/g, "")
      : "vp_" + randTok("", 10).replace(/[^A-Za-z0-9]/g, "");
    const secret = obj(b.secret ?? b.values ?? b);
    const digits = str(secret.number).replace(/\D/g, "");
    if (kind === "card" && action === "add" && digits.length < 12) return errJson("That card number looks wrong. Check it and try again.");
    const pub = { kind, label: clipS(b.label, 80) || (kind === "card" ? "Card" : "Login"),
      brand: clipS(b.brand, 30), last4: digits.slice(-4), site: clipS(b.site, 120),
      usernameHint: clipS(secret.username || secret.email, 80).replace(/(.{2}).*(@.*)?$/, "$1•••$2"),
      spendLimit: Math.max(0, Number(b.spendLimit) || 0),
      allowedChats: Array.isArray(b.allowedChats) ? b.allowedChats.map(str).slice(0, 20) : [],
      createdAt: Date.now(), updatedAt: Date.now() };
    const existing = await getDoc(env, `users/${uid}/vpass/${id}`).catch(() => null);
    await setDoc(env, `users/${uid}/vpass/${id}`, { ...existing, ...pub, createdAt: Number(existing?.createdAt || pub.createdAt) });
    const secretJson = JSON.stringify({ number: digits, exp: str(secret.exp), cvc: str(secret.cvc),
      name: str(secret.name), username: str(secret.username), email: str(secret.email),
      password: str(secret.password), totp: str(secret.totp), cookies: str(secret.cookies),
      proxyUrl: str(secret.proxyUrl) });
    if (Object.values(JSON.parse(secretJson)).some(Boolean))
      await sealStored(env, uid, `vp.${id}`, secretJson);
    await vpLog(env, uid, { action, entryId: id, label: pub.label });
    return json({ ok: true, entry: { id, ...pub } });
  }
  const id = str(b.id || b.entryId).replace(/[^A-Za-z0-9_-]/g, "");
  if (action === "delete") {
    if (!id) return errJson("Which entry?");
    await deleteDocPath(env, `users/${uid}/vpass/${id}`);
    await deleteDocPath(env, `users/${uid}/vault/${await vaultDocId(uid, `vp.${id}`)}`).catch(() => {});
    await vpLog(env, uid, { action, entryId: id });
    return json({ ok: true });
  }
  if (action === "totp_preview") {
    try {
      const secret = JSON.parse(await resolveStored(env, uid, `vault:vp.${id}`));
      if (!secret.totp) return errJson("No authenticator secret saved for this entry.");
      return json({ ok: true, code: await totpCode(secret.totp), secondsLeft: 30 - Math.floor(Date.now() / 1000) % 30 });
    } catch { return errJson("That entry could not be opened."); }
  }
  if (action === "pending_payments") {
    const pays = (await listDocs(env, `users/${uid}/vpay`, 60))
      .map((d) => ({ id: d.id, ...d.data })).filter((p) => p.status === "pending")
      .sort((x, y) => (y.at || 0) - (x.at || 0));
    return json({ ok: true, payments: pays });
  }
  if (action === "approve_payment" || action === "deny_payment") {
    const pid = str(b.paymentId || b.id).replace(/[^A-Za-z0-9_-]/g, "");
    const p = pid ? await getDoc(env, `users/${uid}/vpay/${pid}`) : null;
    if (!p || p.status !== "pending") return errJson("That payment request is no longer waiting.", 404);
    await patchDoc(env, `users/${uid}/vpay/${pid}`, {
      status: action === "approve_payment" ? "approved" : "denied", decidedAt: Date.now() });
    await vpLog(env, uid, { action, entryId: str(p.entryId), amount: Number(p.amount || 0), host: str(p.host) });
    return json({ ok: true, message: action === "approve_payment"
      ? "Approved once, for this site and amount only. The agent still cannot pay anything else."
      : "Denied. Nothing was charged." });
  }
  if (action === "payment_request") {
    const amount = Number(b.amount || 0), host = clipS(b.host, 120).toLowerCase();
    if (!id || !host || !(amount > 0)) return errJson("Payment request needs the card, site and amount.");
    const entry = await getDoc(env, `users/${uid}/vpass/${id}`);
    if (!entry) return errJson("Card not found.", 404);
    if (Number(entry.spendLimit || 0) > 0 && amount > Number(entry.spendLimit))
      return json({ ok: false, message: `Over this card's limit (${entry.spendLimit}). Ask the owner to raise it or pay themselves.` });
    const pid = "pay_" + randTok("", 10).replace(/[^A-Za-z0-9]/g, "");
    await setDoc(env, `users/${uid}/vpay/${pid}`, { entryId: id, amount, host,
      currency: clipS(b.currency, 8) || "USD", chatId: chatIdOk(b.chatId), status: "pending", at: Date.now() });
    await pushToPhones(env, uid, "💳 Payment approval", `${amount} on ${host} — approve or deny in vPassword.`, "/vpassword", "venus_alerts");
    return json({ ok: true, paymentId: pid, status: "pending",
      message: "Waiting for the owner's approval. The agent never pays alone." });
  }
  if (action === "payment_status") {
    const pid = str(b.paymentId || b.id).replace(/[^A-Za-z0-9_-]/g, "");
    const p = pid ? await getDoc(env, `users/${uid}/vpay/${pid}`) : null;
    return json({ ok: Boolean(p), status: str(p?.status || "unknown") });
  }
  if (action === "reveal") {
    // Runner-only path: same hard gates as the website. Owner UI never calls this.
    const host = clipS(b.host, 120).toLowerCase(), chatId = chatIdOk(b.chatId);
    const entry = id ? await getDoc(env, `users/${uid}/vpass/${id}`) : null;
    if (!entry) return errJson("Entry not found.", 404);
    const allowed = Array.isArray(entry.allowedChats) ? entry.allowedChats.map(str) : [];
    if (allowed.length && chatId && !allowed.includes(chatId))
      return errJson("This entry is not allowed in this chat.", 403);
    if (entry.site && host && !host.endsWith(str(entry.site).toLowerCase().replace(/^www\./, "")))
      return errJson("This entry is only for its saved site.", 403);
    if (str(entry.kind) === "card") {
      const pays = (await listDocs(env, `users/${uid}/vpay`, 60))
        .map((d) => ({ id: d.id, ...d.data }))
        .filter((p) => p.entryId === id && p.status === "approved" && str(p.host) === host);
      const pay = pays.sort((x, y) => (y.decidedAt || 0) - (x.decidedAt || 0))[0];
      if (!pay) return errJson("No owner-approved payment for this site. Ask the owner first — the agent never pays alone.", 403);
      if (Number(b.amount || 0) > Number(pay.amount || 0))
        return errJson("The amount is more than the owner approved.", 403);
      await patchDoc(env, `users/${uid}/vpay/${pay.id}`, { status: "used", usedAt: Date.now() });
    }
    let secret;
    try { secret = JSON.parse(await resolveStored(env, uid, `vault:vp.${id}`)); }
    catch { return errJson("That entry could not be opened."); }
    await vpLog(env, uid, { action: "reveal", entryId: id, host, kind: str(entry.kind) });
    return json({ ok: true, secret });
  }
  if (action === "capture_session") {
    const { exec } = await cloudExecFor(env, uid, email).catch((e) => { throw e; });
    const r = await exec(`ls ~/.config/google-chrome/Default/Cookies 2>/dev/null && echo chrome-profile-found || echo no-profile`, 30_000);
    if (!/chrome-profile-found/.test(r.stdout))
      return errJson("No signed-in browser session on the cloud computer yet. Open Venus Dive on PC, sign in there, then capture.");
    return json({ ok: true, message: "Browser profile found on the cloud computer. Session capture stays on that computer; cookies are never sent to the phone." });
  }
  if (action === "link_begin" || action === "link_status" || action === "link_token" || action === "link_attach" || action === "link_done") {
    let connected = false;
    try { connected = Boolean(await resolveStored(env, uid, "vault:link.tokens")); } catch { connected = false; }
    if (!connected) return json({ ok: false, connected: false,
      message: "Link wallet is not connected. Connect it in vPassword (owner approves inside Link); the agent never pays alone." });
    if (action === "link_status") return json({ ok: true, connected: true });
    // Short-lived access token only, after owner approval of a payment request.
    const pid = str(b.paymentId).replace(/[^A-Za-z0-9_-]/g, "");
    const pay = pid ? await getDoc(env, `users/${uid}/vpay/${pid}`) : null;
    if (action !== "link_done" && (!pay || pay.status !== "approved"))
      return errJson("Link payment needs the owner's approval first.", 403);
    if (action === "link_done") return json({ ok: true });
    const tokens = JSON.parse(await resolveStored(env, uid, "vault:link.tokens"));
    if (Number(tokens.expiresAt || 0) < Date.now() + 60_000)
      return errJson("Link sign-in expired. Reconnect Link in vPassword.", 403);
    return json({ ok: true, accessToken: str(tokens.access), expiresAt: Number(tokens.expiresAt || 0),
      note: "One-time card only, approved by the owner inside Link. Refresh token never leaves the vault." });
  }
  if (action === "payment_image") return json({ ok: true, image: null, note: "No payment screenshot stored for this request." });
  return errJson("Unknown action.");
}
// ---- MCP: connections page + OAuth authorize/register/token + JSON-RPC ----
const MCP_SCOPES = ["tools:read", "tools:write"];
async function mcpAuth(env, req) {
  const raw = str(req.headers.get("authorization")).replace(/^Bearer\s+/i, "");
  if (!raw.startsWith("mca_")) return null;
  const d = await getDoc(env, `mcpTokens/${(await sha256hex(raw)).slice(0, 40)}`);
  if (!d || Number(d.expiresAt || 0) < Date.now()) return null;
  return { uid: str(d.uid), scopes: Array.isArray(d.scopes) ? d.scopes.map(str) : [], clientId: str(d.clientId) };
}
async function handleMcpConnections(env, req) {
  const { uid } = await authUid(env, req);
  const b = req.method === "GET" || req.method === "DELETE" ? {} : await readJson(req);
  const url = new URL(req.url);
  const action = str(b.action || (req.method === "DELETE" ? "revoke" : "list"));
  const tokens = (await listDocs(env, "mcpTokens", 200)).filter((d) => d.data.uid === uid);
  if (action === "list") {
    const byClient = {};
    for (const t of tokens) {
      const cid = str(t.data.clientId);
      const client = await getDoc(env, `mcpClients/${cid}`).catch(() => null);
      byClient[cid] = { clientId: cid, name: str(client?.name || "MCP client"),
        scopes: Array.isArray(t.data.scopes) ? t.data.scopes : [],
        write: (Array.isArray(t.data.scopes) ? t.data.scopes : []).includes("tools:write"),
        expiresAt: Number(t.data.expiresAt || 0) };
    }
    return json({ ok: true, connections: Object.values(byClient),
      mcpUrl: `${str(env.SUPABASE_URL).replace(/\/+$/, "")}/functions/v1/postman/api/mcp` });
  }
  const clientId = str(b.clientId || url.searchParams.get("clientId"));
  if (!clientId) return errJson("Which connection?");
  if (action === "revoke") {
    for (const t of tokens.filter((x) => str(x.data.clientId) === clientId))
      await deleteDocPath(env, `mcpTokens/${t.id}`);
    return json({ ok: true });
  }
  if (action === "set_write" || action === "write") {
    for (const t of tokens.filter((x) => str(x.data.clientId) === clientId)) {
      const scopes = b.write === true ? MCP_SCOPES : ["tools:read"];
      await patchDoc(env, `mcpTokens/${t.id}`, { scopes });
    }
    return json({ ok: true, write: b.write === true });
  }
  return errJson("Unknown action.");
}
async function handleMcpRegister(env, req) {
  const b = await readJson(req);
  const redirects = Array.isArray(b.redirect_uris) ? b.redirect_uris.map(str).filter((u) => /^https:\/\//.test(u) || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(u)).slice(0, 5) : [];
  if (!redirects.length) return errJson("A redirect address is required.");
  const clientId = "mcpc_" + randTok("", 32).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 43);
  await setDoc(env, `mcpClients/${clientId}`, { name: clipS(b.client_name, 80) || "MCP client",
    redirectUris: redirects, createdAt: Date.now() });
  return json({ client_id: clientId, client_name: clipS(b.client_name, 80) || "MCP client",
    redirect_uris: redirects, grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"], token_endpoint_auth_method: "none" }, 201);
}
async function handleMcpAuthorize(env, req) {
  const b = req.method === "GET" ? Object.fromEntries(new URL(req.url).searchParams) : await readJson(req);
  const clientId = str(b.client_id || b.clientId), redirect = str(b.redirect_uri || b.redirectUri);
  const client = clientId ? await getDoc(env, `mcpClients/${clientId}`) : null;
  if (!client) return errJson("Unknown app. Register it again from your MCP client.", 404);
  const allowed = Array.isArray(client.redirectUris) ? client.redirectUris.map(str) : [];
  if (!allowed.includes(redirect)) return errJson("That return address does not match the registered app.", 403);
  if (req.method === "GET" || str(b.action) === "info")
    return json({ ok: true, clientName: str(client.name), scopes: MCP_SCOPES,
      note: "Approving lets this app use your AgenticVenus tools. Writes still ask you first unless you allow them." });
  const { uid } = await authUid(env, req);
  if (str(b.action) === "deny") return json({ ok: true, redirect: `${redirect}?error=access_denied&state=${encodeURIComponent(str(b.state))}` });
  const code = "mc_" + randTok("", 32);
  const scopes = b.write === true ? MCP_SCOPES : ["tools:read"];
  await setDoc(env, `mcpCodes/${(await sha256hex(code)).slice(0, 40)}`, {
    uid, clientId, redirectUri: redirect, scopes,
    challenge: str(b.code_challenge || b.codeChallenge), expiresAt: Date.now() + 10 * 60_000 });
  return json({ ok: true, redirect: `${redirect}?code=${encodeURIComponent(code)}&state=${encodeURIComponent(str(b.state))}` });
}
async function handleMcpToken(env, req) {
  const raw = await req.text();
  let b = {};
  try { b = JSON.parse(raw); } catch { b = Object.fromEntries(new URLSearchParams(raw)); }
  const issue = async (uid, clientId, scopes) => {
    const access = "mca_" + randTok("", 32), refresh = "mcr_" + randTok("", 32);
    await setDoc(env, `mcpTokens/${(await sha256hex(access)).slice(0, 40)}`,
      { uid, clientId, scopes, kind: "access", expiresAt: Date.now() + 3600_000 });
    await setDoc(env, `mcpTokens/${(await sha256hex(refresh)).slice(0, 40)}`,
      { uid, clientId, scopes, kind: "refresh", expiresAt: Date.now() + 30 * DAY });
    return json({ access_token: access, token_type: "Bearer", expires_in: 3600,
      refresh_token: refresh, scope: scopes.join(" ") });
  };
  if (str(b.grant_type) === "refresh_token") {
    const id = (await sha256hex(str(b.refresh_token))).slice(0, 40);
    const d = await getDoc(env, `mcpTokens/${id}`);
    if (!d || d.kind !== "refresh" || Number(d.expiresAt || 0) < Date.now())
      return json({ error: "invalid_grant" }, 400);
    await deleteDocPath(env, `mcpTokens/${id}`);
    return issue(str(d.uid), str(d.clientId), Array.isArray(d.scopes) ? d.scopes : ["tools:read"]);
  }
  const id = (await sha256hex(str(b.code))).slice(0, 40);
  const d = await getDoc(env, `mcpCodes/${id}`);
  if (!d || Number(d.expiresAt || 0) < Date.now()) return json({ error: "invalid_grant" }, 400);
  if (str(b.client_id) && str(b.client_id) !== str(d.clientId)) return json({ error: "invalid_client" }, 400);
  if (str(b.redirect_uri) && str(b.redirect_uri) !== str(d.redirectUri)) return json({ error: "invalid_grant" }, 400);
  if (d.challenge) {
    const got = b64url(await crypto.subtle.digest("SHA-256", enc.encode(str(b.code_verifier))));
    if (!safeEq(got, str(d.challenge))) return json({ error: "invalid_grant" }, 400);
  }
  await deleteDocPath(env, `mcpCodes/${id}`);
  return issue(str(d.uid), str(d.clientId), Array.isArray(d.scopes) ? d.scopes : ["tools:read"]);
}
async function handleMcpRpc(env, req) {
  const auth = await mcpAuth(env, req);
  if (!auth) return json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "Sign in to AgenticVenus MCP first." } }, 401);
  const b = await readJson(req), method = str(b.method), id = b.id ?? null;
  const reply = (result) => json({ jsonrpc: "2.0", id, result });
  if (method === "initialize") return reply({ protocolVersion: "2025-03-26",
    capabilities: { tools: {} }, serverInfo: { name: "AgenticVenus", version: "1.0" } });
  if (method === "notifications/initialized") return new Response(null, { status: 202, headers: cors });
  if (method === "ping") return reply({});
  if (method === "tools/list") {
    const specs = await cxSpecs(env, auth.uid, "").catch(() => []);
    return reply({ tools: specs.slice(0, 200).map((s) => ({ name: str(s.name),
      description: str(s.description), inputSchema: { type: "object", properties: {} } })) });
  }
  if (method === "tools/call") {
    const name = str(obj(b.params).name), args = obj(obj(b.params).arguments);
    const write = /send|create|update|delete|post|pay|book/i.test(name);
    if (write && !auth.scopes.includes("tools:write"))
      return reply({ isError: true, content: [{ type: "text",
        text: "This connection is read-only. Allow writes on the MCP connections page first." }] });
    const r = await cxRunTool(env, auth.uid, "", name, args, false, false).catch((e) => ({ ok: false, text: str(e.message) }));
    return reply({ isError: !r?.ok, content: [{ type: "text", text: clipS(r?.text || "Done.", 8000) }] });
  }
  return json({ jsonrpc: "2.0", id, error: { code: -32601, message: "Unknown method." } });
}
// ---- /computer-setup, /repo, /fix, /fount ----
async function handleComputerSetup(env, req) {
  const { uid, email } = await authUid(env, req);
  const b = await readJson(req), action = str(b.action || "status");
  if (action === "web") {
    const url = str(b.url);
    if (!/^https:\/\//.test(url) || !publicHostOk(new URL(url).hostname))
      return errJson("Send a public https page to read.");
    const r = await fetch(url, { headers: { "User-Agent": "AgenticVenus" } });
    const html = (await r.text()).slice(0, 200_000);
    const text = html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 12000);
    return json({ ok: r.ok, url, text });
  }
  const { exec, sandboxId } = await cloudExecFor(env, uid, email);
  if (action === "ping") return json({ ok: true, sandboxId });
  if (action === "status") {
    const r = await exec(`echo "node:$(node -v 2>/dev/null)"; echo "python:$(python3 --version 2>&1)"; echo "git:$(git --version 2>/dev/null)"; echo "chrome:$(command -v google-chrome chromium chromium-browser 2>/dev/null | head -1)"; df -h / | tail -1`, 30_000);
    return json({ ok: true, sandboxId, status: r.stdout.slice(0, 2000), ready: /node:v/.test(r.stdout) });
  }
  if (action === "setup") {
    const r = await exec(`mkdir -p ~/workspace ~/.venus && echo ready`, 30_000);
    return json({ ok: r.exitCode === 0, sandboxId, message: "Cloud computer workspace is ready." });
  }
  return errJson("Unknown action.");
}
async function handleRepo(env, req) {
  const { uid, email } = await authUid(env, req);
  const b = await readJson(req), action = str(b.action || "info");
  const { exec } = await cloudExecFor(env, uid, email);
  const ws = "~/workspace";
  if (action === "info" || action === "status") {
    const r = await exec(`cd ${ws} 2>/dev/null && git rev-parse --is-inside-work-tree 2>/dev/null && git remote -v | head -2 && git branch --show-current && git status --porcelain | head -20; echo DONE`, 30_000);
    const inside = /true/.test(r.stdout);
    return json({ ok: true, repo: inside ? { connected: true, detail: r.stdout.replace("DONE", "").trim().slice(0, 1200) } : null,
      message: inside ? "" : "No repo cloned on the cloud computer yet." });
  }
  if (action === "clone") {
    const url = str(b.url);
    if (!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+(\.git)?$/.test(url))
      return errJson("Send a GitHub repo link like https://github.com/owner/repo");
    const r = await exec(`mkdir -p ${ws} && cd ${ws} && (git clone --depth 50 ${shellQ(url)} repo 2>&1 | tail -3) && echo CLONED`, 180_000);
    return json({ ok: /CLONED/.test(r.stdout), message: /CLONED/.test(r.stdout) ? "Repo cloned on the cloud computer." : clipS(r.stdout + r.stderr, 300) });
  }
  if (action === "push") {
    return errJson("Pushing needs your explicit go-ahead for that commit. Review the changes in chat, then approve the push there — it is never automatic.", 403);
  }
  return errJson("Unknown action.");
}
async function handleFix(env, req) {
  const { uid } = await authUid(env, req);
  const b = await readJson(req), action = str(b.action || "fix");
  if (action === "stats") {
    const rows = await listDocs(env, `users/${uid}/repairs`, 100);
    return json({ ok: true, stats: { total: rows.length,
      fixed: rows.filter((d) => d.data.status === "fixed").length,
      pending: rows.filter((d) => d.data.status === "pending").length } });
  }
  if (action === "approve") {
    const id = str(b.repairId).replace(/[^A-Za-z0-9_-]/g, "");
    const d = id ? await getDoc(env, `users/${uid}/repairs/${id}`) : null;
    if (!d) return errJson("That repair is no longer waiting.", 404);
    await patchDoc(env, `users/${uid}/repairs/${id}`, { status: "approved", decidedAt: Date.now() });
    return json({ ok: true, message: "Approved. Open the app and the fix runs there; nothing changes silently." });
  }
  const problem = clipS(b.problem || b.error || b.message, 600);
  const id = "fix_" + randTok("", 8).replace(/[^A-Za-z0-9]/g, "");
  await setDoc(env, `users/${uid}/repairs/${id}`, { problem, status: "pending", at: Date.now(),
    kind: clipS(b.kind, 60) });
  return json({ ok: true, repairId: id, status: "pending",
    message: "Noted. The app will retry safely (refresh sign-in, reload) and ask before anything bigger." });
}
async function handleFount(env, req) {
  const { uid } = await authUid(env, req);
  const b = await readJson(req), action = str(b.action || "boot");
  if (str(env.FOUNT_ENABLED) !== "1")
    return json({ ok: true, enabled: false, note: "Fount learning is off. Nothing is collected." });
  if (action === "boot") {
    const c = await getDoc(env, `fount_consent/${uid}`).catch(() => null);
    const digest = await getDoc(env, `fount_digest/${uid}`).catch(() => null);
    return json({ ok: true, enabled: true, consent: c?.on === true, digest: digest ? str(digest.text).slice(0, 4000) : "" });
  }
  if (action === "consent") {
    await setDoc(env, `fount_consent/${uid}`, { on: b.on === true, at: Date.now() });
    return json({ ok: true, consent: b.on === true });
  }
  if (action === "forget") {
    for (const col of ["fount_consent", "fount_personal", "fount_digest"])
      await deleteDocPath(env, `${col}/${uid}`).catch(() => {});
    return json({ ok: true, message: "Forgotten. Your Fount data is deleted." });
  }
  if (action === "capture" || action === "feedback") {
    const c = await getDoc(env, `fount_consent/${uid}`).catch(() => null);
    if (c?.on !== true) return json({ ok: true, saved: false, note: "Consent is off, so nothing was saved." });
    const id = "fe" + Date.now().toString(36);
    await setDoc(env, `fount_episodes/${uid}_${id}`, { uid, kind: action,
      text: clipS(b.text || b.note, 2000), good: b.good === true, at: Date.now() });
    return json({ ok: true, saved: true });
  }
  if (action === "stats") {
    const rows = (await queryDocs(env, "fount_episodes", "uid", uid, 100).catch(() => []));
    return json({ ok: true, enabled: true, episodes: rows.length });
  }
  if (action === "curate") return json({ ok: true, message: "Curation runs from stored episodes when enough consent data exists. Nothing is faked." });
  return errJson("Unknown action.");
}
// ---- /tijori: owner check + complete (secrets never leave Firebase) ----
const TIJORI_REQUIRED = ["FIREBASE_PROJECT_ID", "FIREBASE_CLIENT_EMAIL", "FIREBASE_PRIVATE_KEY",
  "FIREBASE_API_KEY", "E2B_API_KEY", "WHOP_API_KEY", "WHOP_WEBHOOK_SECRET", "WHOP_PLAN_PRO",
  "WHOP_PLAN_PLUS", "WHOP_PLAN_MAX", "RESEND_API_KEY"];
async function handleTijori(env, req, complete) {
  const { uid, email } = await authUid(env, req);
  const owner = await isOwner(env, email);
  if (!complete) return json({ ok: true, owner });
  if (!owner) return errJson("Only the owner can finish the tijori setup.", 403);
  const doc = await getDoc(env, `users/${uid}/tijori/owner`).catch(() => null);
  const secrets = obj(doc?.secrets);
  const missing = TIJORI_REQUIRED.filter((k) => !str(secrets[k]));
  if (missing.length) return json({ ok: false, missing,
    message: `Still missing: ${missing.join(", ")}. Add them in the tijori page, then finish.` }, 400);
  await setDoc(env, "ops/tijoriSetup", { complete: true, enabled: false, by: uid, at: Date.now() });
  return json({ ok: true, message: "Tijori complete and closed. Keys stay sealed in Firebase; reopen only from Firestore." });
}
// ---- /vmaps + tiles ----
async function handleVmaps(env, req) {
  const { uid, email } = await authUid(env, req);
  await requirePaid(env, uid, email);
  const b = await readJson(req), tool = str(b.tool || b.action || "vmaps.find");
  const q = clipS(b.query || b.q || b.place, 160);
  const ua = { "User-Agent": "AgenticVenus/1.0 (agenticvnus.xyz)" };
  if (tool.endsWith("geocode") || tool.endsWith("find") || tool.endsWith("nearby") || tool.endsWith("leads")) {
    if (!q) return errJson("Tell me the place to find.");
    const r = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=8&q=${encodeURIComponent(q)}`, { headers: ua });
    const rows = await r.json().catch(() => []);
    return json({ ok: true, places: (Array.isArray(rows) ? rows : []).map((x) => ({
      name: str(x.display_name), lat: Number(x.lat), lon: Number(x.lon), type: str(x.type) })) });
  }
  if (tool.endsWith("reverse")) {
    const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${Number(b.lat)}&lon=${Number(b.lon)}`, { headers: ua });
    const j = await r.json().catch(() => ({}));
    return json({ ok: true, place: str(j.display_name) });
  }
  if (tool.endsWith("route")) {
    const from = obj(b.from), to = obj(b.to);
    const coords = `${Number(from.lon)},${Number(from.lat)};${Number(to.lon)},${Number(to.lat)}`;
    const r = await fetch(`https://router.project-osrm.org/route/v1/driving/${coords}?overview=false`, { headers: ua });
    const j = await r.json().catch(() => ({}));
    const route = j.routes?.[0];
    if (!route) return errJson("No route found between those places.");
    return json({ ok: true, distanceKm: Math.round(route.distance / 100) / 10,
      minutes: Math.round(route.duration / 60) });
  }
  if (tool.endsWith("whatsapp")) {
    const phone = str(b.phone).replace(/\D/g, "");
    if (phone.length < 8) return errJson("That phone number looks wrong.");
    return json({ ok: true, url: `https://wa.me/${phone}?text=${encodeURIComponent(clipS(b.text, 500))}`,
      note: "Open this link to send. Nothing sends by itself." });
  }
  return errJson("Unknown map tool.");
}
async function handleVmapsTile(env, req, path) {
  const m = /\/tiles\/(\d+)\/(\d+)\/(\d+)/.exec(path);
  if (!m) return errJson("Bad tile.", 404);
  const [, z, x, y] = m;
  if (Number(z) > 19) return errJson("Bad tile.", 404);
  const r = await fetch(`https://tile.openstreetmap.org/${z}/${x}/${y}.png`,
    { headers: { "User-Agent": "AgenticVenus/1.0 (agenticvnus.xyz)" } });
  if (!r.ok) return errJson("Tile unavailable.", 502);
  return new Response(await r.arrayBuffer(), { headers: {
    "Content-Type": "image/png", "Cache-Control": "public, max-age=86400", ...cors } });
}
// ---- sites public / data / track (visitor side) ----
const cleanSlugP = (s) => str(s).toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/-+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
async function siteBySlugOrHost(env, slug, host) {
  let id = cleanSlugP(slug);
  if (!id && host) {
    const d = await getDoc(env, `siteDomains/${str(host).toLowerCase()}`).catch(() => null);
    id = cleanSlugP(d?.slug);
  }
  if (!id) return null;
  const s = await getDoc(env, `sites/${id}`).catch(() => null);
  return s ? { id, data: s } : null;
}
async function handleSitePublic(env, req) {
  const u = new URL(req.url);
  const found = await siteBySlugOrHost(env, u.searchParams.get("slug"), u.searchParams.get("host"));
  if (!found) return errJson("This website does not exist.", 404);
  const s = found.data, settings = obj(s.settings);
  return json({ slug: found.id, kind: str(s.kind), title: str(s.title), content: str(s.content),
    files: obj(s.files), updatedAt: Number(s.updatedAt || 0),
    settings: { title: str(settings.title), description: str(settings.description),
      emoji: str(settings.emoji || "🌐"), trackVisits: settings.trackVisits !== false,
      supabaseUrl: str(settings.supabaseUrl), supabaseKey: str(settings.supabaseKey) } });
}
async function handleSiteData(env, req) {
  const b = await readJson(req);
  const found = await siteBySlugOrHost(env, b.slug, "");
  if (!found) return errJson("This website does not exist.", 404);
  const op = str(b.op || b.action), args = Array.isArray(b.args) ? b.args.map(str) : [str(b.key), str(b.value)];
  const key = str(args[0]).slice(0, 200);
  const kvId = `${found.id}__${(await sha256hex(key)).slice(0, 28)}`;
  if (op === "get") {
    const d = await getDoc(env, `siteData/${kvId}`);
    if (!d) return errJson("not found", 404);
    return json({ key, value: str(d.value), shared: true });
  }
  if (op === "set") {
    const value = str(args[1]);
    if (!key) return errJson("A key is needed.");
    if (value.length > 200_000) return errJson("value too large (200 KB max)");
    await setDoc(env, `siteData/${kvId}`, { slug: found.id, key, value, at: Date.now() });
    return json({ key, value, shared: true });
  }
  if (op === "delete") {
    const had = Boolean(await getDoc(env, `siteData/${kvId}`).catch(() => null));
    await deleteDocPath(env, `siteData/${kvId}`);
    return json({ key, deleted: had, shared: true });
  }
  if (op === "list") {
    const rows = await queryDocs(env, "siteData", "slug", found.id, 2000).catch(() => []);
    return json({ keys: rows.map((d) => str(d.data.key)).filter((k) => k.startsWith(str(args[0]))),
      prefix: str(args[0]), shared: true });
  }
  return errJson("unknown storage operation");
}
async function handleSiteTrack(env, req) {
  const b = await readJson(req);
  const found = await siteBySlugOrHost(env, b.slug, "");
  if (!found || obj(found.data.settings).trackVisits === false) return json({ ok: true });
  const vid = (await sha256hex(found.id + "|" + str(b.vid).slice(0, 60))).slice(0, 24);
  const day = new Date().toISOString().slice(0, 10);
  const seen = await getDoc(env, `siteStats/${found.id}/visitors/${vid}`).catch(() => null);
  if (!seen) await setDoc(env, `siteStats/${found.id}/visitors/${vid}`, { at: Date.now() }).catch(() => {});
  const stats = (await getDoc(env, `siteStats/${found.id}`).catch(() => null)) || {};
  const bump = (o, k) => ({ ...obj(o), [k]: Number(obj(o)[k] || 0) + 1 });
  const mapKey = (s) => str(s || "other").toLowerCase().replace(/[^a-z0-9_-]+/g, "_").slice(0, 40) || "other";
  let refHost = "direct";
  try { refHost = new URL(str(b.ref)).hostname || "direct"; } catch { /* direct */ }
  await setDoc(env, `siteStats/${found.id}`, { ...stats,
    views: Number(stats.views || 0) + 1, uniques: Number(stats.uniques || 0) + (seen ? 0 : 1),
    days: bump(stats.days, day), ...(seen ? {} : { udays: bump(stats.udays, day) }),
    refs: bump(stats.refs, mapKey(refHost)), devices: bump(stats.devices, mapKey(b.device)),
    countries: bump(stats.countries, mapKey(b.country || "unknown")),
    paths: bump(stats.paths, mapKey(b.path || "home")), last: Date.now() }).catch(() => {});
  await patchDoc(env, `sites/${found.id}`, { views: Number(found.data.views || 0) + 1 }).catch(() => {});
  return json({ ok: true });
}
// ---- /web-push: installed-PWA/browser subscriptions (sender: pushToWeb above); Android app push is FCM /devices ----
async function handleWebPush(env, req) {
  const { uid } = await authUid(env, req);
  const b = req.method === "GET" ? {} : await readJson(req);
  const action = str(b.action || (req.method === "DELETE" ? "unsubscribe" : req.method === "GET" ? "vapid" : "subscribe"));
  if (action === "vapid" || action === "key") {
    // Auto-provisioned pair (env override or Firestore ops/vapid): the
    // public half only ever leaves here. This is what lets the installed
    // iPhone PWA subscribe with no manual key setup anywhere.
    const keys = await vapidKeys(env).catch(() => null);
    return json({ ok: Boolean(keys), publicKey: keys ? keys.publicKey : null,
      note: keys ? "" : "Notifications are not set up yet." });
  }
  const sub = obj(b.subscription ?? b);
  const endpoint = str(sub.endpoint);
  if (!endpoint.startsWith("https://")) return errJson("That browser subscription looks wrong.");
  const id = (await sha256hex(endpoint)).slice(0, 40);
  if (action === "unsubscribe" || req.method === "DELETE") {
    await deleteDocPath(env, `users/${uid}/webPush/${id}`);
    return json({ ok: true });
  }
  await setDoc(env, `users/${uid}/webPush/${id}`, { endpoint, keys: obj(sub.keys), at: Date.now() });
  return json({ ok: true, note: "Saved. Notifications will reach this device." });
}
// ---- /agent: run control docs (the app runs the agent with the user key) ----
async function handleAgent(env, req) {
  const { uid } = await authUid(env, req);
  const b = await readJson(req), action = str(b.action || "list");
  const view = (d) => ({ id: d.id, chatId: str(d.data.chatId), status: str(d.data.status || "running"),
    task: clipS(d.data.task, 300), createdAt: Number(d.data.createdAt || 0),
    updatedAt: Number(d.data.updatedAt || 0), result: clipS(d.data.result, 2000),
    autoApprove: d.data.autoApprove === true, pending: d.data.pending ?? null });
  if (action === "list") {
    const runs = (await listDocs(env, `users/${uid}/runs`, 60)).map(view)
      .sort((x, y) => y.createdAt - x.createdAt).slice(0, 30);
    const latch = await getDoc(env, `users/${uid}/agentLatch/main`).catch(() => null);
    return json({ ok: true, runs, latch: str(latch?.reason) || null });
  }
  if (action === "start") {
    const chatId = chatIdOk(b.chatId), task = clipS(b.task, 4000);
    if (!chatId || !task) return errJson("Open a chat and tell the agent the task.");
    const id = "run_" + randTok("", 12).replace(/[^A-Za-z0-9]/g, "");
    await setDoc(env, `users/${uid}/runs/${id}`, { chatId, task, status: "queued_app",
      autoApprove: b.autoApprove === true, createdAt: Date.now(), updatedAt: Date.now(), runner: "app" });
    await pushToPhones(env, uid, "Task queued", clipS(task, 140), "/dashboard");
    return json({ ok: true, runId: id, status: "queued_app",
      message: "Queued. It runs in the app with your key when the app is open — no server run is faked." });
  }
  if (action === "set_mode") {
    const chatId = chatIdOk(b.chatId);
    if (chatId) await patchDoc(env, `users/${uid}/chats/${chatId}`, { autoApprove: b.autoApprove === true }).catch(() => {});
    return json({ ok: true, autoApprove: b.autoApprove === true });
  }
  if (action === "latch_clear") {
    await deleteDocPath(env, `users/${uid}/agentLatch/main`).catch(() => {});
    return json({ ok: true });
  }
  if (action === "report") {
    const id = "rep_" + randTok("", 8).replace(/[^A-Za-z0-9]/g, "");
    await setDoc(env, `users/${uid}/reports/${id}`, { text: clipS(b.text || b.report, 4000), at: Date.now() });
    return json({ ok: true });
  }
  const runId = str(b.runId || b.id).replace(/[^A-Za-z0-9_-]/g, "");
  const run = runId ? await getDoc(env, `users/${uid}/runs/${runId}`) : null;
  if (!run) return errJson("Run not found.", 404);
  if (action === "status") return json({ ok: true, run: view({ id: runId, data: run }) });
  const patch = { updatedAt: Date.now() };
  if (action === "stop") patch.status = "stopped";
  else if (action === "continue") patch.status = "queued_app";
  else if (action === "nudge" || action === "steer") patch.steer = clipS(b.text || b.message, 2000);
  else if (action === "reply") { patch.reply = clipS(b.text || b.message, 4000); patch.pending = null; patch.status = "queued_app"; }
  else if (action === "takeover_start") patch.takeover = { at: Date.now(), beat: Date.now() };
  else if (action === "takeover_beat") patch.takeover = { ...obj(run.takeover), beat: Date.now() };
  else if (action === "takeover_handback") { patch.takeover = null; patch.status = "queued_app"; }
  else return errJson("Unknown action.");
  await patchDoc(env, `users/${uid}/runs/${runId}`, patch);
  return json({ ok: true, run: view({ id: runId, data: { ...run, ...patch } }) });
}


// RS256 with the Firebase service-account key (Supabase secret only).
async function signRs256(env, input) {
  const pem = str(env.FIREBASE_PRIVATE_KEY).replace(/\\n/g, "\n");
  const der = Uint8Array.from(atob(pem.replace(/-----[^-]+-----/g, "").replace(/\s/g, "")), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  return b64url(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, enc.encode(input)));
}
// Firebase custom token for the PC app after browser sign-in. Same shape
// the Admin SDK mints; the app trades it via signInWithCustomToken and the
// session then persists in the app profile (reopen = straight to chats).
export async function mintCustomToken(env, uid, now = Math.floor(Date.now() / 1000)) {
  const head = b64url(enc.encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const body = b64url(enc.encode(JSON.stringify({
    iss: env.FIREBASE_CLIENT_EMAIL, sub: env.FIREBASE_CLIENT_EMAIL,
    aud: "https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit",
    iat: now, exp: now + 3600, uid })));
  return `${head}.${body}.${await signRs256(env, `${head}.${body}`)}`;
}
// ---- /native-auth: PC app sign-in through the real system browser ----
// The browser tab (already signed in with Google) calls /start with its ID
// token + the app's PKCE challenge and gets a one-time code; the app
// redeems code + verifier for a custom token. A stolen code is useless
// without the verifier, which never leaves the app. Mirrors the website's
// app/api/native-auth routes so both paths share the nativeAuth docs.
const sha256b64url = async (v) => b64url(await crypto.subtle.digest("SHA-256", enc.encode(str(v))));
async function handleNativeAuthStart(env, req) {
  const { uid } = await authUid(env, req);
  const b = await readJson(req);
  const challenge = str(b.challenge);
  if (!/^[A-Za-z0-9_-]{43}$/.test(challenge)) return errJson("Bad challenge.");
  const code = randTok("", 32);
  const exp = Date.now() + 120_000;
  await setDoc(env, `nativeAuth/${await sha256hex(code)}`, { uid, challenge, exp });
  return json({ ok: true, code });
}
async function handleNativeAuthRedeem(env, req) {
  const b = await readJson(req);
  const code = str(b.code), verifier = str(b.verifier);
  if (!/^[A-Za-z0-9_-]{43}$/.test(code) || !/^[A-Za-z0-9_-]{43,128}$/.test(verifier)) {
    return errJson("Login code is invalid. Try again.");
  }
  const path = `nativeAuth/${await sha256hex(code)}`;
  const d = await getDoc(env, path).catch(() => null);
  if (!d?.uid || !d.challenge || Number(d.exp ?? 0) < Date.now()) return errJson("Login code is invalid or expired. Try again.");
  if (!safeEq(await sha256b64url(verifier), str(d.challenge))) return errJson("Login code is invalid. Try again.");
  await deleteDocPath(env, path); // single use
  return json({ ok: true, token: await mintCustomToken(env, str(d.uid)) });
}

// ---- Venus Dive (29 Dec 2026): POST /venus-dive/step + /venus-dive/end ----
// Mirror of app/api/venus-dive/step|end for the app shell (desktop overlay
// + in-chat web stream), which has no website server behind it. Same
// contract: Firebase ID token auth, one frame per step (used once, never
// stored or logged), minutes metering + session cap, server safety gate
// (send/delete/pay/credential steps never leave as executable actions).
// The pure step logic below mirrors lib/venus-dive-core.mjs — keep in sync.
// overlay can map them onto any screen size / DPI.

export const DIVE_STATUSES = ["working", "needs_approval", "done", "stuck", "blocked"];
export const DIVE_ACTION_TYPES = [
  "move", "click", "double_click", "right_click", "drag",
  "type", "key", "scroll", "wait", "open_app",
];

const DIVE_MAX_COMMAND_CHARS = 2000;
const DIVE_MAX_FRAME_B64_CHARS = 4_500_000; // ~3.3 MB of JPEG/PNG, plenty for one frame
const DIVE_MAX_HISTORY_ITEMS = 20;
const DIVE_MAX_ACTIONS = 8;

/** Prince's recommended models (display names). Availability depends on the
 *  provider/plan the user has connected; these are a recommendation, not a
 *  verified catalog entry. */
export const DIVE_RECOMMENDED_MODELS = ["GPT-6.3 Astra", "Fable 5.2"];
const DIVE_MODEL_GUIDANCE =
  "Venus Dive runs on the model selected in your chat — no separate model needed. GPT-6.3 Astra and Fable 5.2 are recommended for the best results, but they are only a recommendation: if your chat model is different, Venus Dive still runs on your chat model.";

const diveClamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const dStr = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const dNum = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Chat model pehle (Prince, 29 Dec): dive hamesha chat ke model se koshish
 *  karta hai. Agar wo model screen dekh hi nahi sakta (vision nahi), to
 *  chup-chaap fail nahi — ye saaf message aata hai. Recommended model
 *  sirf salah hai, majboori nahi. */
export function diveVisionErrorMessagePure(model, errText) {
  const t = String(errText || "");
  if (!/(vision|image|multimodal|media|picture|screenshot)/i.test(t)) return null;
  if (!/(support|unsupported|not|invalid|cannot|can't|unable|reject|unknown|bad request|400)/i.test(t)) return null;
  return `Your chat model \u201c${model}\u201d could not see the screen \u2014 it may not support vision/images. Venus Dive tried your chat model first. Pick a vision model in the chat to dive (GPT-6.3 Astra / Fable 5.2 are recommended, not required).`;
}

/** Backup models on the SAME key when the chat model is busy/limited/high
 *  demand (30 Dec: flash said "high demand", whole dive failed + minute
 *  charged). Mirror of lib/venus-dive-core.mjs diveFallbackModels and
 *  lib/direct-chat.ts fallbackModels. Chat model always first. */
export function diveFallbackModels(provider, model) {
  const m = String(model ?? "").trim();
  const out = m ? [m] : [];
  const add = (x) => { if (x && !out.includes(x)) out.push(x); };
  if (provider === "gemini") {
    if (/-flash$/.test(m)) add(`${m}-lite`);
    if (/-pro$/.test(m)) add(m.replace(/-pro$/, "-flash"));
    add("gemini-2.5-flash");
    add("gemini-2.5-flash-lite");
  } else if (provider === "openai") add("gpt-4o-mini");
  else if (provider === "anthropic") add("claude-haiku-4-5-20251001");
  else if (provider === "grok") add("grok-4-fast");
  return out;
}
/** Busy/limited/down = next backup model. Refused key / no-vision never
 *  fall back silently. Mirror of diveRetryableModelError. */
export function diveRetryableModelError(err) {
  const status = Number(err?.status) || 0;
  if (status === 401 || status === 403) return false;
  if (status === 404 || status === 408 || status === 429 || status >= 500) return true;
  const t = String(err?.message || err || "");
  if (diveVisionErrorMessagePure("model", t)) return false;
  return /(high demand|overloaded|rate.?limit|too many requests|capacity|unavailable|timed? ?out|took too long|fetch failed|network|econn|socket|aborted|try again later|\b429\b|\b50[0234]\b)/i.test(t);
}
/** One clean line when every model is busy: names the CHAT model picked,
 *  never a backup, and says no minute was charged. */
export function diveBusyMessage(model) {
  return `Your chat model ${model} is busy right now (high demand), and its backup models are busy too. Wait a minute and dive again. No dive minutes were used for this failed step.`;
}
/** Real work worth metering: done / actions / proposed approval batch.
 *  Stuck, blocked, unusable reply = no charge (30 Dec). */
export function diveWorkedReply(gated) {
  if (!gated || gated.parseError) return false;
  if (gated.status === "done") return true;
  if (Array.isArray(gated.actions) && gated.actions.length) return true;
  return Boolean(gated.approval && Array.isArray(gated.approval.proposed) && gated.approval.proposed.length);
}
/** Model answers in the shown image's space; map a crop back to full-screen
 *  0..1000 in code (model doing that arithmetic = wrong clicks). */
export function mapDiveCropCoords(result, crop) {
  if (!result || !crop || !(crop.w > 0) || !(crop.h > 0) || (crop.w >= 1000 && crop.h >= 1000)) return result;
  const mx = (x) => Math.round(diveClamp(crop.x + (x / 1000) * crop.w, 0, 1000));
  const my = (y) => Math.round(diveClamp(crop.y + (y / 1000) * crop.h, 0, 1000));
  const mapAction = (a) => {
    if (!a || typeof a !== "object") return a;
    const out = { ...a };
    if (Number.isFinite(out.x)) out.x = mx(out.x);
    if (Number.isFinite(out.y)) out.y = my(out.y);
    if (Number.isFinite(out.x2)) out.x2 = mx(out.x2);
    if (Number.isFinite(out.y2)) out.y2 = my(out.y2);
    return out;
  };
  return {
    ...result,
    actions: Array.isArray(result.actions) ? result.actions.map(mapAction) : result.actions,
    ...(result.approval && Array.isArray(result.approval.proposed)
      ? { approval: { ...result.approval, proposed: result.approval.proposed.map(mapAction) } }
      : {}),
  };
}

// ---- Custom ("Add custom") provider in Venus Dive ----
// The chat may run on the person's own OpenAI-compatible endpoint. Its key
// and URL ride with the step (the sealed box only opens on their device);
// they are used for this one call, never stored or logged here. The URL is
// re-normalised and SSRF-guarded server-side: https only, never a private,
// loopback, link-local or metadata address. Mirrors
// lib/custom-provider-core.mjs — keep in sync.
export function isPrivateHostPure(hostname) {
  const h = str(hostname).trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!h) return true;
  if (h === "localhost" || h.endsWith(".local") || h.endsWith(".internal") || h.endsWith(".home") || h.endsWith(".lan")) return true;
  if (h.includes(":")) return h === "::" || h === "::1" || /^fe[89ab]/.test(h) || /^f[cd]/.test(h) || h.startsWith("::ffff:");
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const a = Number(m[1]), b = Number(m[2]);
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) || a >= 224;
}
/** Base URL -> chat-completions URL (/v1 added when missing), or null. */
export function customChatUrlPure(baseUrl) {
  const raw = str(baseUrl).trim();
  if (!raw || raw.length > 500 || /\s/.test(raw)) return null;
  let url;
  try { url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`); } catch { return null; }
  if (url.protocol !== "https:" || url.username || url.password) return null;
  if (!url.hostname.includes(".") || isPrivateHostPure(url.hostname)) return null;
  url.search = ""; url.hash = "";
  let path = url.pathname.replace(/\/+$/, "");
  if (/\/chat\/completions$/i.test(path)) { /* already the full address */ }
  else if (/\/v\d+([.-]\d+)?$/i.test(path)) path = `${path}/chat/completions`;
  else path = `${path}/v1/chat/completions`;
  url.pathname = path;
  return url.toString();
}
export function customHttpErrorPure(name, status, detail = "", apiKey = "") {
  const label = str(name).trim().slice(0, 40) || "Your custom provider";
  let d = str(detail).replace(/\s+/g, " ").trim().slice(0, 200);
  if (apiKey && d.includes(apiKey)) d = "";
  if (/sk-[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{8,}/.test(d)) d = "";
  if (status === 401 || status === 403)
    return `${label} refused this API key. Check the key in Settings \u2192 API providers \u2192 ${label}, then dive again.`;
  if (status === 404)
    return `${label} could not find that model or address. Check the model id and provider URL in Settings \u2192 API providers \u2192 ${label}, then dive again.`;
  if (status === 429) return `${label} is limiting requests right now. Wait a minute and dive again.`;
  if (status === 402) return `Your ${label} account has no credit left. Add credit with the provider, or pick another model in the chat.`;
  if (status >= 500) return `${label} is having trouble right now. Please try again in a few minutes.`;
  return d ? `${label} could not answer: ${d}` : `${label} could not answer. Check its URL, key and model id in Settings, then dive again.`;
}
export const isCustomProviderPure = (provider) => /^custom:cx[0-9a-f]{14}$/.test(str(provider).trim().toLowerCase());

/** Best-guess provider for a model name when the desktop does not send one. */
export function diveInferProvider(model) {
  const m = String(model || "").toLowerCase();
  if (/fable|claude|anthropic/.test(m)) return "anthropic";
  if (/gemini|google/.test(m)) return "gemini";
  if (/grok/.test(m)) return "grok";
  if (/gpt|astra|openai|o\d/.test(m)) return "openai";
  return "";
}

function diveNormaliseFrame(frame) {
  let data = "";
  let mediaType = "image/jpeg";
  if (typeof frame === "string") data = frame.trim();
  else if (frame && typeof frame === "object") {
    data = typeof frame.data === "string" ? frame.data.trim() : "";
    if (typeof frame.mediaType === "string" && /^image\/(jpeg|png|webp)$/.test(frame.mediaType)) mediaType = frame.mediaType;
    else if (typeof frame.media_type === "string" && /^image\/(jpeg|png|webp)$/.test(frame.media_type)) mediaType = frame.media_type;
  }
  const dataUrl = data.match(/^data:(image\/(?:jpeg|png|webp));base64,(.+)$/s);
  if (dataUrl) { mediaType = dataUrl[1]; data = dataUrl[2].trim(); }
  data = data.replace(/\s+/g, "");
  return { data, mediaType };
}

function diveNormaliseHistory(history) {
  if (!Array.isArray(history)) return [];
  const out = [];
  for (const item of history.slice(-DIVE_MAX_HISTORY_ITEMS)) {
    if (typeof item === "string") { const t = dStr(item, 500); if (t) out.push(t); continue; }
    if (!item || typeof item !== "object") continue;
    const label = dStr(item.annotation || item.summary || item.content || item.text, 500);
    const acts = Array.isArray(item.actions)
      ? item.actions.map((a) => (a && typeof a === "object" ? dStr(a.type, 24) : "")).filter(Boolean).join(", ")
      : "";
    const status = dStr(item.status, 24);
    const line = [label, acts && `actions: ${acts}`, status && `status: ${status}`].filter(Boolean).join(" · ");
    if (line) out.push(line.slice(0, 600));
  }
  return out;
}

/**
 * Validate one step request body. Returns { ok:true, value } or
 * { ok:false, status, error, code } — never throws on bad input.
 */
export function validateDiveStepBody(body) {
  const b = body && typeof body === "object" ? body : {};
  const command = dStr(b.command, DIVE_MAX_COMMAND_CHARS);
  if (!command) return { ok: false, status: 400, code: "NO_COMMAND", error: "Tell Venus Dive what to do: `command` is required." };

  const frame = diveNormaliseFrame(b.frame);
  if (!frame.data) return { ok: false, status: 400, code: "NO_FRAME", error: "A screenshot `frame` (base64 JPEG) is required for each step." };
  if (frame.data.length > DIVE_MAX_FRAME_B64_CHARS) return { ok: false, status: 413, code: "FRAME_TOO_LARGE", error: "Screenshot frame is too large. Send a smaller JPEG (max ~3 MB)." };
  if (!/^[A-Za-z0-9+/=]+$/.test(frame.data)) return { ok: false, status: 400, code: "BAD_FRAME", error: "`frame` must be base64 image data." };

  const modelProvided = Boolean(dStr(b.model, 120));
  const model = dStr(b.model, 120) || DIVE_RECOMMENDED_MODELS[0];
  const provider = dStr(b.provider, 40).toLowerCase() || diveInferProvider(model);
  const apiKey = typeof b.apiKey === "string" ? b.apiKey.trim() : "";
  const customBaseUrl = dStr(b.customBaseUrl, 500);
  const customName = dStr(b.customName, 40);
  const screen = b.screen && typeof b.screen === "object"
    ? { width: diveClamp(Math.round(dNum(b.screen.width) || 0), 0, 16384), height: diveClamp(Math.round(dNum(b.screen.height) || 0), 0, 16384) }
    : null;

  return {
    ok: true,
    value: {
      command,
      frame: frame.data,
      mediaType: frame.mediaType,
      model,
      modelProvided,
      provider,
      apiKey,
      customBaseUrl,
      customName,
      history: diveNormaliseHistory(b.history),
      screen: screen && screen.width && screen.height ? screen : null,
      step: diveClamp(Math.round(dNum(b.step) || 0), 0, 10000),
      // Live stream: continuous capture, latest frame only. Meta is advisory;
      // the frame itself is still used once and dropped, never stored.
      stream: b.stream && typeof b.stream === "object"
        ? { live: Boolean(b.stream.live), frameSeq: diveClamp(Math.round(dNum(b.stream.frameSeq) || 0), 0, 1_000_000_000) }
        : null,
      redirect: dStr(b.redirect, 500) || null,
      // In-chat dive (same agent, same chat context) vs standalone overlay:
      // metered against different buckets on Free, one combined bucket on paid.
      bucket: b.bucket === "in-chat" ? "in-chat" : "standalone",
      chatId: dStr(b.chatId, 120) || null,
      sessionId: dStr(b.sessionId, 80) || "default",
      context: dStr(b.context, 3000) || null,
      agentName: dStr(b.agentName, 80) || null,
      // Screen element map (accessibility tree / OCR hook): named elements with
      // 0..1000 coordinates so the model can aim without a vision call per check.
      elements: Array.isArray(b.elements) ? b.elements.slice(0, 60).map((e) => ({
        label: dStr(e && (e.label || e.name || e.text), 120),
        role: dStr(e && e.role, 40),
        x: Math.round(dNum(e && e.x) ?? -1), y: Math.round(dNum(e && e.y) ?? -1),
      })).filter((e) => e.label && e.x >= 0 && e.x <= 1000 && e.y >= 0 && e.y <= 1000) : [],
      // Changed-region crop the frame was taken from (0..1000), when localised.
      crop: b.crop && typeof b.crop === "object"
        ? { x: diveClamp(Math.round(dNum(b.crop.x) || 0), 0, 1000), y: diveClamp(Math.round(dNum(b.crop.y) || 0), 0, 1000),
            w: diveClamp(Math.round(dNum(b.crop.w) || 0), 0, 1000), h: diveClamp(Math.round(dNum(b.crop.h) || 0), 0, 1000) }
        : null,
      platform: ["windows", "mac"].includes(dStr(b.platform, 20).toLowerCase())
        ? dStr(b.platform, 20).toLowerCase()
        : "desktop",
      provisional: Boolean(b.provisional),
    },
  };
}

/** System + user text for the vision model. Strict JSON out, one step only. */
export function buildDivePromptPure({ command, history = [], screen = null, step = 0, redirect = null, platform = "desktop", provisional = false, context = null, agentName = null, elements = [], crop = null }) {
  const system = [
    "You are Venus Dive, an agent that operates the user's own Windows or Mac computer while watching a LIVE stream of their screen; each message carries the newest frame.",
    "Reply with ONLY one JSON object, no markdown, no prose outside it:",
    '{"status":"working|needs_approval|done|stuck|blocked","annotation":"short line shown in the overlay pill","actions":[ ... ]}',
    "Each action is one of:",
    '{"type":"move","x":0,"y":0,"label":"what is there"}',
    '{"type":"click","x":0,"y":0,"label":"the button or item"} (also double_click / right_click)',
    '{"type":"drag","x":0,"y":0,"x2":0,"y2":0,"label":"what you drag"}',
    '{"type":"type","text":"text to type","label":"the field"}',
    '{"type":"key","key":"Enter|Tab|Escape|ctrl+l|cmd+s|...","label":"why"}',
    '{"type":"scroll","x":0,"y":0,"dy":-600,"label":"what you scroll"} (dy negative = up)',
    '{"type":"wait","ms":800,"label":"what you wait for"}',
    '{"type":"open_app","name":"Chrome","label":"why"} (app name or https URL)',
    "Coordinates are integers 0..1000 across the image you are shown (x: 0 left, 1000 right; y: 0 top, 1000 bottom). Always answer in that image's space, even when it is a crop of the screen.",
    "Give at most 4 actions: batch the predictable ones together (click field + type + Enter in ONE reply) instead of one action per screenshot; stop the batch before anything you must verify first.",
    "ACCURACY: aim at the centre of the exact element you can see, not its edge or icon alone; read the label under/inside it before clicking. Never repeat a click that history shows already happened — if the screen did not change after a click, that click missed or did nothing: aim again more precisely or choose a different route, do not click the same point again. Numbers/names in the annotation must match the screenshot text exactly (531M stays 531M).",
    "Before typing, click the exact field first in the same batch. If a menu/list must open before you can see the target, click it and stop the batch there so the next frame shows the opened menu.",
    "The annotation is one short, human sentence for the overlay (what you are doing now), max 90 characters.",
    "SAFETY: never click Send, Delete, Pay, Buy, Checkout, Transfer or Submit, and never type a password, OTP or card number.",
    "FORM FIELDS: read the field label in the screenshot before typing. A field that asks for a USERNAME takes only a username (no @, never an email address); an email field takes only an email; a combined 'phone, email, or username' field accepts any. If the site shows a validation error, read it and change the value or stop as blocked - never submit the same value again, and never loop on a login screen. Never write a password, OTP or key in the annotation, and never repeat one the user said.",
    "When the next step is one of those, use status \"needs_approval\", describe exactly what will happen in the annotation, and put the single proposed action in actions. The user approves it in the overlay first.",
    "Use status \"done\" only when the screenshot proves the whole command is finished. Use \"stuck\" when you cannot proceed and say why in the annotation. Use \"blocked\" for sign-in walls, captchas or anything only the user can do.",
    "Do not claim anything happened that the screenshot does not show.",
  ].join("\n");
  const lines = [];
  if (agentName) lines.push(`You are ${agentName}, diving in from the chat with the same task and memory.`);
  if (context) lines.push(`Chat context:\n${context}`);
  lines.push(`Command: ${command}`);
  const cropped = crop && crop.w > 0 && crop.h > 0 && (crop.w < 1000 || crop.h < 1000);
  if (cropped) {
    lines.push("This frame is a zoomed crop of the part of the screen that changed. Give coordinates in THIS image's 0..1000 space (0,0 = top-left of the image you see); they are mapped back to the full screen for you.");
  }
  if (Array.isArray(elements) && elements.length) {
    const shown = elements
      .map((e) => cropped
        ? { ...e, x: Math.round(((e.x - crop.x) / crop.w) * 1000), y: Math.round(((e.y - crop.y) / crop.h) * 1000) }
        : e)
      .filter((e) => e.x >= 0 && e.x <= 1000 && e.y >= 0 && e.y <= 1000)
      .slice(0, 40);
    if (shown.length) lines.push("Screen elements (accessibility/text map — aim clicks at these coordinates):",
      ...shown.map((e) => `- "${e.label}"${e.role ? ` (${e.role})` : ""} at ${e.x},${e.y}`));
  }
  if (redirect) lines.push(`The user just spoke mid-task and redirected you: "${redirect}". Follow this newest instruction first; abandon the old plan where it conflicts.`);
  if (provisional) lines.push("This command is still being spoken (streaming). Do only safe preparation: open the named app/site or start a search. Never send, delete, pay, submit, or type into an unknown field until the final command arrives.");
  if (screen) lines.push(`Screen: ${screen.width}x${screen.height}. Coordinates stay 0..1000.`);
  if (step) lines.push(`This is step ${step}.`);
  if (history.length) lines.push("Already done (previous steps):", ...history.map((h, i) => `${i + 1}. ${h}`));
  lines.push("Look at the screenshot and give the next step as JSON only.");
  return { system, user: lines.join("\n") };
}

const DIVE_KEY_ALLOWLIST = new Set([
  "enter", "tab", "escape", "backspace", "delete", "space",
  "up", "down", "left", "right", "home", "end", "pageup", "pagedown",
  "ctrl+a", "ctrl+c", "ctrl+v", "ctrl+x", "ctrl+z", "ctrl+s", "ctrl+f", "ctrl+l", "ctrl+t", "ctrl+w",
  "cmd+a", "cmd+c", "cmd+v", "cmd+x", "cmd+z", "cmd+s", "cmd+f", "cmd+l", "cmd+t", "cmd+w",
  "alt+tab", "shift+tab",
]);
const diveNormaliseKey = (k) => String(k || "").trim().toLowerCase().replace(/\s+/g, "").replace("return", "enter").replace("esc", "escape").replace("command+", "cmd+").replace("control+", "ctrl+");

function diveNormaliseAction(a) {
  if (!a || typeof a !== "object") return null;
  const type = dStr(a.type, 24).toLowerCase();
  if (!DIVE_ACTION_TYPES.includes(type)) return null;
  const label = dStr(a.label || a.reason || a.target, 160);
  // Out-of-range coordinates are invalid, not clamped: clamping (1400,-5) to (1000,0)
  // would click the window's close corner.
  const coord = (v) => { const n = dNum(v); return n === null || n < 0 || n > 1000 ? null : Math.round(n); };
  if (type === "type") {
    const text = typeof a.text === "string" ? a.text.slice(0, 2000) : "";
    if (!text) return null;
    return { type, text, ...(label ? { label } : {}) };
  }
  if (type === "key") {
    const key = diveNormaliseKey(a.key);
    if (!DIVE_KEY_ALLOWLIST.has(key)) return null;
    return { type, key, ...(label ? { label } : {}) };
  }
  if (type === "wait") {
    return { type, ms: Math.round(diveClamp(dNum(a.ms) ?? 800, 0, 5000)), ...(label ? { label } : {}) };
  }
  if (type === "open_app") {
    const name = dStr(a.name || a.app || a.url, 200);
    if (!name || /[;|&$`\\]/.test(name)) return null;
    return { type, name, ...(label ? { label } : {}) };
  }
  const x = coord(a.x); const y = coord(a.y);
  if (x === null || y === null) return null;
  if (type === "scroll") {
    return { type, x, y, dy: Math.round(diveClamp(dNum(a.dy) ?? 600, -2000, 2000)), ...(label ? { label } : {}) };
  }
  if (type === "drag") {
    const x2 = coord(a.x2); const y2 = coord(a.y2);
    if (x2 === null || y2 === null) return null;
    return { type, x, y, x2, y2, ...(label ? { label } : {}) };
  }
  return { type, x, y, ...(label ? { label } : {}) };
}

/** Parse the model's reply (raw or fenced JSON) into a clamped step result. */
export function parseDiveModelReply(text) {
  const raw = typeof text === "string" ? text : "";
  let json = null;
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidates = [fenced?.[1], raw, raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)].filter(Boolean);
  for (const c of candidates) {
    try { const v = JSON.parse(c); if (v && typeof v === "object") { json = v; break; } } catch { /* try next */ }
  }
  if (!json) {
    return { status: "stuck", annotation: "The model did not answer in a usable way. Try the other model.", actions: [], parseError: true };
  }
  const rawStatus = dStr(json.status, 24).toLowerCase();
  if (!DIVE_STATUSES.includes(rawStatus)) {
    return { status: "stuck", annotation: "The model did not answer in a usable way. Try the other model.", actions: [], parseError: true };
  }
  const status = rawStatus;
  let annotation = dStr(json.annotation || json.message || json.note, 240) || (status === "done" ? "Done." : "Working on it…");
  const rawActions = Array.isArray(json.actions) ? json.actions : [];
  const actions = rawActions.map(diveNormaliseAction);
  // Never execute a partial batch: dropping one invalid action (e.g. the type step)
  // and running the rest (e.g. Enter) can submit the wrong thing.
  if (rawActions.length > DIVE_MAX_ACTIONS || actions.some((a) => !a)) {
    return { status: "stuck", annotation: "The model sent a step Venus Dive could not use safely. Try the other model.", actions: [], parseError: true };
  }
  // The annotation is shown in the overlay: never echo typed text (it may be a secret) there.
  for (const a of actions) if (a.type === "type" && a.text.length >= 4 && annotation.includes(a.text)) annotation = annotation.split(a.text).join("•••");
  if (status === "working" && actions.length === 0) {
    return { status: "stuck", annotation: annotation || "No next action came back. Try the other model.", actions: [], parseError: true };
  }
  return { status, annotation, actions };
}

// --- server-side safety gate -------------------------------------------------
// Even if the model ignores the prompt, a step that would send, delete, pay
// or enter credentials never leaves the server as an executable action.
const DIVE_RISKY = /\b(send|delete|remove|pay|payment|buy|purchase|checkout|transfer|wire|submit|confirm|approve|unsubscribe|deactivate|close account|discard|erase|destroy|publish|post)\b/i;
const DIVE_CREDENTIAL = /\b(password|passcode|otp|one[- ]time code|2fa|verification code|card number|cvv|pin)\b/i;

export function applyDiveSafetyGatePure(result, { provisional = false } = {}) {
  const actions = Array.isArray(result?.actions) ? result.actions : [];
  const describe = (a) => [a.label, a.type === "type" ? a.text : "", a.key, a.type === "open_app" ? a.name : ""].filter(Boolean).join(" ");

  // field mismatch gate: an email address typed into a field labelled username is refused
  // here in code (the X "Confirm your account" loop), whatever the model decided
  const mismatch = actions.find((a) => a.type === "type" && /\buser ?name\b/i.test(a.label || "") && !/or\b.*\b(email|phone)/i.test(a.label || "") && String(a.text || "").includes("@"));
  if (mismatch) {
    return {
      status: "blocked",
      annotation: "That field asks for a username, not an email. Please give the username (without @) and I will continue.",
      actions: [],
      requiresApproval: false,
      blockedReason: "field_mismatch_username_email",
    };
  }

  const credential = actions.find((a) => DIVE_CREDENTIAL.test([a.label, a.key, a.type === "open_app" ? a.name : ""].filter(Boolean).join(" ")));
  if (credential) {
    return {
      status: "blocked",
      annotation: "This step needs a password or code — only you can enter that. Venus Dive is paused here.",
      actions: [],
      requiresApproval: false,
      blockedReason: "credential_entry",
    };
  }

  // Typing a newline presses Enter in chat/message boxes: that is a send, whatever the label says.
  const risky = actions.filter((a) => (a.type === "type" ? DIVE_RISKY.test(a.label || "") || /[\r\n]/.test(a.text || "") : DIVE_RISKY.test(describe(a))));

  if (provisional) {
    // Still being spoken: no approval card and no terminal claim may surface yet, and only
    // reversible preparation may run. A needs_approval / done reply is held, not acted on.
    const safe = result.status === "working"
      ? actions.filter((a) => ["open_app", "scroll", "wait", "move"].includes(a.type) && !risky.includes(a))
      : [];
    return { status: "working", annotation: "Listening — preparing…", actions: safe, requiresApproval: false, provisional: true };
  }

  // Terminal replies execute nothing: actions riding along with done/stuck/blocked are dropped.
  if (result.status === "done" || result.status === "stuck" || result.status === "blocked") {
    return { status: result.status, annotation: result.annotation, actions: [], requiresApproval: false, ...(result.parseError ? { parseError: true } : {}) };
  }

  if (risky.length && result.status === "working") {
    return {
      status: "needs_approval",
      annotation: result.annotation || "This step needs your approval before it happens.",
      // nothing executable: the overlay shows the approval card, and only after the user
      // approves may it run `approval.proposed` locally. The whole batch is proposed, in
      // order: approving only the Send click would send whatever draft was already there.
      actions: [],
      requiresApproval: true,
      approval: { reason: "send_delete_or_pay", proposed: actions },
    };
  }

  if (result.status === "needs_approval") {
    return {
      status: "needs_approval",
      annotation: result.annotation,
      actions: [],
      requiresApproval: true,
      approval: { reason: "model_requested", proposed: actions },
    };
  }

  return { status: result.status, annotation: result.annotation, actions, requiresApproval: false };
}


// ---- Venus Dive minutes (mirrors lib/plan-limits.ts diveState +
// lib/billing-server.ts meterDiveStep/endDiveSession; Prince's numbers) ----
export const DIVE_PLAN_MINUTES = {
  free: { inChat: 5, standalone: 10, combined: false, sessionCapMinutes: 5 },
  pro: { inChat: 200, standalone: 200, combined: true, sessionCapMinutes: 15 },
  plus: { inChat: 600, standalone: 600, combined: true, sessionCapMinutes: 30 },
  max: { inChat: 1800, standalone: 1800, combined: true, sessionCapMinutes: 60 },
};
export const DIVE_TRIAL_MINUTES_CAP = { pro: 10, plus: 10, max: 20 };
const diveMonthStartMs = (now) => { const d = new Date(now); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1); };
const diveMonthEndMs = (now) => { const d = new Date(now); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1); };
export function diveMinutesState(o) {
  const now = o.now ?? Date.now();
  const lim = DIVE_PLAN_MINUTES[o.plan] || DIVE_PLAN_MINUTES.free;
  let limit, used;
  if (o.trialing && o.plan in DIVE_TRIAL_MINUTES_CAP) {
    limit = DIVE_TRIAL_MINUTES_CAP[o.plan];
    used = Math.max(0, o.trialUsedMinutes ?? (o.usedInChatMinutes + o.usedStandaloneMinutes));
  } else if (lim.combined) {
    limit = lim.inChat;
    used = Math.max(0, o.usedInChatMinutes + o.usedStandaloneMinutes);
  } else {
    limit = o.bucket === "in-chat" ? lim.inChat : lim.standalone;
    used = Math.max(0, o.bucket === "in-chat" ? o.usedInChatMinutes : o.usedStandaloneMinutes);
  }
  const minutesLeft = Math.max(0, Math.round((limit - used) * 10) / 10);
  const sessionLeft = o.sessionElapsedMinutes === undefined
    ? null
    : Math.max(0, Math.round((lim.sessionCapMinutes - o.sessionElapsedMinutes) * 10) / 10);
  return {
    bucket: o.bucket,
    usedMinutes: Math.round(used * 10) / 10,
    limitMinutes: limit,
    minutesLeft,
    pctLeft: limit > 0 ? Math.max(0, Math.round((minutesLeft / limit) * 1000) / 10) : 0,
    warn1Min: minutesLeft <= 1 || (sessionLeft !== null && sessionLeft <= 1),
    exhausted: minutesLeft <= 0 || (sessionLeft !== null && sessionLeft <= 0),
    sessionCapMinutes: lim.sessionCapMinutes,
    sessionMinutesLeft: sessionLeft,
    resetsAt: diveMonthEndMs(now),
  };
}
export function diveExhaustedMessagePure(plan, bucket, trialing = false) {
  if (trialing) return "Your trial Venus Dive minutes are used up. Your full minutes start when the trial converts, or upgrade in Settings → Plans.";
  if (plan === "free") {
    return bucket === "in-chat"
      ? "Your free in-chat Venus Dive minutes for this month are used up. Start Pro for $1 for 3 days to keep diving, or wait for next month."
      : "Your free Venus Dive minutes for this month are used up. Start Pro for $1 for 3 days to keep diving, or wait for next month.";
  }
  return "Your Venus Dive minutes for this month are used up. They reset next month, or upgrade in Settings → Plans.";
}
function diveNormUsage(u, now) {
  const month = diveMonthStartMs(now);
  const sameMonth = Number(u?.diveMonthStart) === month;
  const sessions = {};
  for (const [id, sess] of Object.entries(obj(u?.diveSessions))) {
    // Sessions older than 2h are dead (overlay closed without a goodbye).
    if (sess && now - Number(sess.lastSeen || 0) < 2 * 3600_000) sessions[id] = sess;
  }
  return {
    diveMonthStart: month,
    diveInChatSec: sameMonth ? Number(u?.diveInChatSec) || 0 : 0,
    diveStandaloneSec: sameMonth ? Number(u?.diveStandaloneSec) || 0 : 0,
    trialDiveSec: Number(u?.trialDiveSec) || 0,
    diveSessions: sessions,
  };
}
const diveStateOf = (planInfo, n, bucket, now, sessionElapsedMinutes) => diveMinutesState({
  plan: planInfo.plan, bucket,
  usedInChatMinutes: n.diveInChatSec / 60,
  usedStandaloneMinutes: n.diveStandaloneSec / 60,
  now, trialing: planInfo.trialing, trialUsedMinutes: n.trialDiveSec / 60,
  sessionElapsedMinutes,
});
const diveOwnerState = (bucket) => {
  const st = diveMinutesState({ plan: "max", bucket, usedInChatMinutes: 0, usedStandaloneMinutes: 0 });
  return { ...st, limitMinutes: 0, minutesLeft: 9999, pctLeft: 100, warn1Min: false, exhausted: false, isNewSession: false, sessionCapMinutes: 0, sessionMinutesLeft: null, unlimited: true };
};
/** Gate only — charges nothing. A new session with an empty bucket is
 *  refused; the session row remembers chargedUntil/worked so a failed step
 *  can be forgiven instead of billed. */
async function diveCheckStep(env, uid, planInfo, bucket, sessionId) {
  if (planInfo.owner) return diveOwnerState(bucket);
  const id = str(sessionId || "default").slice(0, 80);
  const now = Date.now();
  const usage = (await getDoc(env, `users/${uid}/billing/usage`).catch(() => null)) || {};
  const n = diveNormUsage(usage, now);
  const existing = n.diveSessions[id];
  if (!existing) {
    const before = diveStateOf(planInfo, n, bucket, now, 0);
    if (before.minutesLeft <= 0)
      throw Object.assign(new Error(diveExhaustedMessagePure(planInfo.plan, bucket, planInfo.trialing)), { status: 402, code: "DIVE_MINUTES" });
    n.diveSessions = { ...n.diveSessions, [id]: { bucket, startedAt: now, lastSeen: now, chargedUntil: now, worked: false } };
    await patchDoc(env, `users/${uid}/billing/usage`, { ...n });
    return { ...before, isNewSession: true };
  }
  const sessionMin = (now - Number(existing.startedAt || now)) / 60000;
  return { ...diveStateOf(planInfo, n, existing.bucket, now, sessionMin), isNewSession: false };
}
/** Settle one step AFTER the model answered. worked=true charges the time
 *  since chargedUntil; worked=false (busy/stuck/blocked/unusable) forgives
 *  that interval — a failed step never eats a dive minute. */
async function diveChargeStep(env, uid, planInfo, sessionId, worked) {
  if (planInfo.owner) return diveOwnerState("in-chat");
  const id = str(sessionId || "default").slice(0, 80);
  const now = Date.now();
  const usage = (await getDoc(env, `users/${uid}/billing/usage`).catch(() => null)) || {};
  const n = diveNormUsage(usage, now);
  const existing = n.diveSessions[id];
  if (!existing) return diveStateOf(planInfo, n, "standalone", now, 0);
  if (worked) {
    const elapsedSec = Math.max(0, Math.min(600, (now - Number(existing.chargedUntil || existing.lastSeen || now)) / 1000));
    if (existing.bucket === "in-chat") n.diveInChatSec += elapsedSec; else n.diveStandaloneSec += elapsedSec;
    if (planInfo.trialing) n.trialDiveSec += elapsedSec;
  }
  n.diveSessions = { ...n.diveSessions, [id]: { ...existing, lastSeen: now, chargedUntil: now, worked: Boolean(existing.worked || worked) } };
  await patchDoc(env, `users/${uid}/billing/usage`, { ...n });
  const sessionMin = (now - Number(existing.startedAt || now)) / 60000;
  return diveStateOf(planInfo, n, existing.bucket, now, sessionMin);
}
async function diveEndSession(env, uid, planInfo, sessionId) {
  if (planInfo.owner) return;
  const id = str(sessionId || "default").slice(0, 80);
  const now = Date.now();
  const usage = (await getDoc(env, `users/${uid}/billing/usage`).catch(() => null)) || {};
  const n = diveNormUsage(usage, now);
  const existing = n.diveSessions[id];
  if (!existing) return;
  // Final seconds only when real work happened in this session, and only a
  // short tail since the last settled step — idle pill time is not work.
  if (existing.worked) {
    const elapsedSec = Math.max(0, Math.min(120, (now - Number(existing.chargedUntil || existing.lastSeen || now)) / 1000));
    if (existing.bucket === "in-chat") n.diveInChatSec += elapsedSec; else n.diveStandaloneSec += elapsedSec;
    if (planInfo.trialing) n.trialDiveSec += elapsedSec;
  }
  const sessions = { ...n.diveSessions };
  delete sessions[id];
  n.diveSessions = sessions;
  await patchDoc(env, `users/${uid}/billing/usage`, { ...n });
}
// ---- Venus Dive agent/provider resolution (mirrors lib/voice-calls.ts
// loadAgent: chat's provider/model + the user's saved key, vault refs
// opened here; the key itself never leaves this function) ----
const DIVE_DEFAULT_MODELS = {
  anthropic: "claude-sonnet-5", openai: "gpt-4o", gemini: "gemini-2.5-flash",
  grok: "grok-4", openrouter: "openai/gpt-4o", mistral: "mistral-large-latest",
  cohere: "command-r-plus", perplexity: "sonar-pro", groq: "llama-3.3-70b-versatile",
  deepseek: "deepseek-chat", apinex: "gpt-4o", opencode: "deepseek-v4-flash",
};
const DIVE_PROVIDER_ORDER = Object.keys(DIVE_DEFAULT_MODELS);
// Desktop overlay model ids are preference labels, not provider model
// names: resolve them to the connected agent's real model.
const DIVE_DESKTOP_MODEL_IDS = new Set(["gpt-6.3-astra", "fable-5.2", "gpt-5.2", "claude-sonnet-4.5", "gemini-3-pro"]);
async function diveLoadAgent(env, uid, chatId, wantProvider = "") {
  const user = (await getDoc(env, `users/${uid}`).catch(() => null)) || {};
  const apiKeys = obj(user.apiKeys);
  let chat = null;
  const wanted = chatIdOk(str(chatId));
  if (wanted) chat = await getDoc(env, `users/${uid}/chats/${wanted}`).catch(() => null);
  if (!chat && !wantProvider) {
    const chats = await listDocs(env, `users/${uid}/chats`, 60).catch(() => []);
    chats.sort((a, b) => Number(b.data.createdAt || 0) - Number(a.data.createdAt || 0));
    chat = chats[0]?.data || null;
  }
  // Explicit chat model (30 Dec jad): the caller named the model, so only
  // that provider's key is needed — never borrow the newest chat's model
  // (that is how a dive on gemini-3.5-flash errored as gemini-3.6-flash).
  if (wantProvider) {
    if (!str(apiKeys[wantProvider]))
      throw Object.assign(new Error(`No ${wantProvider} key is connected for Venus Dive yet. Connect ${wantProvider} in Settings (API key), then dive again.`), { status: 400, code: "NO_PROVIDER_KEY" });
    let apiKey;
    try { apiKey = await resolveStored(env, uid, str(apiKeys[wantProvider])); }
    catch { throw Object.assign(new Error("Your saved AI key could not be opened. Reconnect it in Settings, then dive again."), { status: 400, code: "NO_PROVIDER_KEY" }); }
    if (!apiKey) throw Object.assign(new Error(`No ${wantProvider} key is connected for Venus Dive yet. Connect ${wantProvider} in Settings (API key), then dive again.`), { status: 400, code: "NO_PROVIDER_KEY" });
    return { provider: wantProvider, model: str(chat?.model), apiKey };
  }
  if (!chat) throw Object.assign(new Error("No AI provider is connected for Venus Dive yet. Connect one in Settings (API key), choose the best model, then try again."), { status: 400, code: "NO_PROVIDER_KEY" });
  let provider = str(chat.provider).toLowerCase();
  let model = str(chat.model);
  if (!str(apiKeys[provider])) {
    const alt = DIVE_PROVIDER_ORDER.find((p) => str(apiKeys[p]));
    if (!alt) throw Object.assign(new Error("No AI provider is connected for Venus Dive yet. Connect one in Settings (API key), choose the best model, then try again."), { status: 400, code: "NO_PROVIDER_KEY" });
    provider = alt;
    model = DIVE_DEFAULT_MODELS[alt];
  }
  let apiKey;
  try { apiKey = await resolveStored(env, uid, str(apiKeys[provider])); }
  catch { throw Object.assign(new Error("Your saved AI key could not be opened. Reconnect it in Settings, then dive again."), { status: 400, code: "NO_PROVIDER_KEY" }); }
  if (!apiKey) throw Object.assign(new Error("No AI provider is connected for Venus Dive yet. Connect one in Settings (API key), choose the best model, then try again."), { status: 400, code: "NO_PROVIDER_KEY" });
  return { provider, model: model || DIVE_DEFAULT_MODELS[provider] || "", apiKey };
}
async function handleDiveStep(env, req) {
  const { uid, email, emailAny } = await authUid(env, req);
  const body = await readJson(req);
  const checked = validateDiveStepBody(body);
  if (!checked.ok) return json({ error: checked.error, code: checked.code }, checked.status);
  const v = checked.value;
  const explicitProvider = str(body.provider).trim().toLowerCase();
  let model = v.model, provider = v.provider, apiKey = v.apiKey;
  // A real chat model was named (not a desktop/recommended placeholder):
  // it is NEVER swapped for another chat's model, provider or no provider
  // (30 Dec: chat gemini-3.5-flash, error named gemini-3.6-flash because
  // the overlay voice path dropped `provider` and this handler borrowed
  // the newest chat's model).
  const placeholderModel = !v.modelProvided || DIVE_DESKTOP_MODEL_IDS.has(model) || DIVE_RECOMMENDED_MODELS.includes(model);
  // Custom chat provider: endpoint + key must ride with the step. Never fall
  // back to a different connected provider behind the person's back.
  const customProvider = isCustomProviderPure(explicitProvider || provider);
  let customUrl = "";
  if (customProvider) {
    const label = v.customName || "Your custom provider";
    if (!apiKey || !v.customBaseUrl)
      return json({ error: `This chat runs on ${label}, but Venus Dive could not get its saved key. Reopen AgenticVenus and dive again, or check it in Settings \u2192 API providers.`, code: "NO_PROVIDER_KEY" }, 400);
    customUrl = customChatUrlPure(v.customBaseUrl) || "";
    if (!customUrl)
      return json({ error: `The provider URL saved for ${label} cannot be used by Venus Dive. Check it in Settings \u2192 API providers \u2192 ${label} (it should be an https address like https://api.example.com/v1), then dive again.`, code: "BAD_CUSTOM_URL" }, 400);
    provider = explicitProvider || provider;
  }
  try {
    if (apiKey && apiKey.startsWith("vault:")) apiKey = await resolveStored(env, uid, apiKey);
    if (!apiKey) {
      if (!placeholderModel && provider) {
        const agent = await diveLoadAgent(env, uid, v.chatId, provider);
        apiKey = agent.apiKey; // model stays exactly the chat's model
      } else {
        const agent = await diveLoadAgent(env, uid, v.chatId);
        if (explicitProvider && agent.provider !== explicitProvider)
          return json({ error: `“${model}” needs a ${explicitProvider} key, but your connected provider is ${agent.provider}. Connect ${explicitProvider} in Settings or pick a ${agent.provider} model in Venus Dive.`, code: "NO_PROVIDER_KEY" }, 400);
        provider = agent.provider;
        apiKey = agent.apiKey;
        model = agent.model;
      }
    }
  } catch (e) {
    return json({ error: str(e?.message || "No AI provider is connected for Venus Dive yet."), code: e?.code || "NO_PROVIDER_KEY" }, e?.status || 400);
  }
  if (provider === "claudeplan" || provider === "chatgptplan")
    return json({ error: "Venus Dive needs a vision model it can call directly. Pick your API-key provider for Venus Dive in Settings — plan coworkers cannot drive the overlay.", code: "PLAN_PROVIDER" }, 400);
  if (provider === "chatgpt")
    return json({ error: "Venus Dive in the app needs an API-key provider. Connect one in Settings (for example OpenAI, Anthropic or Gemini), then dive again.", code: "PLAN_PROVIDER" }, 400);
  if (provider === "cohere")
    return json({ error: `Your chat model \u201c${model}\u201d cannot see the screen \u2014 Venus Dive needs a vision model. Pick a vision model in the chat to dive (GPT-6.3 Astra / Fable 5.2 are recommended, not required).`, code: "NO_VISION_MODEL" }, 400);
  if (!customProvider && (!provider || !JOB_PROVIDERS.includes(provider)))
    return json({ error: `Venus Dive could not tell which AI provider runs “${model}”. Send \`provider\` with the model, or pick a connected model in Settings.`, code: "NO_PROVIDER" }, 400);

  const planInfo = await planOf(env, uid, email, emailAny);
  // Trial-only (mirror assertTokens -> assertPaidAccess): no plan/trial,
  // no agent work — dive included. Owner is never limited (isOwnerAccess:
  // built-in owner address counts even unverified, 30 Dec).
  if (!planInfo.owner && planInfo.plan === "free")
    return json({ error: "Start your trial to run your agent: $1 for 3 days, then $29/mo. Your chats, files and settings stay safe — you can view and export them anytime.", code: "TRIAL_ONLY" }, 402);
  if (!planInfo.owner) {
    const usage = (await getDoc(env, `users/${uid}/billing/usage`).catch(() => null)) || {};
    if (jobTokenStatePure(planInfo.plan, planInfo.trialing, usage).exhausted)
      return json({ error: jobLimitMessage(planInfo.plan, planInfo.trialing), code: "TOKENS" }, 402);
  }
  let dive;
  try { dive = await diveCheckStep(env, uid, planInfo, v.bucket, v.sessionId); }
  catch (e) { return json({ error: str(e?.message || "Venus Dive minutes could not be checked. Try again in a moment."), code: e?.code || "DIVE_MINUTES" }, e?.status || 503); }
  if (dive.exhausted && !dive.isNewSession) {
    return json({
      status: "done",
      annotation: dive.sessionMinutesLeft !== null && dive.sessionMinutesLeft <= 0
        ? "This dive session reached its time limit. Start a new dive to continue."
        : "Your Venus Dive minutes are used up, so I finished here. Upgrade in Settings → Plans for more.",
      actions: [], requiresApproval: false, model, provider, platform: v.platform, provisional: v.provisional, dive,
    });
  }
  const { system, user } = buildDivePromptPure({
    command: v.command, history: v.history, screen: v.screen, step: v.step,
    redirect: v.redirect, platform: v.platform, provisional: v.provisional,
    context: v.context, agentName: v.agentName, elements: v.elements, crop: v.crop,
  });
  // Chat model first, backup models on the same key when it is busy /
  // rate-limited / high demand — the user sees a working step, not a fail
  // (30 Dec). Per-attempt deadline + total budget keep one step inside the
  // desktop timeout; short JSON output keeps each attempt fast.
  const models = diveFallbackModels(provider, model);
  const deadline = Date.now() + 70_000;
  let out = null, usedModel = model, lastErr = null;
  for (let i = 0; i < models.length && !out; i++) {
    const attemptModel = models[i];
    for (let attempt = 0; attempt < 2 && !out; attempt++) {
      const leftMs = deadline - Date.now();
      if (leftMs < 3000) break;
      try {
        out = await jobModelCall(provider, apiKey, attemptModel, system,
          [{ role: "user", content: user }], v.frame, v.mediaType,
          { surfaceError: true, timeoutMs: Math.min(25_000, leftMs), maxTokens: 700, temperature: 0.2,
            ...(customProvider ? { customUrl, customName: v.customName || "Your custom provider" } : {}) });
        usedModel = attemptModel;
      } catch (err) {
        lastErr = err;
        if (!diveRetryableModelError(err)) { i = models.length; break; }
        // One quick retry of the SAME model only for a fast busy answer;
        // a slow timeout goes straight to the backup model.
        const fastBusy = [429, 502, 503].includes(Number(err?.status))
          || /high demand|overloaded|rate.?limit/i.test(str(err?.message));
        if (attempt === 0 && fastBusy && Date.now() + 4000 < deadline) {
          await new Promise((r) => setTimeout(r, 900));
          continue;
        }
        break; // next backup model
      }
    }
    if (!out && i + 1 < models.length && diveRetryableModelError(lastErr) && Date.now() + 4000 < deadline)
      await new Promise((r) => setTimeout(r, 700 * (i + 1)));
  }
  if (!out) {
    // Failed step: forgive the interval, one clean message, no minute cut.
    await diveChargeStep(env, uid, planInfo, v.sessionId, false).catch(() => {});
    const visionMsg = diveVisionErrorMessagePure(model, lastErr?.message);
    if (visionMsg) return json({ error: visionMsg, code: "NO_VISION_MODEL" }, 502);
    if (diveRetryableModelError(lastErr))
      return json({ error: diveBusyMessage(model), code: "MODEL_BUSY" }, 503);
    return json({ error: `Venus Dive could not get an answer from your chat model ${model}: ${str(lastErr?.message || "The model request failed.")}`, code: "MODEL_ERROR" }, 502);
  }
  // Actual provider usage when reported; otherwise estimate + image
  // allowance. The frame itself is never kept.
  await meterJobTokens(env, uid, out.tokens + (out.estimated ? 1500 : 0), out.estimated).catch(() => {});
  const gated = mapDiveCropCoords(
    applyDiveSafetyGatePure(parseDiveModelReply(out.text), { provisional: v.provisional }), v.crop);
  dive = await diveChargeStep(env, uid, planInfo, v.sessionId, diveWorkedReply(gated)).catch(() => dive);
  return json({ ...gated, model: usedModel, requestedModel: model, provider, platform: v.platform, provisional: v.provisional, dive });
}
async function handleDiveEnd(env, req) {
  const { uid, email, emailAny } = await authUid(env, req);
  const body = await readJson(req);
  const planInfo = await planOf(env, uid, email, emailAny);
  await diveEndSession(env, uid, planInfo, str(body.sessionId || "default"));
  return json({ ok: true });
}

const SECRET_NAMES = ["WHOP_API_KEY", "WHOP_WEBHOOK_SECRET", "WHOP_PLAN_PRO", "WHOP_PLAN_PLUS",
  "WHOP_PLAN_MAX", "WHOP_COMPANY_ID", "WHOP_PLAN_PRO_TRIAL", "WHOP_PLAN_PLUS_TRIAL", "WHOP_PLAN_MAX_TRIAL",
  "ROUTINE_RUNNER_SECRET", "FIREBASE_PROJECT_ID", "FIREBASE_CLIENT_EMAIL", "FIREBASE_PRIVATE_KEY",
  "OWNER_EMAILS", "RESEND_WEBHOOK_SECRET", "COMPOSIO_API_KEY", "COMPOSIO_BASE_URL",
  "COMPOSIO_TOOL_VERSION", "APP_PUBLIC_URL", "E2B_API_KEY", "E2B_TEMPLATE", "MEETINGBAAS_API_KEY", "MEETINGBAAS_API_URL", "MEETINGBAAS_STT_PROVIDER", "RESEND_API_KEY", "RESEND_DOMAIN", "VAULT_KEY", "VAULT_KEY_OLD", "SITES_DOMAIN", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SECRET_KEY",
  "CHATGPT_SIGNIN_ENABLED", "FOUNT_ENABLED", "LINK_CLIENT_ID", "LINK_CLIENT_SECRET", "STRIPE_PUBLISHABLE_KEY", "LINK_REDIRECT_URI", "LINK_COUNTRIES", "CHANNEL_PAY_PEPPER", "VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT", "ARTIFACT_SALT",
  "BLOOD_BROWSER_URL", "BLOOD_BROWSER_TOKEN", "BLOOD_BROWSER_ENABLED"];
export function envFromRuntime() {
  const get = (k) => {
    try { return globalThis.Deno?.env?.get(k) ?? ""; } catch { return ""; }
  };
  return Object.fromEntries(SECRET_NAMES.map((k) => [k, get(k) || (typeof process !== "undefined" ? process.env?.[k] ?? "" : "")]));
}
/** Supabase routes /functions/v1/postman/<route> to this function; strip the
 *  prefix so the same route names work as the old worker. */
export function routePath(pathname) {
  const p = str(pathname).replace(/^.*\/functions\/v1\/postman(?=\/|$)/, "").replace(/^\/postman(?=\/|$)/, "");
  return p === "" ? "/" : p;
}
let cxKeyCheckCache = { at: 0, v: null };
/** Live key probe for /health?check=composio (cached 60s): presence in
 * `configured` only proves a value exists, not that Composio accepts it.
 * Read-only probe; reports accepted / refused_401 / refused_403 so a replaced
 * key can be verified without the owner's login. Never returns the key. */
export async function composioKeyCheck(env, now = Date.now()) {
  if (!str(env.COMPOSIO_API_KEY).trim()) return { composioKey: "not_configured" };
  if (!composioKeyLooksReal(env.COMPOSIO_API_KEY)) {
    return { composioKey: "wrong_format", detail: "The saved value is not a Composio project key: a real one starts with ak_. It looks like the secret name or a placeholder was pasted as the value. Owner: in Supabase Edge Functions secrets, set the VALUE to the ak_... project key copied from Composio Settings > Project Settings > API Keys (same project as the connected accounts), not the name." };
  }
  if (cxKeyCheckCache.v && now - cxKeyCheckCache.at < 60_000) return cxKeyCheckCache.v;
  let v;
  try {
    await cxApi(env, "/toolkits", { query: { limit: 1 }, timeout: 10_000 });
    v = { composioKey: "accepted" };
  } catch (e) {
    v = e?.code === "composio_key_refused"
      ? { composioKey: `refused_${e.upstreamStatus}`, detail: str(e.message).slice(0, 240) }
      : { composioKey: "unreachable", detail: str(e?.message || "").slice(0, 160) };
  }
  cxKeyCheckCache = { at: now, v };
  return v;
}
export async function handleRequest(req, env) {
  const path = routePath(new URL(req.url).pathname);
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  // Heartbeat for the free-plan pause rule; never blocks the real answer.
  touchActivity(env).catch(() => {});
  try {
    if (path === "/health") {
      const check = new URL(req.url).searchParams.get("check");
      const checks = check === "composio" ? await composioKeyCheck(env) : undefined;
      const blood = bloodConfigPure(env);
      return json({ ok: true, role: "postman", host: "supabase", configured: configured(env),
        bloodBrowser: { configured: blood.enabled, hasToken: blood.hasToken, reason: blood.reason },
        ...(checks ? { checks } : {}) });
    }
    if (path === "/checkout" && req.method === "POST") return await handleCheckout(env, req);
    if (path === "/billing/state" && req.method === "POST") return await handleState(env, req);
    if (path === "/billing/portal" && req.method === "POST") {
      const { uid } = await verifyFirebaseToken(env, str(req.headers.get("authorization")).replace(/^Bearer\s+/i, ""));
      const cur = await getDoc(env, `users/${uid}/billing/plan`);
      const u = str(cur?.manageUrl);
      return json({ url: /^https:\/\/(www\.)?whop\.com\//.test(u) ? u : "https://whop.com/@me/settings/orders", provider: "whop" });
    }
    if (path === "/whop/webhook" && req.method === "POST") return await handleWhopWebhook(env, req);
    if (path === "/resend/webhook" && req.method === "POST") return await handleResend(env, req);
    if (path === "/composio" && req.method === "POST") return await handleComposio(env, req);
    if (path === "/cloud" && req.method === "POST") return await handleCloud(env, req);
    if (path === "/tools" && req.method === "POST") return await handleTools(env, req);
    if (path === "/meetings" && req.method === "POST") return await handleMeetings(env, req);
    if (path === "/channels" && req.method === "POST") return await handleChannels(env, req);
    if (path === "/mcp" && req.method === "POST") return await handleMcp(env, req);
    if (path === "/sites" && req.method === "POST") return await handleSites(env, req);
    if (path === "/coworker-email" && req.method === "POST") return await handleCoworkerEmail(env, req);
    if (path === "/account" && req.method === "POST") return await handleAccount(env, req);
    if (path === "/marketplace" && req.method === "POST") return await handleMarketplace(env, req);
    if (path === "/media" && req.method === "POST") return await handleMedia(env, req);
    // Part 3: voice/proactive/brief/routines/memory/files/plan-engine + rest
    if ((path === "/voice" || path === "/voice/web") && req.method === "POST") return await handleVoice(env, req);
    if ((path === "/proactive" || path === "/watchers") && req.method === "POST") return await handleProactive(env, req);
    if (path === "/brief" && req.method === "POST") return await handleBrief(env, req);
    if (path === "/routines" && req.method === "POST") return await handleRoutines(env, req);
    if (path === "/routines/hook") return await handleRoutineHook(env, req);
    if (path === "/api/device/plan" && req.method === "GET") return await handleDevicePlan(env, req);
    if (path === "/api/device/run") return await handleDeviceRun(env, req);
    if (path === "/attachments" && req.method === "POST") return await handleAttachments(env, req);
    if (path === "/artifacts" && req.method === "POST") return await handleArtifacts(env, req);
    if (path === "/artifacts-public" && req.method === "GET") return await handleArtifactsPublic(env, req);
    if (path === "/skills" && req.method === "POST") return await handleSkills(env, req);
    if (path === "/onboarding") return await handleOnboarding(env, req);
    if (path === "/missions" && req.method === "POST") return await handleMissions(env, req);
    if (path === "/coworker" && req.method === "POST") return await handleCoworker(env, req);
    if (path === "/devices") return await handleDevices(env, req);
    if (path === "/device-status") return await handleDeviceStatus(env, req);
    if (path === "/status" && req.method === "GET") return handleStatus(env);
    if ((path === "/vault" || path === "/vault/health") && req.method === "POST") return await handleVault(env, req);
    if (path === "/profile") return await handleProfile(env, req);
    if (path === "/memory" && req.method === "POST") return await handleMemory(env, req);
    if (path === "/identity" && req.method === "POST") return await handleIdentity(env, req);
    if (path === "/orgs" && req.method === "POST") return await handleOrgs(env, req);
    if (path === "/plan-engine" && req.method === "POST") return await handlePlanEngine(env, req);
    if (path === "/chatgpt" && req.method === "POST") return await handleChatgpt(env, req);
    if (path === "/link-wallet" && req.method === "POST") return await handleLinkWallet(env, req);
    if (path === "/api/link-wallet/callback" && req.method === "GET") return await handleLinkCallback(env, req);
    if (path === "/channel-pay" && req.method === "POST") return await handleChannelPay(env, req);
    if (path === "/vpassword" && req.method === "POST") return await handleVpassword(env, req);
    if (path === "/mcp-connections") return await handleMcpConnections(env, req);
    if (path === "/mcp-authorize") return await handleMcpAuthorize(env, req);
    if (path === "/api/mcp/oauth/register" && req.method === "POST") return await handleMcpRegister(env, req);
    if (path === "/api/mcp/oauth/token" && req.method === "POST") return await handleMcpToken(env, req);
    if (path === "/api/mcp" && req.method === "POST") return await handleMcpRpc(env, req);
    if (path === "/computer-setup" && req.method === "POST") return await handleComputerSetup(env, req);
    if (path === "/repo" && req.method === "POST") return await handleRepo(env, req);
    if (path === "/fix" && req.method === "POST") return await handleFix(env, req);
    if (path === "/fount" && req.method === "POST") return await handleFount(env, req);
    if (path === "/tijori/owner" && req.method === "POST") return await handleTijori(env, req, false);
    if (path === "/tijori/complete" && req.method === "POST") return await handleTijori(env, req, true);
    if (path === "/vmaps" && req.method === "POST") return await handleVmaps(env, req);
    if (path.startsWith("/vmaps/tiles/") && req.method === "GET") return await handleVmapsTile(env, req, path);
    if (path === "/site-public" && req.method === "GET") return await handleSitePublic(env, req);
    if (path === "/site-data" && req.method === "POST") return await handleSiteData(env, req);
    if (path === "/site-track" && req.method === "POST") return await handleSiteTrack(env, req);
    if (path === "/web-push") return await handleWebPush(env, req);
    if (path === "/agent" && req.method === "POST") return await handleAgent(env, req);
    if (path === "/jobs" && req.method === "POST") return await handleJobs(env, req);
    if (path === "/venus-dive/step" && req.method === "GET")
      return json({ ok: true, endpoint: "POST /venus-dive/step", frameStored: false,
        returns: { status: "working|needs_approval|done|stuck|blocked", annotation: "string", actions: "array, coords 0..1000" } });
    if (path === "/venus-dive/step" && req.method === "POST") return await handleDiveStep(env, req);
    if (path === "/venus-dive/end" && req.method === "POST") return await handleDiveEnd(env, req);
    if (path === "/native-auth/start" && req.method === "POST") return await handleNativeAuthStart(env, req);
    if (path === "/native-auth/redeem" && req.method === "POST") return await handleNativeAuthRedeem(env, req);
    return json({ ok: false, note: "not found" }, 404);
  } catch (e) {
    const msg = e instanceof Error ? e.message : "failed";
    return json({ error: msg.slice(0, 200) }, /sign in/i.test(msg) ? 401 : 500);
  }
}
// Deno (Supabase) entry point. Guarded so Node tests can import this file.
if (typeof globalThis.Deno !== "undefined" && globalThis.Deno?.serve) {
  globalThis.Deno.serve((req) => handleRequest(req, envFromRuntime()));
}
