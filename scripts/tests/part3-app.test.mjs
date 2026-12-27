import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, createSign } from "node:crypto";
// Part 3 (26 Dec 2026): voice/proactive/brief/routines/memory/big files/
// plan engine + remaining /api routes on the postman. Mocks only.
import {
  handleRequest, uploadLimitMB, PLAN_UPLOAD_MB, nextCronSimple, routineNextAfter,
  signHookToken, verifyHookToken, briefTextFrom, proposalIdFor, voiceModeNote,
  skillRawUrl, publicHostOk, parseSkillText, artifactIdFor, looksLikeClaudeToken,
  scrubPlan, PLAN_ENGINE_GATE, pinWeak, totpCode, pkcePair,
} from "../../supabase/functions/postman/index.ts";

test("upload limits are Prince's exact numbers 10/25/50/100", () => {
  assert.deepEqual(PLAN_UPLOAD_MB, { free: 10, pro: 25, plus: 50, max: 100 });
  assert.equal(uploadLimitMB("pro"), 25);
  assert.equal(uploadLimitMB("unknown"), 10);
});

test("cron next: daily, weekdays, every, once", () => {
  const after = Date.UTC(2026, 11, 26, 10, 0); // Sat 26 Dec 2026 10:00 UTC
  assert.equal(new Date(nextCronSimple("0 9 * * *", 0, after)).toISOString(), "2026-12-27T09:00:00.000Z");
  assert.equal(new Date(nextCronSimple("0 9 * * 1-5", 0, after)).toISOString(), "2026-12-28T09:00:00.000Z");
  assert.equal(nextCronSimple("bad", 0, after), null);
  const every = routineNextAfter({ schedule: { kind: "every", minutes: 60 }, nextRunAt: after - 30 * 60000 }, after);
  assert.equal(every, after + 30 * 60000);
  assert.equal(routineNextAfter({ schedule: { kind: "at", at: after } }, after), null);
});

test("routine webhook token signs and verifies, tamper fails", async () => {
  const env = { ROUTINE_RUNNER_SECRET: "r".repeat(40) };
  const t = await signHookToken(env, "uid1", "rout1", 2);
  assert.deepEqual(await verifyHookToken(env, t), { uid: "uid1", id: "rout1", ver: 2 });
  assert.equal(await verifyHookToken(env, t + "x"), null);
  assert.equal(await verifyHookToken({}, t), null);
});

test("brief text from real parts, empty state is honest", () => {
  const full = briefTextFrom({ actions: ["Reply to Asha"], routines: ["News — next 9am"], meetings: [], missions: [] }, "Saturday");
  assert.match(full, /Reply to Asha/);
  assert.match(full, /Nothing sends without your approval/);
  const empty = briefTextFrom({ actions: [], routines: [], meetings: [], missions: [] }, "Saturday");
  assert.match(empty, /Nothing needs you right now/);
});

test("proposal id stable; voice mode honest; plan gate says beta", async () => {
  assert.equal(await proposalIdFor("gmail", "x"), await proposalIdFor("gmail", "x"));
  assert.match(voiceModeNote().note, /No server call is faked/);
  assert.match(PLAN_ENGINE_GATE, /live test is still pending/);
  assert.equal(looksLikeClaudeToken("a".repeat(40)), true);
  assert.equal(looksLikeClaudeToken("short"), false);
  assert.ok(!scrubPlan("key sk-ant-abcdefgh12345678 end").includes("sk-ant"));
});

test("skill fetch guards: github raw, private hosts blocked, parse", () => {
  assert.equal(skillRawUrl("https://github.com/o/r/blob/main/skills/x/SKILL.md"),
    "https://raw.githubusercontent.com/o/r/main/skills/x/SKILL.md");
  assert.equal(publicHostOk("127.0.0.1"), false);
  assert.equal(publicHostOk("192.168.1.5"), false);
  assert.equal(publicHostOk("github.com"), true);
  const parsed = parseSkillText("---\nname: helper\ndescription: Helps daily\n---\n# Helper\nDo the thing step by step carefully every time.", "x");
  assert.equal(parsed.name, "helper");
  assert.equal(parseSkillText("tiny"), null);
});

test("artifact id stable, pin rules, totp, pkce", async () => {
  const env = { ROUTINE_RUNNER_SECRET: "r".repeat(40) };
  assert.equal(await artifactIdFor(env, "u", "c", "a"), await artifactIdFor(env, "u", "c", "a"));
  assert.equal(pinWeak("1234"), true);
  assert.equal(pinWeak("1111"), true);
  assert.equal(pinWeak("5829"), false);
  assert.match(await totpCode("JBSWY3DPEHPK3PXP", 1700000000000), /^\d{6}$/);
  const { verifier, challenge } = await pkcePair();
  assert.ok(verifier.length >= 43 && challenge.length >= 40);
});

test("part 3 routes exist and demand sign-in (no fake success)", async () => {
  for (const path of ["/voice", "/proactive", "/watchers", "/brief", "/routines", "/attachments",
    "/artifacts", "/skills", "/missions", "/coworker", "/devices", "/device-status", "/vault",
    "/profile", "/memory", "/identity", "/orgs", "/plan-engine", "/chatgpt", "/link-wallet",
    "/channel-pay", "/vpassword", "/mcp-connections", "/computer-setup", "/repo", "/fix",
    "/fount", "/tijori/owner", "/vmaps", "/web-push", "/agent"]) {
    const r = await handleRequest(new Request(`https://x.supabase.co/functions/v1/postman${path}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
    }), {});
    assert.equal(r.status, 401, path);
  }
  const st = await handleRequest(new Request("https://x.supabase.co/functions/v1/postman/status"), {});
  const sj = await st.json();
  assert.ok(Array.isArray(sj.checks) && sj.checks.some((c) => c.id === "plan-engine" && c.ok === false));
});

// ---- mocked integration: in-memory Firestore + Firebase token ----
const encV = (v) => v === null || v === undefined ? { nullValue: null }
  : typeof v === "string" ? { stringValue: v }
  : typeof v === "boolean" ? { booleanValue: v }
  : typeof v === "number" ? (Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v })
  : Array.isArray(v) ? { arrayValue: { values: v.map(encV) } }
  : { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, encV(x)])) } };
const decV = (x) => !x ? null
  : "stringValue" in x ? x.stringValue
  : "booleanValue" in x ? x.booleanValue
  : "integerValue" in x ? Number(x.integerValue)
  : "doubleValue" in x ? x.doubleValue
  : "arrayValue" in x ? (x.arrayValue.values ?? []).map(decV)
  : "mapValue" in x ? Object.fromEntries(Object.entries(x.mapValue.fields ?? {}).map(([k, v]) => [k, decV(v)]))
  : null;

const SHARED_KEYS = generateKeyPairSync("rsa", { modulusLength: 2048 });
async function harness(email = "prince@example.com") {
  const { publicKey, privateKey } = SHARED_KEYS; // postman caches the JWK: one key for all harnesses
  const jwk = publicKey.export({ format: "jwk" });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" });
  const b64u = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const head = b64u({ alg: "RS256", kid: "test-kid" });
  const body = b64u({ aud: "proj", iss: "https://securetoken.google.com/proj", sub: "uid1", email, exp: now + 3600, iat: now });
  const sig = createSign("RSA-SHA256").update(`${head}.${body}`).sign(privateKey).toString("base64url");
  const token = `${head}.${body}.${sig}`;
  const docs = new Map(); // path -> plain object
  const env = {
    FIREBASE_PROJECT_ID: "proj", FIREBASE_CLIENT_EMAIL: "svc@proj.iam.gserviceaccount.com",
    FIREBASE_PRIVATE_KEY: pem, ROUTINE_RUNNER_SECRET: "r".repeat(40),
    OWNER_EMAILS: "prince@example.com", SUPABASE_URL: "https://proj.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "svc-fake", APP_PUBLIC_URL: "https://www.agenticvnus.xyz",
  };
  const realFetch = globalThis.fetch;
  const jsonRes = (j, status = 200) => new Response(JSON.stringify(j), { status, headers: { "Content-Type": "application/json" } });
  globalThis.fetch = async (url, o = {}) => {
    const u = String(url);
    if (u.includes("googleapis.com/service_accounts")) return jsonRes({ keys: [{ ...jwk, kid: "test-kid" }] });
    if (u.includes("oauth2.googleapis.com")) return jsonRes({ access_token: "gtok", expires_in: 3600 });
    if (u.includes("fcm.googleapis.com")) return jsonRes({ name: "msg1" });
    if (u.includes("/storage/v1/object/sign/")) return jsonRes({ signedURL: "/object/sign/upload/venus-videos/x?token=t" });
    if (u.includes("nominatim.openstreetmap.org"))
      return jsonRes([{ display_name: "Vrindavan, UP", lat: "27.58", lon: "77.70", type: "town" }]);
    if (u.includes("raw.githubusercontent.com"))
      return new Response("---\nname: helper\ndescription: Helps\n---\n# Helper\nStep one. Step two. Step three, carefully.", { status: 200 });
    if (u.includes("firestore.googleapis.com")) {
      const path = decodeURIComponent(u.split("/documents/")[1] ?? u.split("/documents")[1] ?? "");
      const [docPath, query] = path.split("?");
      const method = o.method ?? "GET";
      if (docPath.endsWith(":runQuery") || docPath === ":runQuery") {
        const q = JSON.parse(o.body).structuredQuery;
        const col = q.from[0].collectionId, field = q.where.fieldFilter.field.fieldPath;
        const value = decV(q.where.fieldFilter.value);
        const parent = docPath.replace(/:runQuery$/, "").replace(/\/$/, "");
        const hits = [...docs.entries()]
          .filter(([p, d]) => p.split("/").slice(-2, -1)[0] === col && d[field] === value &&
            (!parent || p.startsWith(parent + "/")))
          .map(([p, d]) => ({ document: { name: `projects/proj/databases/(default)/documents/${p}`,
            fields: Object.fromEntries(Object.entries(d).map(([k, v]) => [k, encV(v)])) } }));
        return jsonRes(hits);
      }
      if (method === "GET" && query?.includes("pageSize")) {
        const prefix = docPath.replace(/\/$/, "") + "/";
        const hits = [...docs.entries()]
          .filter(([p]) => p.startsWith(prefix) && !p.slice(prefix.length).includes("/"))
          .map(([p, d]) => ({ name: `projects/proj/databases/(default)/documents/${p}`,
            fields: Object.fromEntries(Object.entries(d).map(([k, v]) => [k, encV(v)])) }));
        return jsonRes({ documents: hits });
      }
      if (method === "GET") {
        const d = docs.get(docPath);
        return d ? jsonRes({ name: docPath, fields: Object.fromEntries(Object.entries(d).map(([k, v]) => [k, encV(v)])) })
          : jsonRes({}, 404);
      }
      if (method === "DELETE") { docs.delete(docPath); return jsonRes({}); }
      if (method === "POST" && query?.includes("documentId=")) {
        const id = decodeURIComponent(query.split("documentId=")[1]);
        const fields = JSON.parse(o.body).fields ?? {};
        docs.set(`${docPath}/${id}`, Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, decV(v)])));
        return jsonRes({});
      }
      if (method === "PATCH") {
        const fields = JSON.parse(o.body).fields ?? {};
        const plain = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, decV(v)]));
        docs.set(docPath, query?.includes("updateMask") ? { ...(docs.get(docPath) ?? {}), ...plain } : plain);
        return jsonRes({});
      }
      return jsonRes({}, 404);
    }
    return jsonRes({}, 404);
  };
  const call = async (path, payload, method = "POST") => {
    const r = await handleRequest(new Request(`https://x.supabase.co/functions/v1/postman${path}`, {
      method, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: method === "GET" ? undefined : JSON.stringify(payload ?? {}),
    }), env);
    return { status: r.status, j: await r.json().catch(() => ({})) };
  };
  return { call, docs, env, restore: () => { globalThis.fetch = realFetch; } };
}

test("integration: attachments plan limit, sign, ready, links", async () => {
  const h = await harness("user@example.com"); // not owner: pro limit applies
  try {
    h.docs.set("users/uid1/billing/plan", { plan: "pro", status: "active", accessUntil: Date.now() + 999999 });
    const big = await h.call("/attachments", { action: "sign", chatId: "chat1", name: "v.mp4", size: 26 * 1048576, mime: "video/mp4" });
    assert.equal(big.status, 413);
    assert.match(big.j.error, /25 MB/);
    const ok = await h.call("/attachments", { action: "sign", chatId: "chat1", name: "v.mp4", size: 20 * 1048576, mime: "video/mp4" });
    assert.equal(ok.j.ok, true);
    assert.match(ok.j.uploadUrl, /supabase\.co/);
    const ready = await h.call("/attachments", { action: "ready", chatId: "chat1", id: ok.j.id });
    assert.equal(ready.j.ok, true);
    const links = await h.call("/attachments", { action: "links", chatId: "chat1", ids: [ok.j.id] });
    assert.ok(links.j.links[ok.j.id]);
  } finally { h.restore(); }
});

test("integration: routine claim waits for app, device plan/run, webhook", async () => {
  const h = await harness();
  try {
    const past = Date.now() - 60000;
    h.docs.set("users/uid1/routines/rout1", { name: "News", chatId: "chat1", enabled: true,
      instructions: "send news", schedule: { kind: "every", minutes: 60 }, nextRunAt: past });
    const plan = await h.call("/api/device/plan", null, "GET");
    assert.ok(plan.j.items.length >= 1);
    const run = await h.call("/api/device/run", { id: "rout1" });
    assert.equal(run.j.status, "started");
    const doc = h.docs.get("users/uid1/routines/rout1");
    assert.equal(doc.waitingApp, true, "app pickup flag set, completion not faked");
    assert.ok(doc.nextRunAt > Date.now());
    const hook = await h.call("/routines", { action: "hook", id: "rout1", enable: true });
    assert.match(hook.j.url, /routines\/hook\?t=/);
    const t = new URL(hook.j.url).searchParams.get("t");
    const fired = await handleRequest(new Request(`https://x.supabase.co/functions/v1/postman/routines/hook?t=${t}`), h.env);
    assert.equal((await fired.json()).ok, true);
    const runs = await h.call("/routines", { action: "runs", id: "rout1" });
    assert.ok(runs.j.runs.length >= 1);
  } finally { h.restore(); }
});

test("integration: proactive decide, brief, missions, coworker gate", async () => {
  const h = await harness();
  try {
    h.docs.set("users/uid1/chats/chat1", { main: true, agentName: "Main", requires: ["gmail"], connectors: {} });
    h.docs.set("users/uid1/proposals/p1234567", { id: "p1234567", title: "Reply", why: "mail",
      goal: "draft reply", status: "pending", chatId: "chat1", createdAt: Date.now(), sentAt: Date.now() });
    const got = await h.call("/proactive", { action: "get" });
    assert.equal(got.j.proposals.length, 1);
    const decided = await h.call("/proactive", { action: "decide", id: "p1234567", approve: true });
    assert.equal(decided.j.ok, true);
    assert.ok(decided.j.missionId);
    const brief = await h.call("/brief", { action: "now", tz: "Asia/Kolkata" });
    assert.match(brief.j.brief.text, /Daily brief/);
    const gate = await h.call("/coworker", { chatId: "chat1" });
    assert.deepEqual(gate.j.missing, ["gmail"]);
    const list = await h.call("/missions", { action: "list" });
    assert.ok(list.j.missions.length >= 1);
  } finally { h.restore(); }
});

test("integration: artifacts, skills, onboarding, profile, memory, identity, orgs", async () => {
  const h = await harness();
  try {
    const pub = await h.call("/artifacts", { action: "publish", chatId: "chat1",
      artifact: { id: "a1", kind: "html", title: "Page", content: "<h1>Hi</h1>" } });
    assert.equal(pub.j.ok, true);
    const view = await h.call(`/artifacts-public?id=${pub.j.id}`, null, "GET");
    assert.equal(view.j.artifact.title, "Page");
    assert.equal(view.j.artifact.uid, undefined, "owner never leaks");
    const inst = await h.call("/skills", { action: "install", chatId: "chat1",
      input: "https://github.com/o/r/blob/main/helper/SKILL.md" });
    assert.deepEqual(inst.j.names, ["helper"]);
    await h.call("/onboarding", { state: "done" });
    const back = await h.call("/onboarding", { state: "seen" });
    assert.equal(back.j.state, "done", "onboarding only moves forward");
    const prof = await h.call("/profile", { patch: { name: "Prince", website: "https://example.com" } });
    assert.equal(prof.j.profile.name, "Prince");
    await h.call("/memory", { action: "owner_add", text: "Runs a dhaba in Mathura" });
    const mem = await h.call("/memory", { action: "owner_get" });
    assert.equal(mem.j.items.length, 1);
    h.docs.set("users/uid1/chats/chat1", { agentName: "Helper", connectors: {} });
    const en = await h.call("/identity", { action: "enable", chatId: "chat1" });
    assert.match(en.j.address, /@agents\.agenticvnus\.xyz$/);
    const ov = await h.call("/identity", { action: "overview", chatId: "chat1" });
    assert.equal(ov.j.enabled, true);
    assert.ok(Array.isArray(ov.j.mails) && Array.isArray(ov.j.log));
    const org = await h.call("/orgs", { action: "create", orgName: "Team" });
    const inv = await h.call("/orgs", { action: "invite", orgId: org.j.id, role: "member" });
    assert.equal(inv.j.code.length, 10);
    const orgs = await h.call("/orgs", { action: "list" });
    assert.equal(orgs.j.orgs[0].members[0].role, "owner");
  } finally { h.restore(); }
});

test("integration: devices, vault, plan gate, chatgpt gate, link, channel pin", async () => {
  const h = await harness();
  try {
    const reg = await h.call("/devices", { token: "f".repeat(80), platform: "android", name: "Phone" });
    assert.equal(reg.j.ok, true);
    const devs = await h.call("/devices", null, "GET");
    assert.equal(devs.j.devices.length, 1);
    const set = await h.call("/vault", { action: "set", name: "provider.openai", value: "sk-test-value" });
    assert.equal(set.j.ref, "vault:provider.openai");
    h.docs.set("users/uid1", { apiKeys: { openai: "vault:provider.openai" } });
    const health = await h.call("/vault/health", { action: "health" });
    assert.equal(health.j.ok, true);
    assert.ok(!JSON.stringify(health.j).includes("sk-test"));
    const plan = await h.call("/plan-engine", { action: "status" });
    assert.equal(plan.j.beta, true);
    assert.match(plan.j.gate, /live test/);
    const cg = await h.call("/chatgpt", { action: "status" });
    assert.equal(cg.j.enabled, false);
    assert.match(cg.j.note, /OpenAI approves/);
    const link = await h.call("/link-wallet", { action: "status" });
    assert.equal(link.j.configured, false);
    assert.match(link.j.note, /not set up/);
    await h.call("/channel-pay", { action: "set", pin: "5829", maxPerPayment: 500 });
    const good = await h.call("/channel-pay", { action: "verify", pin: "5829" });
    assert.equal(good.j.ok, true);
    const bad = await h.call("/channel-pay", { action: "verify", pin: "0000" });
    assert.equal(bad.j.ok, false);
  } finally { h.restore(); }
});

test("integration: vpassword approval gate, mcp oauth+rpc, tijori, vmaps, sites, agent", async () => {
  const h = await harness();
  try {
    const add = await h.call("/vpassword", { action: "add", kind: "card", label: "Card",
      site: "example.com", secret: { number: "4242424242424242", exp: "12/30", cvc: "123" } });
    const entryId = add.j.entry.id;
    assert.equal(add.j.entry.last4, "4242");
    const early = await h.call("/vpassword", { action: "reveal", id: entryId, host: "example.com", amount: 10 });
    assert.equal(early.status, 403, "no reveal before owner approval");
    const reqPay = await h.call("/vpassword", { action: "payment_request", id: entryId, host: "example.com", amount: 10 });
    await h.call("/vpassword", { action: "approve_payment", paymentId: reqPay.j.paymentId });
    const revealed = await h.call("/vpassword", { action: "reveal", id: entryId, host: "example.com", amount: 10 });
    assert.equal(revealed.j.error, undefined, JSON.stringify(revealed.j));
    assert.equal(revealed.j.ok, true);
    const again = await h.call("/vpassword", { action: "reveal", id: entryId, host: "example.com", amount: 10 });
    assert.equal(again.status, 403, "approval is one-time");

    const reg = await h.call("/api/mcp/oauth/register", { client_name: "Test", redirect_uris: ["https://client.example/cb"] });
    const clientId = reg.j.client_id;
    const auth = await h.call("/mcp-authorize", { action: "approve", client_id: clientId,
      redirect_uri: "https://client.example/cb", state: "s1", write: false });
    const code = new URL(auth.j.redirect).searchParams.get("code");
    const tok = await h.call("/api/mcp/oauth/token", { grant_type: "authorization_code", code, client_id: clientId, redirect_uri: "https://client.example/cb" });
    assert.match(tok.j.access_token, /^mca_/);
    const rpc = await handleRequest(new Request("https://x.supabase.co/functions/v1/postman/api/mcp", {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${tok.j.access_token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    }), h.env);
    assert.equal((await rpc.json()).result !== undefined, true);

    const owner = await h.call("/tijori/owner", {});
    assert.equal(owner.j.owner, true);
    const complete = await h.call("/tijori/complete", {});
    assert.equal(complete.j.ok, false);
    assert.ok(complete.j.missing.includes("E2B_API_KEY"));

    h.docs.set("users/uid1/billing/plan", { plan: "pro", status: "active", accessUntil: Date.now() + 999999 });
    const maps = await h.call("/vmaps", { tool: "vmaps.find", query: "Vrindavan" });
    assert.equal(maps.j.places[0].name, "Vrindavan, UP");

    h.docs.set("sites/mysite", { slug: "mysite", kind: "html", title: "Mine", content: "<p>x</p>",
      settings: { title: "Mine", trackVisits: true }, views: 0 });
    const site = await h.call("/site-public?slug=mysite", null, "GET");
    assert.equal(site.j.title, "Mine");
    await h.call("/site-data", { slug: "mysite", op: "set", args: ["k", "v"] });
    const got = await h.call("/site-data", { slug: "mysite", op: "get", args: ["k"] });
    assert.equal(got.j.value, "v");
    await h.call("/site-track", { slug: "mysite", vid: "v1", ref: "", path: "home" });
    assert.equal(h.docs.get("siteStats/mysite").views, 1);

    const agent = await h.call("/agent", { action: "start", chatId: "chat1", task: "Do a thing" });
    assert.equal(agent.j.status, "queued_app");
    const stopped = await h.call("/agent", { action: "stop", runId: agent.j.runId });
    assert.equal(stopped.j.run.status, "stopped");

    const voice = await h.call("/voice", { action: "status" });
    assert.equal(voice.j.mode, "app-direct");
    const push = await h.call("/web-push", null, "GET");
    assert.equal(push.j.ok, false, "vapid honest when not set up");
    const fount = await h.call("/fount", { action: "boot" });
    assert.equal(fount.j.enabled, false);
    const fix = await h.call("/fix", { action: "fix", problem: "login loop" });
    assert.equal(fix.j.status, "pending");
  } finally { h.restore(); }
});
