import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  isRealProviderKey, listModelsDirect, parseServerModelIds,
} from "../../lib/model-catalog-client.ts";
import {
  normalizeConnectorTools, normalizeConnectorsPage, normalizeConnectorsState,
} from "../../lib/connectors-shape.ts";
import {
  composioFieldPath, composioRisk, composioSearch, composioSlugOk, composioToolkit,
} from "../../postman/worker.mjs";

const read = (p) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");
const FAKE_KEY = "test-key-not-real";

// Mocked fetch: records calls, replies with queued JSON bodies. No real key,
// no network — the app bug was shape/routing, not the providers.
function mockFetch(bodies, { ok = true, status = 200 } = {}) {
  const calls = [];
  const queue = [...bodies];
  const impl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const body = queue.length > 1 ? queue.shift() : queue[0];
    return { ok, status, json: async () => body };
  };
  return { impl, calls };
}

test("gemini: direct list filters embedding-only, strips models/, dedupes, key in header not URL", async () => {
  const { impl, calls } = mockFetch([{
    models: [
      { name: "models/gemini-2.5-flash", displayName: "Gemini 2.5 Flash", supportedGenerationMethods: ["generateContent", "countTokens"] },
      { name: "models/gemini-2.5-pro", supportedGenerationMethods: ["generateContent"] },
      { name: "models/text-embedding-004", supportedGenerationMethods: ["embedContent"] },
      { name: "models/gemini-2.5-flash", supportedGenerationMethods: ["generateContent"] },
      { name: "", supportedGenerationMethods: ["generateContent"] },
      { supportedGenerationMethods: ["generateContent"] },
    ],
  }]);
  const models = await listModelsDirect("gemini", FAKE_KEY, impl);
  assert.deepEqual(models.map((m) => m.id), ["gemini-2.5-flash", "gemini-2.5-pro"]);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models\?/);
  assert.equal(calls[0].init.headers["x-goog-api-key"], FAKE_KEY);
  assert.ok(!calls[0].url.includes(FAKE_KEY), "key must not be in the URL");
});

test("gemini: follows nextPageToken", async () => {
  const { impl, calls } = mockFetch([
    { models: [{ name: "models/gemini-2.5-flash", supportedGenerationMethods: ["generateContent"] }], nextPageToken: "page2" },
    { models: [{ name: "models/gemini-2.0-flash", supportedGenerationMethods: ["generateContent"] }] },
  ]);
  const models = await listModelsDirect("gemini", FAKE_KEY, impl);
  assert.deepEqual(models.map((m) => m.id), ["gemini-2.5-flash", "gemini-2.0-flash"]);
  assert.equal(calls.length, 2);
  assert.match(calls[1].url, /pageToken=page2/);
});

test("openai-compatible: Bearer list, dedupe, junk rows dropped", async () => {
  const { impl, calls } = mockFetch([{
    data: [{ id: "gpt-5" }, { id: "gpt-5" }, { id: "gpt-5-mini", name: "GPT-5 mini" }, { id: "" }, { nope: true }, "junk"],
  }]);
  const models = await listModelsDirect("openai", FAKE_KEY, impl);
  assert.deepEqual(models.map((m) => m.id), ["gpt-5", "gpt-5-mini"]);
  assert.equal(calls[0].url, "https://api.openai.com/v1/models");
  assert.equal(calls[0].init.headers.Authorization, `Bearer ${FAKE_KEY}`);
});

test("anthropic: direct-browser headers and pagination", async () => {
  const { impl, calls } = mockFetch([
    { data: [{ id: "claude-sonnet-5", display_name: "Claude Sonnet 5" }], has_more: true, last_id: "claude-sonnet-5" },
    { data: [{ id: "claude-haiku-4-5-20251001" }], has_more: false, last_id: "claude-haiku-4-5-20251001" },
  ]);
  const models = await listModelsDirect("anthropic", FAKE_KEY, impl);
  assert.deepEqual(models.map((m) => m.id), ["claude-sonnet-5", "claude-haiku-4-5-20251001"]);
  assert.equal(calls[0].init.headers["x-api-key"], FAKE_KEY);
  assert.equal(calls[0].init.headers["anthropic-version"], "2023-06-01");
  assert.equal(calls[0].init.headers["anthropic-dangerous-direct-browser-access"], "true");
  assert.match(calls[1].url, /after_id=claude-sonnet-5/);
});

test("cohere: only chat-endpoint models", async () => {
  const { impl } = mockFetch([{
    models: [
      { name: "command-r-plus", endpoints: ["chat"] },
      { name: "embed-english-v3.0", endpoints: ["embed"] },
      { name: "command-r", endpoints: [] },
    ],
  }]);
  const models = await listModelsDirect("cohere", FAKE_KEY, impl);
  assert.deepEqual(models.map((m) => m.id), ["command-r-plus", "command-r"]);
});

test("vault placeholder is never used directly (website keeps /api/models)", async () => {
  const { impl, calls } = mockFetch([{ models: [] }]);
  assert.equal(isRealProviderKey("vault:provider.gemini#1234"), false);
  assert.equal(isRealProviderKey(""), false);
  assert.equal(isRealProviderKey(undefined), false);
  assert.equal(isRealProviderKey(FAKE_KEY), true);
  assert.equal(await listModelsDirect("gemini", "vault:provider.gemini#1234", impl), null);
  assert.equal(await listModelsDirect("perplexity", FAKE_KEY, impl), null);
  assert.equal(calls.length, 0, "no provider call for placeholders / no-listing providers");
});

test("bad shapes and HTTP failures throw a generic error without the key", async () => {
  const empty = mockFetch([{}]); // bundled-app fallback page shape
  await assert.rejects(() => listModelsDirect("gemini", FAKE_KEY, empty.impl), /shape not recognised/);
  const denied = mockFetch([{ error: { message: "bad key " + FAKE_KEY } }], { ok: false, status: 401 });
  await assert.rejects(
    () => listModelsDirect("openai", FAKE_KEY, denied.impl),
    (e) => !e.message.includes(FAKE_KEY) && /401/.test(e.message),
  );
});

test("parseServerModelIds validates the /api/models shape", () => {
  assert.equal(parseServerModelIds({}), null);
  assert.equal(parseServerModelIds({ models: null }), null);
  assert.equal(parseServerModelIds(null), null);
  assert.deepEqual(
    parseServerModelIds({ models: [{ id: "a" }, { id: "a" }, { id: "" }, { nope: 1 }, "b"] }),
    ["a", "b"],
  );
});

test("connectors state: {} (fallback page) opens as not-configured, never crashes", () => {
  for (const junk of [{}, null, undefined, "html", 42, []]) {
    const st = normalizeConnectorsState(junk);
    assert.equal(st.configured, false);
    assert.deepEqual(st.connected, []);
    assert.deepEqual(st.apps, []);
    assert.deepEqual(st.universal, []);
  }
  const st = normalizeConnectorsState({
    configured: true,
    connected: ["gmail", 123, "gmail", ""],
    waiting: "nope",
    universal: ["gmail"],
    chat: null,
    auto: ["gmail"],
    apps: [
      { slug: "gmail", name: "Gmail", logo: "x", description: "", toolsCount: 12, categories: ["Email"], managed: true, noAuth: false },
      { slug: "" }, { nope: true }, "junk",
    ],
  });
  assert.equal(st.configured, true);
  assert.deepEqual(st.connected, ["gmail"]);
  assert.deepEqual(st.waiting, []);
  assert.deepEqual(st.chat, []);
  assert.equal(st.apps.length, 1);
  assert.equal(st.apps[0].name, "Gmail");
  // configured:false with arrays (postman without the secret) stays false
  assert.equal(normalizeConnectorsState({ configured: false, connected: [], apps: [] }).configured, false);
});

test("connectors page/tools: junk shapes become empty, valid shapes survive", () => {
  assert.deepEqual(normalizeConnectorsPage({}), { items: [], total: 0, page: 1, pages: 1, categories: [] });
  const page = normalizeConnectorsPage({
    items: [{ slug: "slack", name: "Slack", categories: ["Chat", 7] }],
    total: "9", page: 2, pages: 3,
    categories: [{ name: "Chat", count: 4 }, { count: 1 }, "junk"],
  });
  assert.equal(page.items[0].slug, "slack");
  assert.deepEqual(page.items[0].categories, ["Chat"]);
  assert.equal(page.total, 9);
  assert.deepEqual(page.categories, [{ name: "Chat", count: 4 }]);

  assert.deepEqual(normalizeConnectorTools({}), []);
  assert.deepEqual(normalizeConnectorTools(null), []);
  const tools = normalizeConnectorTools({
    tools: [
      { slug: "GMAIL_SEND_EMAIL", name: "Send", risk: "write" },
      { slug: "GMAIL_LIST", name: "List", risk: "read" },
      { slug: "GMAIL_X", name: "X", risk: "weird" },
      { name: "no slug" },
    ],
  });
  assert.deepEqual(tools.map((t) => [t.slug, t.risk]), [
    ["GMAIL_SEND_EMAIL", "write"], ["GMAIL_LIST", "read"], ["GMAIL_X", "write"],
  ]);
});

test("postman composio helpers: slug, toolkit, search, risk, nested field path", () => {
  assert.equal(composioSlugOk("google_sheets"), true);
  assert.equal(composioSlugOk("Bad Slug!"), false);
  assert.equal(composioSlugOk(""), false);
  const tk = composioToolkit({
    slug: "gmail", name: "Gmail", no_auth: false,
    composio_managed_auth_schemes: ["OAUTH2"], auth_schemes: ["OAUTH2"],
    meta: { logo: "logo", description: " Mail ", tools_count: 30, categories: [{ name: "Email" }] },
  });
  assert.equal(tk.managed, true);
  assert.deepEqual(tk.categories, ["Email"]);
  assert.equal(composioToolkit({ slug: "!!" }), null);

  const all = [
    { slug: "gmail", name: "Gmail", description: "mail", categories: ["Email"] },
    { slug: "slack", name: "Slack", description: "chat", categories: ["Chat"] },
  ];
  const page = composioSearch(all, { q: "gm", page: 1, size: 36 });
  assert.deepEqual(page.items.map((t) => t.slug), ["gmail"]);
  assert.equal(page.total, 1);

  assert.equal(composioRisk("GMAIL_LIST_MESSAGES", "gmail", []), "read");
  assert.equal(composioRisk("GMAIL_SEND_EMAIL", "gmail", []), "write");
  assert.equal(composioFieldPath("composio:gmail"), "connectors.`composio:gmail`");
  assert.equal(composioFieldPath("auto:composio:gmail"), "connectors.`auto:composio:gmail`");
});

test("wiring: picker lists directly, hub routes via postman in app, heading clears menu button", () => {
  const picker = read("components/dashboard/ModelPicker.tsx");
  assert.match(picker, /listModelsDirect\(activeProvider, key\)/);
  assert.match(picker, /isRealProviderKey\(key\)/);
  assert.match(picker, /parseServerModelIds\(data\)/);
  assert.match(read("lib/providers.ts"), /"gemini-2\.5-flash", "gemini-2\.5-pro", "gemini-2\.0-flash"/);

  const hub = read("components/connectors/ComposioHub.tsx");
  assert.match(hub, /isNativeShell\(\)/);
  assert.match(hub, /composioFetch\(payload, token\)/);
  assert.match(hub, /normalizeConnectorsState\(/);
  assert.match(hub, /normalizeConnectorsPage\(/);
  assert.match(hub, /normalizeConnectorTools\(/);

  const worker = read("postman/worker.mjs");
  assert.match(worker, /url\.pathname === "\/composio"/);
  assert.match(worker, /COMPOSIO_API_KEY/);
  assert.match(worker, /\/connectors\?connected=/);
  assert.match(worker, /configured: isConfigured/);

  assert.match(read("app/dashboard/page.tsx"), /cx-top cx-top-menu/);
  assert.match(read("app/globals.css"), /@media \(max-width: 767px\) \{ \.cx-top-menu \{ padding-left: 64px; \} \}/);
});
