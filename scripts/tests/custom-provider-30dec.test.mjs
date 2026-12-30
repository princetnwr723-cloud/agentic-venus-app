// 30 Dec: "Add custom" provider — user apna naam, provider URL (base URL),
// API key aur model id daalkar koi bhi OpenAI-compatible endpoint jod sakta
// hai (jaise Hostinger credits wala gateway). Key sealed box me rehti hai
// (device + Firebase sync), chat + Venus Dive dono me chalti hai, save karte
// hi kaam karti hai (koi test-key step nahi), galat URL/key par saaf error.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import {
  normalizeCustomUrl, validateCustomProviderInput, serializeCustomProvider,
  parseCustomProvider, customProvidersFromOpened, newCustomEntryName,
  isCustomProviderId, isPrivateHost, customHttpError,
} from "../../lib/custom-provider-core.mjs";
import {
  createSealedKeysDoc, openSealedKeysDoc, upsertSealedKey,
  deleteSealedKey, mergeSealedKeysDocs,
} from "../../lib/sealed-keys-core.mjs";
import { normalizeModelPref } from "../../lib/model-pref-core.mjs";
import { buildDirectRequest, directChat, directChatStream } from "../../lib/direct-chat.ts";

const read = (p) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");
const require = createRequire(import.meta.url);
const KEY = "<redacted>";
const CUSTOM = { name: "Hostinger", baseUrl: "https://api.example.com/v1" };
const PROVIDER = "custom:cx0123456789abcd";

test("URL normalize: /v1 samajhdaari se lagta hai, full chat address waisa hi", () => {
  const cases = [
    ["api.example.com", "https://api.example.com/v1", "https://api.example.com/v1/chat/completions"],
    ["https://api.example.com", "https://api.example.com/v1", "https://api.example.com/v1/chat/completions"],
    ["https://api.example.com/", "https://api.example.com/v1", "https://api.example.com/v1/chat/completions"],
    ["https://api.example.com/api", "https://api.example.com/api/v1", "https://api.example.com/api/v1/chat/completions"],
    ["https://api.example.com/v1", "https://api.example.com/v1", "https://api.example.com/v1/chat/completions"],
    ["https://api.example.com/v1/", "https://api.example.com/v1", "https://api.example.com/v1/chat/completions"],
    ["https://api.example.com/openai/v1", "https://api.example.com/openai/v1", "https://api.example.com/openai/v1/chat/completions"],
    ["https://api.example.com/chat/completions", "https://api.example.com", "https://api.example.com/chat/completions"],
    ["https://api.example.com/v1/chat/completions", "https://api.example.com/v1", "https://api.example.com/v1/chat/completions"],
    // remote http upgrade hota hai (key plain http par nahi jayegi), local rehta hai
    ["http://api.example.com/v1", "https://api.example.com/v1", "https://api.example.com/v1/chat/completions"],
    ["http://localhost:11434/v1", "http://localhost:11434/v1", "http://localhost:11434/v1/chat/completions"],
    ["localhost:11434", "http://localhost:11434/v1", "http://localhost:11434/v1/chat/completions"],
  ];
  for (const [input, baseUrl, chatUrl] of cases) {
    const n = normalizeCustomUrl(input);
    assert.equal(n.ok, true, input);
    assert.equal(n.baseUrl, baseUrl, input);
    assert.equal(n.chatUrl, chatUrl, input);
  }
});

test("galat URL par saaf plain error, technical naam nahi", () => {
  for (const bad of ["", "   ", "not a url", "ftp://api.example.com/v1", "https://user:pass@api.example.com/v1", "https://nodot/v1"]) {
    const n = normalizeCustomUrl(bad);
    assert.equal(n.ok, false, JSON.stringify(bad));
    assert.match(n.error, /provider URL|provider address|https:\/\//);
    assert.doesNotMatch(n.error, /TypeError|Invalid URL|fetch|undefined/);
  }
});

test("form validation: naam/URL/key/model, edit me blank key = purani key", () => {
  const ok = validateCustomProviderInput({ name: " Hostinger ", baseUrl: "api.example.com", apiKey: KEY, model: "gpt-4o-mini" });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.value, { name: "Hostinger", baseUrl: "https://api.example.com/v1", model: "gpt-4o-mini", apiKey: KEY });
  assert.equal(validateCustomProviderInput({ name: "", baseUrl: "x.co", apiKey: KEY, model: "m" }).field, "name");
  assert.equal(validateCustomProviderInput({ name: "H", baseUrl: "", apiKey: KEY, model: "m" }).field, "baseUrl");
  assert.equal(validateCustomProviderInput({ name: "H", baseUrl: "x.co", apiKey: "", model: "m" }).field, "apiKey");
  assert.equal(validateCustomProviderInput({ name: "H", baseUrl: "x.co", apiKey: "has space key", model: "m" }).field, "apiKey");
  assert.equal(validateCustomProviderInput({ name: "H", baseUrl: "x.co", apiKey: KEY, model: "two words" }).field, "model");
  const edit = validateCustomProviderInput(
    { name: "Hostinger", baseUrl: "api.example.com", apiKey: "", model: "gpt-4o" }, { keepKey: KEY });
  assert.equal(edit.ok, true);
  assert.equal(edit.value.apiKey, KEY);
});

test("sealed box: custom key+URL+model ciphertext, dusre device par khulta hai, delete tombstone", async () => {
  const uid = "user-custom-1";
  const entry = newCustomEntryName("0123456789abcd");
  assert.equal(entry, "cx0123456789abcd");
  assert.equal(isCustomProviderId(`custom:${entry}`), true);
  const value = { name: "Hostinger", baseUrl: "https://api.example.com/v1", model: "gpt-4o-mini", apiKey: KEY };
  let doc = await createSealedKeysDoc(uid, { openai: "sk-test-openai-0001" }, 1000);
  doc = await upsertSealedKey(uid, doc, entry, serializeCustomProvider(value), 2000);
  const json = JSON.stringify(doc);
  assert.ok(!json.includes(KEY) && !json.includes("api.example.com") && !json.includes("Hostinger"),
    "custom provider plain text me sealed doc me nahi hona chahiye");
  // dusra device: wahi Firebase doc, wahi login -> khud khul gaya
  const opened = await openSealedKeysDoc(uid, doc);
  const customs = customProvidersFromOpened(opened);
  assert.equal(customs.length, 1);
  assert.deepEqual(
    { name: customs[0].name, baseUrl: customs[0].baseUrl, model: customs[0].model, apiKey: customs[0].apiKey, providerId: customs[0].providerId },
    { ...value, providerId: PROVIDER });
  // edit (naya model) merge me jeet-ta hai, built-in key nahi udti
  const edited = await upsertSealedKey(uid, doc, entry,
    serializeCustomProvider({ ...value, model: "gpt-4o" }), 3000);
  const merged = await mergeSealedKeysDocs(uid, doc, edited);
  const after = customProvidersFromOpened(await openSealedKeysDoc(uid, merged));
  assert.equal(after[0].model, "gpt-4o");
  assert.equal((await openSealedKeysDoc(uid, merged)).openai.value, "sk-test-openai-0001");
  // delete: tombstone dusre device ki purani copy ko bhi hara deta hai
  const deleted = await deleteSealedKey(uid, edited, entry, 4000);
  const merged2 = await mergeSealedKeysDocs(uid, doc, deleted);
  assert.equal(customProvidersFromOpened(await openSealedKeysDoc(uid, merged2)).length, 0);
  // kharab/ajnabee entry baaki keys ko nahi todti
  assert.equal(parseCustomProvider(entry, "not json"), null);
  assert.equal(parseCustomProvider("openai", serializeCustomProvider(value)), null);
});

test("model preference custom provider ko yaad rakhti hai (sab device)", () => {
  const pref = normalizeModelPref({ provider: PROVIDER, model: "gpt-4o-mini", updatedAt: 5 }, ["openai"]);
  assert.deepEqual(pref, { provider: PROVIDER, model: "gpt-4o-mini", updatedAt: 5 });
  assert.equal(normalizeModelPref({ provider: "custom:evil", model: "m", updatedAt: 5 }, ["openai"]), null);
});

test("direct chat: custom endpoint par OpenAI-compatible call, image bhi (vision)", async () => {
  const req = buildDirectRequest(PROVIDER, KEY, "gpt-4o-mini",
    [{ role: "user", content: "screen dekho", image: { mediaType: "image/jpeg", data: "AAAA" } }], false, CUSTOM);
  assert.equal(req.url, "https://api.example.com/v1/chat/completions");
  assert.equal(req.headers.Authorization, `Bearer ${KEY}`);
  assert.equal(req.body.model, "gpt-4o-mini");
  assert.equal(req.body.messages[0].content[1].type, "image_url");

  let seenUrl = "";
  const fetchImpl = async (url, init) => {
    seenUrl = url;
    assert.equal(JSON.parse(init.body).messages.at(-1).content, "hlo");
    return new Response(JSON.stringify({ choices: [{ message: { content: "hello from custom" } }] }), { status: 200 });
  };
  const reply = await directChat({
    provider: PROVIDER, apiKey: KEY, model: "gpt-4o-mini", custom: CUSTOM,
    messages: [{ role: "user", content: "hlo" }], fetchImpl, retryDelayMs: 1,
  });
  assert.equal(reply, "hello from custom");
  assert.equal(seenUrl, "https://api.example.com/v1/chat/completions");
});

test("direct stream: custom SSE deltas judte hain", async () => {
  const sse = [
    'data: {"choices":[{"delta":{"content":"Hel"}}]}',
    'data: {"choices":[{"delta":{"content":"lo"}}]}',
    "data: [DONE]",
  ].join("\n") + "\n";
  const fetchImpl = async () => new Response(sse, { status: 200 });
  let full = "";
  const out = await directChatStream({
    provider: PROVIDER, apiKey: KEY, model: "gpt-4o-mini", custom: CUSTOM,
    messages: [{ role: "user", content: "hlo" }], fetchImpl, retryDelayMs: 1,
    onText: (t) => { full = t; },
  });
  assert.equal(out, "Hello");
  assert.equal(full, "Hello");
});

test("galat key/model/URL: saaf error, user ke naam se, key kabhi screen par nahi", async () => {
  const mk = (status, body) => async () => new Response(JSON.stringify(body), { status });
  await assert.rejects(
    () => directChat({ provider: PROVIDER, apiKey: KEY, model: "m", custom: CUSTOM, messages: [{ role: "user", content: "hlo" }], fetchImpl: mk(401, { error: { message: `bad key ${KEY}` } }), retryDelayMs: 1 }),
    (e) => /Hostinger refused this API key/.test(e.message) && !e.message.includes(KEY));
  await assert.rejects(
    () => directChat({ provider: PROVIDER, apiKey: KEY, model: "nope", custom: CUSTOM, messages: [{ role: "user", content: "hlo" }], fetchImpl: mk(404, {}), retryDelayMs: 1 }),
    /Hostinger could not find that model or address/);
  await assert.rejects(
    () => directChat({ provider: PROVIDER, apiKey: KEY, model: "m", custom: CUSTOM, messages: [{ role: "user", content: "hlo" }], fetchImpl: async () => { throw new TypeError("fetch failed"); }, retryDelayMs: 1 }),
    /Could not reach Hostinger at that provider URL/);
  // custom save hi nahi hai (delete ho gaya) -> saaf rasta
  assert.throws(
    () => buildDirectRequest(PROVIDER, KEY, "m", [{ role: "user", content: "hlo" }]),
    /no longer saved\. Add it again in Settings/);
  assert.match(customHttpError("Hostinger", 402), /no credit left/);
});

test("server guard: private/metadata host kabhi fetch nahi hoga", () => {
  for (const h of ["localhost", "127.0.0.1", "10.0.0.5", "172.16.0.1", "192.168.1.1",
    "169.254.169.254", "100.64.0.1", "[::1]", "fe80::1", "db.internal", "nas.local"])
    assert.equal(isPrivateHost(h), true, h);
  for (const h of ["api.example.com", "8.8.8.8", "172.32.0.1"])
    assert.equal(isPrivateHost(h), false, h);
});

test("wiring: settings Add custom, selector me naam, chat direct, dive tak config", () => {
  const keys = read("components/settings/KeysSection.tsx");
  assert.match(keys, /Add custom/);
  assert.match(keys, /Provider URL/);
  assert.match(keys, /Model id/);
  assert.match(keys, /no test step/);
  assert.doesNotMatch(keys, /Test key|testDirectKey/);
  const picker = read("components/dashboard/ModelPicker.tsx");
  assert.match(picker, /customProviders\.map/);
  assert.match(picker, /activeCustom \? activeCustom\.name/);
  const page = read("app/dashboard/page.tsx");
  assert.match(page, /isAppShell\(\) \|\| isCustomProviderId\(pick\.provider\)/);
  assert.match(page, /isAppShell\(\) \|\| isCustomProviderId\(chat\.provider\)/);
  assert.match(page, /custom: customFor\(chat\.provider\)/);
  const ctx = read("lib/keys-context.tsx");
  assert.match(ctx, /saveCustomProvider/);
  assert.match(ctx, /saveSealedKey\(user\.uid, entryName, sealedValue\)/);
  const dive = read("components/dashboard/InChatDive.tsx");
  assert.match(dive, /customBaseUrl: custom\.baseUrl/);
  const main = read("desktop/lib/dive-main.js");
  assert.match(main, /inChatCustom/);
  // key overlay renderer ko kabhi nahi: inChat spread me custom nahi hai
  assert.doesNotMatch(main, /inChat = \{[^}]*apiKey/);
});

test("desktop step body: custom config sirf tab jab key+URL dono hon", () => {
  const core = require("../../desktop/lib/venus-dive.js");
  const base = {
    command: "open chrome", model: "gpt-4o-mini", provider: PROVIDER,
    speed: "fast", step: 0, frame: { width: 1024, height: 640, data: "AAAA" },
  };
  const withCustom = core.buildStepRequest({ ...base, apiKey: KEY, customBaseUrl: CUSTOM.baseUrl, customName: "Hostinger" });
  assert.equal(withCustom.provider, PROVIDER);
  assert.equal(withCustom.customBaseUrl, CUSTOM.baseUrl);
  assert.equal(withCustom.customName, "Hostinger");
  assert.equal(withCustom.apiKey, KEY);
  const without = core.buildStepRequest(base);
  assert.equal("apiKey" in without, false);
  assert.equal("customBaseUrl" in without, false);
});

test("postman dive: custom URL normalize + SSRF guard + saaf error", async () => {
  const { customChatUrlPure, customHttpErrorPure, isCustomProviderPure, validateDiveStepBody } =
    await import("../../supabase/functions/postman/index.ts");
  assert.equal(customChatUrlPure("https://api.example.com"), "https://api.example.com/v1/chat/completions");
  assert.equal(customChatUrlPure("https://api.example.com/v1"), "https://api.example.com/v1/chat/completions");
  assert.equal(customChatUrlPure("https://api.example.com/v1/chat/completions"), "https://api.example.com/v1/chat/completions");
  for (const bad of ["http://api.example.com/v1", "https://127.0.0.1/v1", "https://169.254.169.254/latest",
    "https://10.0.0.5/v1", "https://localhost/v1", "https://user:pass@api.example.com/v1", "not a url", ""])
    assert.equal(customChatUrlPure(bad), null, bad);
  assert.equal(isCustomProviderPure(PROVIDER), true);
  assert.equal(isCustomProviderPure("openai"), false);
  assert.match(customHttpErrorPure("Hostinger", 401, `bad ${KEY}`, KEY), /Hostinger refused this API key/);
  assert.ok(!customHttpErrorPure("Hostinger", 401, `bad ${KEY}`, KEY).includes(KEY));
  const checked = validateDiveStepBody({
    command: "open chrome", frame: "AAAA", model: "gpt-4o-mini", provider: PROVIDER,
    apiKey: KEY, customBaseUrl: CUSTOM.baseUrl, customName: "Hostinger",
  });
  assert.equal(checked.ok, true);
  assert.equal(checked.value.customBaseUrl, CUSTOM.baseUrl);
  assert.equal(checked.value.customName, "Hostinger");
  assert.equal(checked.value.provider, PROVIDER);
});
