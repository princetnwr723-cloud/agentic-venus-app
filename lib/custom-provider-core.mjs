// Custom ("Add custom") AI providers — pure rules, shared by the settings UI,
// keys-context, direct chat and the guard tests.
//
// A custom provider is any OpenAI-compatible endpoint the person adds
// themselves: a name they choose, the provider URL (base URL), their API key
// and the model id — e.g. a Hostinger-credits style gateway. It is stored as
// ONE entry in the existing sealed box (lib/sealed-keys-core.mjs), so it is
// encrypted on this device AND in Firebase and opens by itself on every
// device after the same login, exactly like a built-in provider key. The
// sealed entry name is "cx" + 14 hex chars (fits the sealed box's
// /^[a-z0-9]{2,20}$/ name rule); the sealed VALUE is the JSON below, so the
// key, URL and model are all ciphertext at rest, never plain text.
//
// In chats/model prefs the provider id is "custom:<entryName>", so every
// existing provider/model slot can carry a custom provider without a schema
// change, and several customs can sit side by side.

export const CUSTOM_ENTRY_RE = /^cx[0-9a-f]{14}$/;
export const CUSTOM_PROVIDER_RE = /^custom:cx[0-9a-f]{14}$/;

export const isCustomEntryName = (name) =>
  typeof name === "string" && CUSTOM_ENTRY_RE.test(name);
export const isCustomProviderId = (id) =>
  typeof id === "string" && CUSTOM_PROVIDER_RE.test(id);
export const customProviderId = (entryName) => `custom:${entryName}`;
export const entryNameFromProviderId = (id) =>
  isCustomProviderId(id) ? id.slice("custom:".length) : null;

/** A fresh sealed-entry name for a new custom provider. */
export function newCustomEntryName(suffix) {
  if (typeof suffix === "string" && /^[0-9a-f]{14}$/.test(suffix)) return `cx${suffix}`;
  let hex = "";
  try {
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(7));
    hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    while (hex.length < 14) hex += Math.floor(Math.random() * 16).toString(16);
  }
  return `cx${hex.slice(0, 14)}`;
}

const isLocalHost = (host) =>
  host === "localhost" || host === "127.0.0.1" || host === "::1" || host.endsWith(".local");

/**
 * Hosts a SERVER must never fetch for a user-supplied custom URL (SSRF):
 * loopback, private LAN, link-local/cloud-metadata and reserved ranges.
 * The person's own device may still call localhost directly (their own
 * machine, their own key) — this guard is for the postman/website server.
 */
export function isPrivateHost(hostname) {
  const h = String(hostname ?? "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!h) return true;
  if (isLocalHost(h) || h.endsWith(".internal") || h.endsWith(".home") || h.endsWith(".lan")) return true;
  if (h.includes(":")) {
    // IPv6: loopback, link-local fe80::/10, unique-local fc00::/7, unspecified
    return h === "::" || h === "::1" || /^fe[89ab]/.test(h) || /^f[cd]/.test(h) || h.startsWith("::ffff:");
  }
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false; // a normal DNS name
  const [a, b] = [Number(m[1]), Number(m[2])];
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 169 && b === 254) || // link-local + cloud metadata 169.254.169.254
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) || // CGNAT
    a >= 224 // multicast / reserved
  );
}

/**
 * Normalise what the person pasted as the provider URL into a base URL and
 * the chat-completions URL we actually POST to. OpenAI-compatible endpoints
 * are assumed; the /v1 segment is added only when it is missing:
 *   example.com                 -> https://example.com/v1/chat/completions
 *   https://example.com/api     -> https://example.com/api/v1/chat/completions
 *   https://example.com/v1      -> https://example.com/v1/chat/completions
 *   https://example.com/v1/chat/completions   (kept as pasted)
 *   http://localhost:11434/v1   (local stays http; remote http is upgraded)
 * Returns { ok:true, baseUrl, chatUrl } or { ok:false, error } with a plain
 * sentence for the screen — never a technical name.
 */
export function normalizeCustomUrl(input) {
  const raw = String(input ?? "").trim();
  if (!raw) return { ok: false, error: "Paste the provider URL first — for example https://api.example.com/v1" };
  if (/\s/.test(raw)) return { ok: false, error: "That provider URL has a space in it. Paste the whole address without spaces." };
  if (raw.length > 500) return { ok: false, error: "That provider URL is too long. Paste only the provider address, like https://api.example.com/v1" };

  let text = raw;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    const host = text.split("/")[0].split(":")[0].toLowerCase();
    text = `${isLocalHost(host) ? "http" : "https"}://${text}`;
  }
  let url;
  try { url = new URL(text); } catch {
    return { ok: false, error: "That provider URL does not look right. Paste it like https://api.example.com/v1" };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    return { ok: false, error: "The provider URL should start with https:// — paste the address your provider gave you." };
  if (url.username || url.password)
    return { ok: false, error: "That URL has a name or password inside it. Paste only the provider address and put the key in the API key box." };
  if (!url.hostname || (!url.hostname.includes(".") && !isLocalHost(url.hostname)))
    return { ok: false, error: "That provider URL does not look right. Paste it like https://api.example.com/v1" };
  // A remote key must never travel over plain http; localhost is the person's
  // own machine, so it may stay http.
  if (url.protocol === "http:" && !isLocalHost(url.hostname)) url.protocol = "https:";
  url.search = "";
  url.hash = "";

  let path = url.pathname.replace(/\/+$/, "");
  let chatPath;
  if (/\/chat\/completions$/i.test(path)) {
    chatPath = path;
    path = path.replace(/\/chat\/completions$/i, "");
  } else if (/\/v\d+([.-]\d+)?$/i.test(path)) {
    chatPath = `${path}/chat/completions`;
  } else {
    path = `${path}/v1`;
    chatPath = `${path}/chat/completions`;
  }
  url.pathname = path || "/";
  const baseUrl = url.toString().replace(/\/$/, "");
  url.pathname = chatPath;
  return { ok: true, baseUrl, chatUrl: url.toString() };
}

/** The chat-completions URL for an already-saved base URL (null if unusable). */
export function customChatUrl(baseUrl) {
  const n = normalizeCustomUrl(baseUrl);
  return n.ok ? n.chatUrl : null;
}

/**
 * Validate the Add-custom form. `keepKey` is the existing key when editing
 * and the key box was left blank (blank = keep the saved key, never wipe it).
 * Errors are plain sentences for the screen.
 */
export function validateCustomProviderInput(input, { keepKey = "" } = {}) {
  const name = String(input?.name ?? "").replace(/\s+/g, " ").trim();
  const model = String(input?.model ?? "").trim();
  const apiKey = String(input?.apiKey ?? "").trim() || String(keepKey ?? "").trim();
  if (!name) return { ok: false, field: "name", error: "Give this provider a name first — any name you like, for example Hostinger." };
  if (name.length > 40) return { ok: false, field: "name", error: "That name is a bit long. Keep it under 40 letters so it fits in the model list." };
  const url = normalizeCustomUrl(input?.baseUrl);
  if (!url.ok) return { ok: false, field: "baseUrl", error: url.error };
  if (!apiKey) return { ok: false, field: "apiKey", error: "Paste your API key for this provider." };
  if (apiKey.length < 4 || apiKey.length > 512 || /\s/.test(apiKey))
    return { ok: false, field: "apiKey", error: "That does not look like an API key. Paste only the key itself, with no spaces." };
  if (!model) return { ok: false, field: "model", error: "Type the model id your provider gave you — for example gpt-4o-mini." };
  if (model.length > 200 || /\s/.test(model))
    return { ok: false, field: "model", error: "That model id does not look right. Paste the exact model id, with no spaces." };
  return { ok: true, value: { name, baseUrl: url.baseUrl, model, apiKey } };
}

/** The sealed-box value for one custom provider (JSON; sealed before storage). */
export function serializeCustomProvider(value) {
  return JSON.stringify({
    v: 1,
    name: String(value.name),
    baseUrl: String(value.baseUrl),
    model: String(value.model),
    apiKey: String(value.apiKey),
  });
}

/**
 * Read one opened sealed entry back into a custom provider, or null when the
 * entry is not a usable custom provider (another provider's key, an old or
 * damaged value). A damaged custom entry must never break the other keys.
 */
export function parseCustomProvider(entryName, rawValue, updatedAt = 0) {
  if (!isCustomEntryName(entryName) || typeof rawValue !== "string") return null;
  let d;
  try { d = JSON.parse(rawValue); } catch { return null; }
  if (!d || typeof d !== "object") return null;
  const checked = validateCustomProviderInput(d);
  if (!checked.ok) return null;
  return {
    id: entryName,
    providerId: customProviderId(entryName),
    ...checked.value,
    updatedAt: typeof updatedAt === "number" && Number.isFinite(updatedAt) ? updatedAt : 0,
  };
}

/** Every custom provider inside an opened sealed box, oldest first. */
export function customProvidersFromOpened(opened) {
  const out = [];
  for (const [name, entry] of Object.entries(opened ?? {})) {
    const p = parseCustomProvider(name, entry?.value, entry?.updatedAt);
    if (p) out.push(p);
  }
  return out.sort((a, b) => a.updatedAt - b.updatedAt || a.name.localeCompare(b.name));
}

/**
 * Plain-English failure for a custom endpoint, by HTTP status. The provider
 * is called by the name the person chose; no technical names on screen and
 * the key is never echoed (a provider detail that contains it is dropped).
 */
export function customHttpError(name, status, detail = "", apiKey = "") {
  const label = String(name ?? "").trim() || "Your custom provider";
  let d = String(detail ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  if (apiKey && d.includes(apiKey)) d = "";
  if (/sk-[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{8,}/.test(d)) d = "";
  if (status === 401 || status === 403)
    return `${label} refused this API key. Check the key in Settings → API providers → ${label}, then try again.`;
  if (status === 404)
    return `${label} could not find that model or address. Check the model id and provider URL in Settings → API providers → ${label}, then try again.`;
  if (status === 429) return `${label} is limiting requests right now. Wait a minute and try again.`;
  if (status === 402) return `Your ${label} account has no credit left. Add credit with the provider, or pick another model.`;
  if (status >= 500) return `${label} is having trouble right now. Please try again in a few minutes.`;
  return d ? `${label} could not answer: ${d}` : `${label} could not answer. Check its URL, key and model id in Settings, then try again.`;
}

/** The address itself could not be reached (wrong URL, DNS, CORS, offline). */
export function customUnreachableError(name) {
  const label = String(name ?? "").trim() || "Your custom provider";
  return `Could not reach ${label} at that provider URL. Check the URL in Settings → API providers → ${label} and your connection, then try again.`;
}
