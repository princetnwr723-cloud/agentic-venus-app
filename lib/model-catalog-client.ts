// Client-side model listing for the bundled app.
//
// The Android/desktop app is a static UI with NO Next server inside, so
// fetch("/api/models") returns the fallback page (HTTP 200, no model list).
// In the app the user's real key is already on the device (sealed keys are
// opened locally, see lib/keys-context.tsx), so the picker can ask the
// provider directly with that key. The key only ever goes to its own
// provider, exactly like a chat call.
//
// A "vault:..." placeholder is NOT a real key (website profile): direct
// listing refuses it and the caller keeps using /api/models, where the
// server resolves the placeholder. Never send a placeholder to a provider.
//
// Pure-ish and testable: pass a fetch implementation to unit-test with
// mocked responses. No secrets are logged or put in error messages.

import type { ProviderId } from "./providers.ts";

export type ClientModelInfo = { id: string; label?: string };

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const REQUEST_TIMEOUT_MS = 15_000;
const MAX_MODELS = 2_000;

/** True only for a key that can be used directly against the provider. */
export function isRealProviderKey(key: unknown): key is string {
  if (typeof key !== "string") return false;
  const k = key.trim();
  if (!k || k === "undefined" || k === "null") return false;
  // Website vault placeholder, desktop local-computer marker and the managed
  // computer marker are references, not provider keys.
  if (k.startsWith("vault:") || k.startsWith("venus-local:") || k.startsWith("venus-managed")) return false;
  return true;
}

function uniqueModels(models: ClientModelInfo[]): ClientModelInfo[] {
  const seen = new Set<string>();
  const out: ClientModelInfo[] = [];
  for (const m of models) {
    const id = String(m?.id || "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, ...(m.label ? { label: m.label } : {}) });
    if (out.length >= MAX_MODELS) break;
  }
  return out;
}

const asRecord = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

async function getJson(fetchImpl: FetchLike, url: string, headers: Record<string, string>): Promise<Record<string, unknown>> {
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS) : null;
  try {
    const res = await fetchImpl(url, {
      method: "GET",
      headers: { Accept: "application/json", ...headers },
      ...(controller ? { signal: controller.signal } : {}),
    });
    const data = asRecord(await res.json().catch(() => ({})));
    if (!res.ok) {
      // Deliberately generic: provider error text is never shown in the UI.
      throw new Error(`model list request failed (${res.status})`);
    }
    return data;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/* ------------------------------------------------------------------ normalizers (pure, tested) */

/** Gemini models.list page -> chat-capable models only (embedding-only filtered out). */
export function normalizeGeminiModels(data: unknown): ClientModelInfo[] {
  const rows = asRecord(data).models;
  if (!Array.isArray(rows)) throw new Error("model list shape not recognised");
  const out: ClientModelInfo[] = [];
  for (const item of rows) {
    const m = asRecord(item);
    const name = typeof m.name === "string" ? m.name.trim() : "";
    if (!name) continue;
    const methods = m.supportedGenerationMethods;
    if (Array.isArray(methods) && !methods.includes("generateContent")) continue;
    out.push({
      id: name.replace(/^models\//, "").trim(),
      ...(typeof m.displayName === "string" && m.displayName.trim() ? { label: m.displayName.trim() } : {}),
    });
  }
  return uniqueModels(out);
}

/** OpenAI-compatible /models page (also Anthropic, which uses the same data[] shape). */
export function normalizeOpenAiModels(data: unknown): ClientModelInfo[] {
  const rows = asRecord(data).data;
  if (!Array.isArray(rows)) throw new Error("model list shape not recognised");
  const out: ClientModelInfo[] = [];
  for (const item of rows) {
    const m = asRecord(item);
    const id = typeof m.id === "string" ? m.id.trim() : "";
    if (!id) continue;
    const label =
      typeof m.name === "string" && m.name.trim() ? m.name.trim()
      : typeof m.display_name === "string" && m.display_name.trim() ? m.display_name.trim()
      : undefined;
    out.push({ id, ...(label ? { label } : {}) });
  }
  return uniqueModels(out);
}

/** Cohere models page -> chat-capable models only. */
export function normalizeCohereModels(data: unknown): ClientModelInfo[] {
  const rows = asRecord(data).models;
  if (!Array.isArray(rows)) throw new Error("model list shape not recognised");
  const out: ClientModelInfo[] = [];
  for (const item of rows) {
    const m = asRecord(item);
    const name = typeof m.name === "string" ? m.name.trim() : "";
    if (!name) continue;
    const endpoints = m.endpoints;
    if (Array.isArray(endpoints) && endpoints.length > 0 && !endpoints.includes("chat")) continue;
    out.push({ id: name });
  }
  return uniqueModels(out);
}

/**
 * Validate an /api/models response (website path). Returns the model ids,
 * or null when the shape is not a real model list — e.g. the bundled app's
 * fallback page, which parses as {} and must never be trusted as "no models".
 * An explicit { models: null } (server: no listing, use fallback) also
 * returns null; the caller tells the two apart only for its note text.
 */
export function parseServerModelIds(data: unknown): string[] | null {
  const models = asRecord(data).models;
  if (!Array.isArray(models)) return null;
  const ids: string[] = [];
  for (const item of models) {
    const id =
      typeof item === "string" ? item.trim()
      : typeof asRecord(item).id === "string" ? String(asRecord(item).id).trim()
      : "";
    if (id && !ids.includes(id)) ids.push(id);
    if (ids.length >= MAX_MODELS) break;
  }
  return ids.length ? ids : null;
}

/* ------------------------------------------------------------------ direct listing */

// Same endpoints as lib/model-catalog-server.ts (server path). Keep in sync.
const OPENAI_COMPATIBLE_MODELS_URL: Partial<Record<ProviderId, string>> = {
  openai: "https://api.openai.com/v1/models",
  grok: "https://api.x.ai/v1/models",
  openrouter: "https://openrouter.ai/api/v1/models",
  mistral: "https://api.mistral.ai/v1/models",
  groq: "https://api.groq.com/openai/v1/models",
  deepseek: "https://api.deepseek.com/models",
  apinex: "https://apinex.bond/v1/models",
  opencode: "https://opencode.ai/zen/v1/models",
};

// OpenCode Zen serves these families on other APIs, so a chat call to them fails.
const OPENCODE_NOT_CHAT = /^(gpt-|claude-|gemini-|grok-|muse-|jev-|qwen3\.[567]-|qwen3\.8-flash)/;

async function listGemini(apiKey: string, fetchImpl: FetchLike): Promise<ClientModelInfo[]> {
  const all: ClientModelInfo[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < 20; page++) {
    const url = new URL("https://generativelanguage.googleapis.com/v1beta/models");
    url.searchParams.set("pageSize", "1000");
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    // Header, not ?key=, so the key never lands in a URL/log.
    const data = await getJson(fetchImpl, url.toString(), { "x-goog-api-key": apiKey });
    all.push(...normalizeGeminiModels(data));
    pageToken = typeof data.nextPageToken === "string" && data.nextPageToken ? data.nextPageToken : undefined;
    if (!pageToken || all.length >= MAX_MODELS) break;
  }
  return uniqueModels(all);
}

async function listAnthropic(apiKey: string, fetchImpl: FetchLike): Promise<ClientModelInfo[]> {
  const all: ClientModelInfo[] = [];
  let afterId: string | undefined;
  for (let page = 0; page < 20; page++) {
    const url = new URL("https://api.anthropic.com/v1/models");
    url.searchParams.set("limit", "100");
    if (afterId) url.searchParams.set("after_id", afterId);
    const data = await getJson(fetchImpl, url.toString(), {
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      // Required by Anthropic for direct browser/WebView calls with a user key.
      "anthropic-dangerous-direct-browser-access": "true",
    });
    all.push(...normalizeOpenAiModels(data));
    if (!data.has_more || typeof data.last_id !== "string" || !data.last_id) break;
    afterId = data.last_id;
    if (all.length >= MAX_MODELS) break;
  }
  return uniqueModels(all);
}

async function listCohere(apiKey: string, fetchImpl: FetchLike): Promise<ClientModelInfo[]> {
  const all: ClientModelInfo[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < 20; page++) {
    const url = new URL("https://api.cohere.com/v1/models");
    url.searchParams.set("page_size", "100");
    if (pageToken) url.searchParams.set("page_token", pageToken);
    const data = await getJson(fetchImpl, url.toString(), { Authorization: `Bearer ${apiKey}` });
    all.push(...normalizeCohereModels(data));
    pageToken = typeof data.next_page_token === "string" && data.next_page_token ? data.next_page_token : undefined;
    if (!pageToken || all.length >= MAX_MODELS) break;
  }
  return uniqueModels(all);
}

/**
 * List this key's models straight from the provider.
 * Returns null when direct listing does not apply (vault placeholder, or a
 * provider with no listing endpoint) — the caller then uses /api/models or
 * the built-in fallback list. Throws on a failed/unrecognised response so
 * the caller can show a short friendly note and keep the fallback list.
 * Provider order is preserved; duplicates are removed.
 */
export async function listModelsDirect(
  provider: ProviderId,
  apiKey: unknown,
  fetchImpl: FetchLike = (input, init) => fetch(input, init),
): Promise<ClientModelInfo[] | null> {
  if (!isRealProviderKey(apiKey)) return null;
  const key = apiKey.trim();

  switch (provider) {
    case "gemini":
      return listGemini(key, fetchImpl);
    case "anthropic":
      return listAnthropic(key, fetchImpl);
    case "cohere":
      return listCohere(key, fetchImpl);
    case "chatgpt": {
      // A real ChatGPT-plan access token (vault placeholder already refused
      // above): keep the models marked visible, id to send is the slug.
      const data = await getJson(fetchImpl, "https://api.openai.com/v1/models", { Authorization: `Bearer ${key}` });
      const rows = Array.isArray(data.data) ? data.data : null;
      if (!rows) throw new Error("model list shape not recognised");
      const listed = rows
        .map((item) => asRecord(item))
        .filter((m) => m.visibility === "list" && typeof (m.slug ?? m.id) === "string")
        .map((m) => ({ id: String(m.slug ?? m.id).trim() }));
      return listed.length ? uniqueModels(listed) : null;
    }
    case "perplexity":
    case "claudeplan":
    case "chatgptplan":
      return null; // no reliable listing endpoint; built-in list is used
    default: {
      const url = OPENAI_COMPATIBLE_MODELS_URL[provider];
      if (!url) return null;
      const data = await getJson(fetchImpl, url, { Authorization: `Bearer ${key}` });
      const models = normalizeOpenAiModels(data);
      return provider === "opencode" ? models.filter((m) => !OPENCODE_NOT_CHAT.test(m.id)) : models;
    }
  }
}
