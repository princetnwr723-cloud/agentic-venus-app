import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildDirectRequest, directChat, directChatStream, directError,
  parseDirectReply, parseDirectStreamLine, testDirectKey,
} from "../../lib/direct-chat.ts";
import { mapAccessInfo } from "../../lib/access-map.ts";
import { dueRoutines, isBundledOrigin } from "../../lib/routine-due-core.ts";

const read = (p) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");
const KEY = "test-key-not-real";
const msgs = [
  { role: "system", content: "Be helpful." },
  { role: "user", content: "hi" },
];

test("direct anthropic: Messages API, browser-access header, system split, image block", () => {
  const r = buildDirectRequest("anthropic", KEY, "claude-sonnet-5", [
    ...msgs,
    { role: "user", content: "look", image: { mediaType: "image/jpeg", data: "AAAA" } },
  ]);
  assert.equal(r.url, "https://api.anthropic.com/v1/messages");
  assert.equal(r.headers["x-api-key"], KEY);
  assert.equal(r.headers["anthropic-dangerous-direct-browser-access"], "true");
  assert.equal(r.body.system, "Be helpful.");
  assert.equal(r.body.messages.length, 2);
  assert.equal(r.body.messages[1].content[0].type, "image");
  assert.equal(parseDirectReply("anthropic", { content: [{ type: "text", text: "hello" }] }), "hello");
  assert.equal(parseDirectStreamLine("anthropic", 'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"he"}}'), "he");
});

test("direct openai-compatible providers: right endpoints, bearer key, image_url", () => {
  const want = {
    openai: "https://api.openai.com/v1/chat/completions",
    grok: "https://api.x.ai/v1/chat/completions",
    openrouter: "https://openrouter.ai/api/v1/chat/completions",
    mistral: "https://api.mistral.ai/v1/chat/completions",
    perplexity: "https://api.perplexity.ai/chat/completions",
    groq: "https://api.groq.com/openai/v1/chat/completions",
    deepseek: "https://api.deepseek.com/chat/completions",
    apinex: "https://apinex.bond/v1/chat/completions",
    opencode: "https://opencode.ai/zen/v1/chat/completions",
  };
  for (const [provider, url] of Object.entries(want)) {
    const r = buildDirectRequest(provider, KEY, "m1", msgs, true);
    assert.equal(r.url, url, provider);
    assert.equal(r.headers.Authorization, `Bearer ${KEY}`, provider);
    assert.equal(r.body.stream, true, provider);
    assert.ok(!r.url.includes(KEY), "key never in URL");
  }
  const img = buildDirectRequest("openai", KEY, "gpt-4o", [
    { role: "user", content: "look", image: { mediaType: "image/png", data: "BBBB" } },
  ]);
  assert.match(img.body.messages[0].content[1].image_url.url, /^data:image\/png;base64,BBBB$/);
  assert.equal(parseDirectReply("openai", { choices: [{ message: { content: "yo" } }] }), "yo");
  assert.equal(parseDirectStreamLine("groq", 'data: {"choices":[{"delta":{"content":"yo"}}]}'), "yo");
  assert.equal(parseDirectStreamLine("openai", "data: [DONE]"), "");
});

test("direct gemini + cohere: generateContent / v2 chat shapes", () => {
  const g = buildDirectRequest("gemini", KEY, "gemini-2.5-flash", msgs, true);
  assert.match(g.url, /models\/gemini-2\.5-flash:streamGenerateContent\?alt=sse$/);
  assert.equal(g.headers["x-goog-api-key"], KEY);
  assert.equal(g.body.systemInstruction.parts[0].text, "Be helpful.");
  assert.equal(parseDirectReply("gemini", { candidates: [{ content: { parts: [{ text: "a" }, { text: "b" }] } }] }), "ab");
  const c = buildDirectRequest("cohere", KEY, "command-r", msgs);
  assert.equal(c.url, "https://api.cohere.com/v2/chat");
  assert.equal(parseDirectReply("cohere", { message: { content: [{ text: "hi" }] } }), "hi");
  assert.equal(parseDirectStreamLine("cohere", 'data: {"type":"content-delta","delta":{"message":{"content":{"text":"hi"}}}}'), "hi");
});

test("direct: plan providers, vault placeholder and empty key are plain English, no fake call", () => {
  assert.throws(() => buildDirectRequest("claudeplan", KEY, "m", msgs), /runs on a computer/);
  assert.throws(() => buildDirectRequest("chatgptplan", KEY, "m", msgs), /runs on a computer/);
  assert.throws(() => buildDirectRequest("openai", "vault:provider.openai#1234", "m", msgs), /Save the same key once/);
  assert.throws(() => buildDirectRequest("openai", "", "m", msgs), /No API key saved/);
});

test("direct errors: plain English, key never echoed", () => {
  const e = directError("openai", 401, { error: { message: `bad key ${KEY}` } }, KEY);
  assert.match(e.message, /refused this API key/);
  assert.ok(!e.message.includes(KEY));
  assert.match(directError("gemini", 429, {}).message, /limiting requests/);
  assert.match(directError("anthropic", 404, {}).message, /could not find that model/);
  assert.match(directError("groq", 500, {}).message, /having trouble/);
});

test("directChat + stream with mock fetch; testDirectKey proves a good key", async () => {
  const calls = [];
  const okFetch = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: "AI is working" } }] }) };
  };
  assert.equal(await testDirectKey("openai", KEY, "gpt-4o-mini", okFetch), "AI is working");
  assert.equal(calls.length, 1);

  const sse = 'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\ndata: {"choices":[{"delta":{"content":"lo"}}]}\n\ndata: [DONE]\n';
  const streamFetch = async () => ({
    ok: true, status: 200,
    body: new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(sse)); c.close(); } }),
    json: async () => ({}),
  });
  const seen = [];
  const full = await directChatStream({
    provider: "openai", apiKey: KEY, model: "gpt-4o", messages: msgs,
    fetchImpl: streamFetch, onText: (t) => seen.push(t),
  });
  assert.equal(full, "Hello");
  assert.deepEqual(seen, ["Hel", "Hello"]);

  const badFetch = async () => ({ ok: false, status: 401, json: async () => ({ error: { message: "nope" } }) });
  await assert.rejects(() => directChat({ provider: "openai", apiKey: KEY, model: "m", messages: msgs, fetchImpl: badFetch }), /refused this API key/);
});

test("billing map: postman shape -> AccessInfo (canRun/trial/pc/trialEligible)", () => {
  const paid = mapAccessInfo({
    access: "paid", plan: "pro", renewsAt: 123, cancelled: false, provider: "whop",
    pc: { usedSeconds: 10, limitSeconds: 100, pct: 10 },
    trial: { active: true, plan: "pro", endsAt: 999, daysLeft: 2, chargeAmount: 29, chargeDate: "1 Jan", hoursCap: 3, cancelled: false, reminder: false },
    trialEligible: false,
  });
  assert.equal(paid.canRun, true);
  assert.equal(paid.upgradeRequired, false);
  assert.equal(paid.trial.active, true);
  assert.equal(paid.pc.pct, 10);
  const free = mapAccessInfo({ access: "free", plan: "free", trialEligible: true, trial: null });
  assert.equal(free.canRun, false);
  assert.equal(free.upgradeRequired, true);
  assert.equal(free.trialEligible, true);
  const owner = mapAccessInfo({ access: "paid", canRun: true, plan: "free" });
  assert.equal(owner.canRun, true);
});

test("scheduler: bundled origin detected, due routines only", () => {
  assert.equal(isBundledOrigin("https://localhost"), true);
  assert.equal(isBundledOrigin("capacitor://localhost"), true);
  assert.equal(isBundledOrigin("https://www.agenticvnus.xyz"), false);
  const due = dueRoutines([
    { id: "a", enabled: true, nextRunAt: 5 },
    { id: "b", enabled: true, nextRunAt: 50 },
    { id: "c", enabled: false, nextRunAt: 5 },
  ], 10);
  assert.deepEqual(due.map((r) => r.id), ["a"]);
  const sched = read("lib/native-scheduler.ts");
  assert.ok(!sched.includes("appUrl: location.origin, apiKey, refreshToken: user.refreshToken })") || sched.includes("isBundledOrigin(location.origin)"),
    "localhost configure is guarded");
  assert.match(sched, /isBundledOrigin\(location\.origin\)/);
});

test("native wiring: dashboard direct chat, no server run, tools via postman", () => {
  const dash = read("app/dashboard/page.tsx");
  assert.match(dash, /directChat\(/);
  assert.match(dash, /directChatStream\(/);
  assert.match(dash, /if \(isNativeShell\(\)\) return false; \/\/ no server in the bundled app/);
  assert.match(dash, /postmanFetch\("\/tools"/); // Composio/meeting/channel/MCP tools run via postman
  assert.ok(!dash.includes("Tools do not run inside the phone app yet"));
  assert.match(dash, /Composio, 2,500 tools/);
  assert.match(read("lib/local-keys.ts"), /testDirectKey/);
  assert.match(read("lib/billing-client.ts"), /billingStateFetch/);
  assert.match(read("components/dashboard/TrialBanner.tsx"), /billingPortalFetch/);
  assert.match(read("app/choose-plan/page.tsx"), /billingStateFetch\(true\)/);
  assert.match(read("components/dashboard/ConnectCard.tsx"), /composioFetch/);
});

test("native honest surfaces: marketplace dialog, email, dive, voice, routines, panels", () => {
  const hub = read("components/marketplace/MarketplaceHub.tsx");
  assert.match(hub, /native \? openListing\(l\)/);
  assert.match(hub, /never deletes the chat/);
  assert.ok(!read("components/dashboard/CoworkerEmailCard.tsx").includes("coming in the app"));
  assert.match(read("components/dashboard/Sidebar.tsx"), /!nativeApp/);
  assert.match(read("components/dashboard/SettingsModal.tsx"), /Venus Dive is for Windows and Mac/);
  assert.match(read("components/dashboard/CallButton.tsx"), /voiceTurn/); // Part 3: voice runs in the app (mic + user key / device speech), no fake server call
  assert.ok(!read("components/dashboard/RoutinesPanel.tsx").includes("Channel delivery is not available in the phone app yet")); // channels deliver via postman
  assert.match(read("lib/tools/visual.ts"), /no house\/env key fallback/);
  assert.ok(!read("lib/tools/visual.ts").includes("process.env.OPENAI_API_KEY"));
  assert.ok(!read("lib/tools/visual.ts").includes("process.env.GEMINI_API_KEY"));
  assert.ok(!read("lib/tools/visual.ts").includes("process.env.XAI_API_KEY"));
});

test("raw errors are friendly; env examples name Supabase postman", () => {
  assert.ok(!read("app/checkout/page.tsx").includes("e instanceof Error ? e.message"));
  assert.ok(!read("app/missions/page.tsx").includes("HTTP ${res.status}"));
  assert.ok(!read("app/vmaps/page.tsx").includes("HTTP ${res.status}"));
  assert.ok(!read("components/auth/LoginScreen.tsx").includes("Authorized domains in Firebase"));
  const env = read(".env.local.example");
  assert.match(env, /NEXT_PUBLIC_SUPABASE_URL=/);
  assert.match(env, /NEXT_PUBLIC_SUPABASE_ANON_KEY=/);
  assert.ok(!env.includes("NEXT_PUBLIC_POSTMAN_URL"));
  assert.match(read(".env.example"), /MEETINGBAAS_API_KEY=/);
});
