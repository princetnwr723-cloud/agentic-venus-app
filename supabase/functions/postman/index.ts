// @ts-nocheck — Deno Edge Function, type-checked by Supabase, not by Next.js.
// AgenticVenus POSTMAN — Supabase Edge Function (free). Thin only, by Prince's rule:
// payment news + plan buy/state/portal + coworker-email inbox store + heartbeat
// + connectors catalog/sign-in (Composio owner key cannot ship in the app).
// It NEVER runs the agent, never sees chats, never holds a user's API key.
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
  const pem = str(env.FIREBASE_PRIVATE_KEY).replace(/\\n/g, "\n");
  const der = Uint8Array.from(atob(pem.replace(/-----[^-]+-----/g, "").replace(/\s/g, "")), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = b64url(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, enc.encode(`${head}.${body}`)));
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${head}.${body}.${sig}` });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error("Firebase service account token failed. Check postman secrets.");
  tokenCache = { token: j.access_token, exp: Date.now() + Number(j.expires_in || 3600) * 1000 };
  return tokenCache.token;
}
async function fs(env, method, path, body) {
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
  return { uid: payload.sub, email: str(payload.email) };
}
const isOwner = (env, email) =>
  str(env.OWNER_EMAILS).split(",").map((x) => x.trim().toLowerCase()).filter(Boolean).includes(str(email).toLowerCase());
const configured = (env) => Object.fromEntries(
  ["WHOP_API_KEY", "WHOP_WEBHOOK_SECRET", "WHOP_PLAN_PRO", "WHOP_PLAN_PLUS", "WHOP_PLAN_MAX",
   "ROUTINE_RUNNER_SECRET", "FIREBASE_PROJECT_ID", "FIREBASE_CLIENT_EMAIL", "FIREBASE_PRIVATE_KEY",
   "COMPOSIO_API_KEY", "E2B_API_KEY"]
    .map((k) => [k, Boolean(str(env[k]).trim())]));
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Authorization, Content-Type, apikey, x-client-info",
               "Access-Control-Allow-Methods": "GET, POST, OPTIONS" };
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
  const blocked = checkoutBlock(cur, plan, isOwner(env, email));
  if (blocked) return json({ error: blocked }, 409);
  let eligible = false;
  try {
    const ek = email ? await emailKey(email) : "";
    const emailDoc = ek ? await getDoc(env, `trialEmailIndex/${ek}`) : null;
    eligible = trialEligiblePure(cur, { owner: isOwner(env, email),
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
  const { uid, email } = await verifyFirebaseToken(env, str(req.headers.get("authorization")).replace(/^Bearer\s+/i, ""));
  const cur = await getDoc(env, `users/${uid}/billing/plan`);
  const usage = await getDoc(env, `users/${uid}/billing/usage`).catch(() => null);
  const now = Date.now(), plan = effectivePlan(cur, now), paid = plan !== "free";
  const owner = isOwner(env, email); // owner always has full access, like the server
  const trialing = paid && Boolean(cur?.trialing);
  const limitSec = paid ? (trialing ? PLANS[plan].trialHours : PLANS[plan].hours) * 3600 : null;
  const usedSec = Number(usage?.pcSeconds || 0);
  let eligible = false;
  if (!paid) { try { eligible = trialEligiblePure(cur, { owner: isOwner(env, email), hasBillingRecord: await billingIndexExists(env, uid) }); } catch {} }
  return json({
    plan, access: paid || owner ? "paid" : "free", canRun: paid || owner, upgradeRequired: !(paid || owner),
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
async function cxApi(env, path, o = {}) {
  const key = str(env.COMPOSIO_API_KEY).trim();
  if (!key) throw cxError("Connectors are not set up yet. Owner: add the COMPOSIO_API_KEY secret in Supabase Edge Function secrets.", 503);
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
      if (res.status === 401 || res.status === 403) throw cxError("Composio rejected the API key. Check COMPOSIO_API_KEY in the postman secrets.");
      const msg = str(j?.error?.message ?? j?.message ?? j?.error ?? text).slice(0, 200);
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
    if (!isConfigured) return bad("Connectors are not set up yet. Owner: add the COMPOSIO_API_KEY secret in Supabase Edge Function secrets.", 503);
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
  });
  const text = await r.text();
  let j = {};
  try { j = JSON.parse(text); } catch { /* 204 etc */ }
  if (!r.ok) {
    const err = new Error(r.status === 404 ? "SANDBOX_GONE" : `Cloud computer request failed (${r.status}).`);
    err.status = r.status;
    throw err;
  }
  return j;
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
  });
  if (!r.ok) throw new Error(`Cloud computer command failed (${r.status}).`);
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
async function handleCloud(env, req) {
  const { uid, email } = await verifyFirebaseToken(env, str(req.headers.get("authorization")).replace(/^Bearer\s+/i, ""));
  const b = await req.json().catch(() => ({}));
  const action = str(b.action);
  if (!str(env.E2B_API_KEY).trim()) return json({ configured: false, error: "The cloud computer is not set up yet." }, 503);
  const cur = await getDoc(env, `users/${uid}/billing/plan`);
  const plan = effectivePlan(cur, Date.now());
  const owner = isOwner(env, email);
  const trialing = Boolean(cur?.trialing) && Number(cur?.trialEndsAt || 0) > Date.now();
  const pcDoc = (await getDoc(env, `users/${uid}/cloud/pc`)) || {};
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
        try { info = await e2bApi(env, "POST", `/v2/sandboxes/${sandboxId}/connect`, { timeout: 1800 }); }
        catch (e) { if (!/SANDBOX_GONE/.test(e.message)) throw e; sandboxId = ""; }
      }
      if (!sandboxId) {
        info = await e2bApi(env, "POST", "/v2/sandboxes", {
          templateID: str(env.E2B_TEMPLATE).trim() || "desktop", timeout: 1800,
          autoPause: true, autoResume: { enabled: true },
          cpuCount: allow.cpu, memoryMB: allow.memoryMB,
          metadata: { userId: uid }, network: { allowPublicTraffic: true },
        });
        sandboxId = str(info.sandboxID || info.sandboxId);
      }
      const token = str(info.envdAccessToken);
      const domain = str(info.domain) || "e2b.app";
      const password = str(pcDoc.vncPassword) || Math.random().toString(36).slice(2, 10);
      await envdExec(env, sandboxId, token, DESKTOP_INIT, 90_000);
      const url = await ensureStream(env, sandboxId, token, domain, password);
      await savePc({ sandboxId, vncPassword: password, paused: false, startedAt: pcDoc.startedAt || Date.now(), usedSec: Number(pcDoc.usedSec || 0) });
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
    if (action === "command" || action === "screenshot" || action === "open" || action === "click" || action === "type") {
      const info = await e2bApi(env, "POST", `/v2/sandboxes/${sandboxId}/connect`, { timeout: 1800 });
      const token = str(info.envdAccessToken);
      if (action === "command") {
        const cmd = str(b.command).slice(0, 4000);
        if (!cmd) return json({ error: "No command given." }, 400);
        const r = await envdExec(env, sandboxId, token, cmd, Math.min(120_000, Number(b.timeoutMs) || 60_000));
        return json({ ok: r.exitCode === 0, ...r, stdout: r.stdout.slice(0, 20000), stderr: r.stderr.slice(0, 4000) });
      }
      if (action === "open") {
        const url = str(b.url);
        if (!/^https?:\/\//.test(url)) return json({ error: "That link cannot be opened." }, 400);
        await envdExec(env, sandboxId, token, DESKTOP_INIT, 90_000);
        await envdExec(env, sandboxId, token, `nohup google-chrome --no-first-run --disable-dev-shm-usage ${JSON.stringify(url)} >/tmp/chrome.log 2>&1 & echo opened`, 30_000);
        return json({ ok: true });
      }
      if (action === "click") {
        const x = Math.max(0, Math.min(1280, Number(b.x) || 0)), y = Math.max(0, Math.min(800, Number(b.y) || 0));
        await envdExec(env, sandboxId, token, `xdotool mousemove ${x} ${y} click 1`, 15_000);
        return json({ ok: true });
      }
      if (action === "type") {
        const text = str(b.text).slice(0, 2000);
        const b64text = btoa(unescape(encodeURIComponent(text)));
        await envdExec(env, sandboxId, token, `echo ${b64text} | base64 -d | xclip -selection clipboard 2>/dev/null || echo ${b64text} | base64 -d > /tmp/type.txt; xdotool key ctrl+v`, 15_000);
        return json({ ok: true });
      }
      await envdExec(env, sandboxId, token, "scrot --pointer /tmp/venus-shot.png && echo shot", 30_000);
      const fr = await fetch(`https://sandbox.e2b.app/files?path=/tmp/venus-shot.png&username=user`, {
        headers: { "E2b-Sandbox-Id": sandboxId, "E2b-Sandbox-Port": "49983", "X-Access-Token": token },
      });
      if (!fr.ok) throw new Error("Could not take a screenshot.");
      const bytes = new Uint8Array(await fr.arrayBuffer());
      let bin = "";
      for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.slice(i, i + 8192));
      return json({ ok: true, image: `data:image/png;base64,${btoa(bin)}` });
    }
    return json({ error: "Unknown action." }, 400);
  } catch (e) {
    if (/SANDBOX_GONE/.test(str(e?.message))) return json({ error: "SANDBOX_GONE" }, 410);
    return json({ error: "The cloud computer could not start. Please try again in a moment." }, 502);
  }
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
const SECRET_NAMES = ["WHOP_API_KEY", "WHOP_WEBHOOK_SECRET", "WHOP_PLAN_PRO", "WHOP_PLAN_PLUS",
  "WHOP_PLAN_MAX", "WHOP_COMPANY_ID", "WHOP_PLAN_PRO_TRIAL", "WHOP_PLAN_PLUS_TRIAL", "WHOP_PLAN_MAX_TRIAL",
  "ROUTINE_RUNNER_SECRET", "FIREBASE_PROJECT_ID", "FIREBASE_CLIENT_EMAIL", "FIREBASE_PRIVATE_KEY",
  "OWNER_EMAILS", "RESEND_WEBHOOK_SECRET", "COMPOSIO_API_KEY", "COMPOSIO_BASE_URL",
  "COMPOSIO_TOOL_VERSION", "APP_PUBLIC_URL", "E2B_API_KEY", "E2B_TEMPLATE", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SECRET_KEY"];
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
export async function handleRequest(req, env) {
  const path = routePath(new URL(req.url).pathname);
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  // Heartbeat for the free-plan pause rule; never blocks the real answer.
  touchActivity(env).catch(() => {});
  try {
    if (path === "/health") return json({ ok: true, role: "postman", host: "supabase", configured: configured(env) });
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
