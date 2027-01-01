"use client";
// Direct chat for the bundled app (Android): there is no /api server inside
// the app, so the phone talks to the AI provider itself with the USER's own
// key (sealed on device + Firebase, opened by keys-context). No house key,
// no postman in chat, the key is never logged and never put in an error.
// Desktop/web keep the old /api/chat path; this is only the native path.
// Endpoints mirror lib/ai-providers-server.ts (the server chat code).
import type { ProviderId } from "./providers.ts";
import { providerMeta } from "./providers.ts";
import { opencodeFreeChat } from "./opencode-free.ts";
import {
  customChatUrl, customHttpError, customUnreachableError, isCustomProviderId,
} from "./custom-provider-core.mjs";

/** A person's own "Add custom" endpoint (OpenAI-compatible). The name is the
 *  one they chose; it is what errors call the provider, never a technical id. */
export type DirectCustom = { name: string; baseUrl: string };

export type DirectImage = { mediaType: string; data: string };
export type DirectMsg = { role: "system" | "user" | "assistant"; content: string; image?: DirectImage };
export type DirectRequest = { url: string; headers: Record<string, string>; body: Record<string, unknown> };
type FetchImpl = (url: string, init: RequestInit) => Promise<Response>;

const OPENAI_COMPATIBLE_URLS: Partial<Record<ProviderId, string>> = {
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

/** Providers with no direct key call from the phone (plan engines run on a computer). */
export const DIRECT_PLAN_PROVIDERS: ProviderId[] = ["chatgpt", "claudeplan", "chatgptplan"];

const MAX_TOKENS = 8192;

// Old chats carry their whole life in every request: months of messages,
// tool results and error cards. Sent whole, the provider call gets so big
// it fails (503) or crawls, while a new chat answers at once (Prince,
// 29 Dec: "new chats me ai work kr raha hai old me nahi"). The model only
// needs the recent conversation: keep the newest messages inside a budget,
// shrink any single giant message, merge same-role neighbours (Gemini
// rejects some alternating-role breaks), drop empties, and never start
// with an assistant turn. The chat on screen keeps everything; only what
// is SENT is bounded.
const HISTORY_BUDGET_CHARS = 90_000;
const SINGLE_MESSAGE_CHARS = 12_000;

function shrink(content: string): string {
  const c = String(content ?? "");
  if (c.length <= SINGLE_MESSAGE_CHARS) return c;
  const head = Math.floor(SINGLE_MESSAGE_CHARS * 0.7);
  const tail = SINGLE_MESSAGE_CHARS - head;
  return `${c.slice(0, head)}\n…(middle trimmed)…\n${c.slice(-tail)}`;
}

export function boundHistory(messages: DirectMsg[]): DirectMsg[] {
  const cleaned: DirectMsg[] = [];
  for (const m of messages) {
    const content = shrink(m.content);
    if (!content.trim() && !m.image) continue;
    const prev = cleaned[cleaned.length - 1];
    if (prev && prev.role === m.role && !prev.image && !m.image) prev.content = shrink(`${prev.content}\n\n${content}`);
    else cleaned.push({ ...m, content });
  }
  // Keep the newest messages inside the budget (always keep the last one).
  let total = 0;
  let start = cleaned.length;
  for (let i = cleaned.length - 1; i >= 0; i--) {
    total += cleaned[i].content.length;
    if (total > HISTORY_BUDGET_CHARS && i < cleaned.length - 1) break;
    start = i;
  }
  const kept = cleaned.slice(start);
  if (kept.length && kept[0].role === "assistant")
    kept.unshift({ role: "user", content: "(Earlier conversation trimmed. Continue from the recent messages below.)" });
  return kept;
}

function openAIStyleContent(m: DirectMsg) {
  if (!m.image) return m.content;
  return [
    { type: "text", text: m.content },
    { type: "image_url", image_url: { url: `data:${m.image.mediaType};base64,${m.image.data}` } },
  ];
}

/** Pure request mapping (tested with mock fetch). Throws plain English only. */
export function buildDirectRequest(
  provider: ProviderId, apiKey: string, model: string, messages: DirectMsg[], stream = false,
  custom?: DirectCustom, opts?: { jsonMode?: boolean },
): DirectRequest {
  const key = String(apiKey ?? "").trim();
  if (!key) throw new Error("No API key saved for this chat's model. Add your key in Settings, then try again.");
  if (key.startsWith("vault:"))
    throw new Error("This key is saved on your website profile and cannot open in the app yet. Save the same key once in Settings here and it will open automatically on every device.");
  if (!model?.trim()) throw new Error("No model is chosen for this chat. Pick a model, then try again.");
  if (DIRECT_PLAN_PROVIDERS.includes(provider))
    throw new Error(`${providerMeta(provider).label} runs on a computer, not directly in the phone app. Add an API key in Settings to chat here, or open AgenticVenus on a computer for your plan.`);

  const system = messages.filter((m) => m.role === "system").map((m) => m.content).filter(Boolean).join("\n\n");
  const rest = boundHistory(messages.filter((m) => m.role !== "system")); // sanitised + bounded: a giant old chat must answer like a new one

  if (provider === "anthropic") {
    return {
      url: "https://api.anthropic.com/v1/messages",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": key,
        "anthropic-version": "2023-06-01",
        // Required by Anthropic for browser/WebView calls with a user key.
        "anthropic-dangerous-direct-browser-access": "true",
      },
      body: {
        model, max_tokens: MAX_TOKENS, ...(system ? { system } : {}), ...(stream ? { stream: true } : {}),
        messages: rest.map((m) => ({
          role: m.role,
          content: m.image
            ? [
                { type: "image", source: { type: "base64", media_type: m.image.mediaType, data: m.image.data } },
                { type: "text", text: m.content },
              ]
            : m.content,
        })),
      },
    };
  }
  if (provider === "gemini") {
    const verb = stream ? "streamGenerateContent?alt=sse" : "generateContent";
    return {
      url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:${verb}`,
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: {
        contents: rest.map((m) => ({
          role: m.role === "assistant" ? "model" : "user",
          parts: m.image
            ? [{ inline_data: { mime_type: m.image.mediaType, data: m.image.data } }, { text: m.content }]
            : [{ text: m.content }],
        })),
        generationConfig: {
          maxOutputTokens: MAX_TOKENS,
          // Venus Harness speaks one JSON object per turn; asking Gemini
          // for JSON directly stops prose replies burning harness steps.
          ...(opts?.jsonMode ? { responseMimeType: "application/json" } : {}),
        },
        ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      },
    };
  }
  if (provider === "cohere") {
    return {
      url: "https://api.cohere.com/v2/chat",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: {
        model, ...(stream ? { stream: true } : {}),
        messages: [...(system ? [{ role: "system" as const, content: system }] : []), ...rest].map((m) => ({ role: m.role, content: openAIStyleContent(m) })),
      },
    };
  }
  // Custom provider: the person's own OpenAI-compatible endpoint. The URL was
  // normalised when saved (/v1 added if missing); normalise again here so a
  // value saved by an older build still lands on …/chat/completions.
  if (isCustomProviderId(provider)) {
    const url = custom ? customChatUrl(custom.baseUrl) : null;
    if (!url)
      throw new Error("This chat's custom provider is no longer saved. Add it again in Settings → API providers → Add custom, or pick another model.");
    return {
      url,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: {
        model, ...(stream ? { stream: true } : {}),
        messages: [...(system ? [{ role: "system" as const, content: system }] : []), ...rest].map((m) => ({ role: m.role, content: openAIStyleContent(m) })),
      },
    };
  }
  const url = OPENAI_COMPATIBLE_URLS[provider];
  if (!url) throw new Error(`${providerMeta(provider).label} cannot be called directly from the app yet. Pick another provider in Settings.`);
  return {
    url,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: {
      model, ...(stream ? { stream: true } : {}),
      ...(opts?.jsonMode && provider === "openai" ? { response_format: { type: "json_object" } } : {}),
      messages: [...(system ? [{ role: "system" as const, content: system }] : []), ...rest].map((m) => ({ role: m.role, content: openAIStyleContent(m) })),
    },
  };
}

/** Pure response mapping for a non-streaming reply. */
export function parseDirectReply(provider: ProviderId, data: unknown): string {
  const d = (data ?? {}) as Record<string, any>;
  if (provider === "anthropic")
    return (Array.isArray(d.content) ? d.content : []).map((b: any) => (b?.type === "text" ? String(b.text ?? "") : "")).join("");
  if (provider === "gemini")
    return (d.candidates?.[0]?.content?.parts ?? []).map((p: any) => String(p?.text ?? "")).join("");
  if (provider === "cohere") {
    const parts = d.message?.content;
    return Array.isArray(parts) ? parts.map((p: any) => String(p?.text ?? "")).join("") : "";
  }
  const c = d.choices?.[0]?.message?.content;
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.map((p: any) => String(p?.text ?? "")).join("");
  return "";
}

/** Pure SSE line mapping: one `data:` line (or bare JSON) -> text delta, "" for keep-alives/[DONE]. */
export function parseDirectStreamLine(provider: ProviderId, line: string): string {
  const t = String(line ?? "").trim();
  const payload = t.startsWith("data:") ? t.slice(5).trim() : t;
  if (!payload || payload === "[DONE]") return "";
  let j: any;
  try { j = JSON.parse(payload); } catch { return ""; }
  if (provider === "anthropic")
    return j?.type === "content_block_delta" && j?.delta?.type === "text_delta" ? String(j.delta.text ?? "") : "";
  if (provider === "gemini")
    return (j?.candidates?.[0]?.content?.parts ?? []).map((p: any) => String(p?.text ?? "")).join("");
  if (provider === "cohere") {
    // v2 stream: {type:"content-delta", delta:{message:{content:{text}}}}
    const text = j?.delta?.message?.content?.text;
    return typeof text === "string" ? text : "";
  }
  const c = j?.choices?.[0]?.delta?.content;
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.map((p: any) => String(p?.text ?? "")).join("");
  return "";
}

function providerMessage(data: unknown): string {
  const d = (data ?? {}) as Record<string, any>;
  const m = d?.error?.message ?? d?.message ?? (typeof d?.error === "string" ? d.error : "");
  return typeof m === "string" ? m.replace(/\s+/g, " ").trim().slice(0, 200) : "";
}

/** Plain-English provider failure. The key is stripped even if a provider echoes it. */
export function directError(provider: ProviderId, status: number, data: unknown, apiKey = "", custom?: DirectCustom): Error {
  if (isCustomProviderId(provider))
    return new Error(customHttpError(custom?.name ?? "Your custom provider", status, providerMessage(data), apiKey));
  const label = providerMeta(provider).label;
  let detail = providerMessage(data);
  if (apiKey) detail = detail.split(apiKey).join("•••");
  if (/sk-[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{8,}|xai-[A-Za-z0-9_-]{8,}|gsk_[A-Za-z0-9_-]{8,}|pplx-[A-Za-z0-9_-]{8,}/.test(detail)) detail = "";
  if (status === 401 || status === 403)
    return new Error(`${label} refused this API key. Check the key in Settings (it may be wrong, revoked, or without access), then try again.`);
  if (status === 404)
    return new Error(`${label} could not find that model. Pick another model for this chat, then try again.`);
  if (status === 429)
    return new Error(`${label} is limiting requests right now. Wait a minute and try again.`);
  if (status === 402)
    return new Error(`Your ${label} account has no credit left. Add credit with the provider, or pick another provider in Settings.`);
  if (status >= 500)
    return new Error(`${label} is having trouble right now. Please try again in a few minutes.`);
  return new Error(detail ? `${label} could not answer: ${detail}` : `${label} could not answer. Please try again.`);
}

async function send(req: DirectRequest, fetchImpl?: FetchImpl, signal?: AbortSignal, custom?: DirectCustom): Promise<Response> {
  const f = fetchImpl ?? fetch;
  try {
    return await f(req.url, { method: "POST", headers: req.headers, body: JSON.stringify(req.body), ...(signal ? { signal } : {}) });
  } catch (e) {
    if ((e as { name?: string })?.name === "AbortError") throw e;
    // For a custom endpoint this is usually a wrong provider URL (or the
    // provider does not allow browser calls) — say where to fix it, plainly.
    if (custom) throw new Error(customUnreachableError(custom.name));
    throw new Error("No internet connection reached the AI provider. Check your connection and try again.");
  }
}

export type DirectChatInput = {
  provider: ProviderId; apiKey: string; model: string; messages: DirectMsg[];
  /** Set when provider is a person's own "Add custom" endpoint. */
  custom?: DirectCustom;
  fetchImpl?: FetchImpl; signal?: AbortSignal; retryDelayMs?: number;
  /** Venus Harness: use exactly the chat model, never a backup model. */
  exactModel?: boolean;
  /** Long task (Venus Harness): keep retrying the SAME exact model through
   * a busy spell (503/429/network) instead of dying on the first one.
   * Prince, 31 Dec night: every long harness task ended with "Google
   * (Gemini) is having trouble" — exactModel had disabled the sibling
   * fallback AND the retry, so one 503 killed the whole task. */
  attempts?: number;
  onRetry?: (info: { attempt: number; delayMs: number; status?: number }) => void;
  /** Shrink the payload on later attempts (context compaction). */
  messagesForAttempt?: (attempt: number) => DirectMsg[];
  jsonMode?: boolean;
  timeoutMs?: number;
};

/**
 * Backup models on the SAME key, tried only when the chosen model is down,
 * limited or missing (29 Dec: gemini-3.5-flash answered 503 and the chat
 * showed an error for a plain "hlo" — one busy model must never kill a
 * reply when the same key has a working sibling). A refused key (401/403)
 * never falls back: that is the key, not the model.
 */
export function fallbackModels(provider: ProviderId, model: string): string[] {
  const m = String(model ?? "").trim();
  const out = [m];
  const add = (x: string) => { if (x && !out.includes(x)) out.push(x); };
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

type StatusError = Error & { status?: number; retryable?: boolean; retryAfterMs?: number };
function withStatus(e: Error, status: number, retryAfterMs?: number): StatusError {
  const err = e as StatusError;
  err.status = status;
  err.retryable = status === 404 || status === 429 || status >= 500;
  if (retryAfterMs && retryAfterMs > 0) err.retryAfterMs = Math.min(retryAfterMs, 90_000);
  return err;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) return sleep(ms).then(() => undefined);
  if (signal.aborted) return Promise.reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { signal.removeEventListener("abort", onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(t); reject(Object.assign(new Error("Aborted"), { name: "AbortError" })); };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
function retryAfterMsOf(res: Response): number | undefined {
  const raw = res.headers?.get?.("retry-after");
  if (!raw) return undefined;
  const secs = Number(raw);
  if (Number.isFinite(secs)) return secs * 1000;
  const when = Date.parse(raw);
  return Number.isFinite(when) ? Math.max(0, when - Date.now()) : undefined;
}

async function directChatOnce(input: DirectChatInput, model: string): Promise<string> {
  const req = buildDirectRequest(input.provider, input.apiKey, model, input.messages, false, input.custom, { jsonMode: input.jsonMode });
  // A hung provider call must not hang a long task forever: time it out
  // and let the retry loop try again. The person's own Stop still wins.
  let timedOut = false;
  let signal = input.signal;
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (input.timeoutMs) {
    const ctl = new AbortController();
    signal = ctl.signal;
    if (input.signal) {
      if (input.signal.aborted) ctl.abort();
      else input.signal.addEventListener("abort", () => ctl.abort(), { once: true });
    }
    timer = setTimeout(() => { timedOut = true; ctl.abort(); }, input.timeoutMs);
  }
  let res: Response;
  try {
    res = await send(req, input.fetchImpl, signal, input.custom);
  } catch (e) {
    if (timedOut && !input.signal?.aborted)
      throw withStatus(new Error(`${input.custom?.name ?? providerMeta(input.provider).label} is having trouble right now. Please try again in a few minutes.`), 504);
    throw e;
  } finally {
    if (timer) clearTimeout(timer);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw withStatus(directError(input.provider, res.status, data, input.apiKey, input.custom), res.status, retryAfterMsOf(res));
  const text = parseDirectReply(input.provider, data).trim();
  // An empty 200 (busy lite models do this) is a busy spell, not an answer:
  // retry/fall back instead of handing the harness a blank turn to burn.
  if (!text)
    throw withStatus(new Error(`${input.custom?.name ?? providerMeta(input.provider).label} is having trouble right now. Please try again in a few minutes.`), 502);
  return text;
}

/**
 * One direct call with the user's own key. A busy/limited/missing model is
 * retried once, then the same key's backup models are tried, so a plain
 * message still gets a reply. Returns the reply text.
 */
export async function directChat(input: DirectChatInput): Promise<string> {
  // OpenCode free: no key at all, the engine on this PC answers.
  if (input.provider === "opencodefree") return opencodeFreeChat(input.model, input.messages, {
    toolJson: Boolean(input.jsonMode), exactModel: input.exactModel,
    attempts: input.attempts, retryDelayMs: input.retryDelayMs,
    messagesForAttempt: input.messagesForAttempt, onRetry: input.onRetry, signal: input.signal,
  });
  const models = input.exactModel ? [input.model] : fallbackModels(input.provider, input.model);
  const maxAttempts = Math.max(2, input.attempts ?? 2);
  let lastErr: unknown;
  for (const model of models) {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        const messages = input.messagesForAttempt ? input.messagesForAttempt(attempt) : input.messages;
        return await directChatOnce({ ...input, messages }, model);
      } catch (e) {
        lastErr = e;
        const err = e as StatusError;
        if ((e as { name?: string })?.name === "AbortError") throw e;
        const network = /No internet connection|Could not reach/.test(err?.message ?? "");
        if (!err?.retryable && !network) throw e;
        // Long task: ride out the busy spell on the SAME exact model with
        // backoff (2s, 4s, 8s … capped, Retry-After honoured). A refused
        // key / missing model never reaches here (not retryable / 404
        // stops below), so this only waits out 429/5xx/network.
        if (input.attempts && err?.status !== 404 && attempt < maxAttempts - 1) {
          const base = input.retryDelayMs ?? 2000;
          const backoff = Math.min(base * 2 ** attempt, 60_000);
          const delayMs = Math.max(backoff, err?.retryAfterMs ?? 0) + Math.floor(Math.random() * 500);
          input.onRetry?.({ attempt: attempt + 1, delayMs, status: err?.status });
          await sleepAbortable(delayMs, input.signal);
          continue;
        }
        // SPEED (30 Dec): a busy/limited/missing model goes STRAIGHT to the
        // backup model — sleeping 900ms and retrying the same busy model
        // first only made the reply feel late. Only a network blip retries
        // the same model once, briefly.
        if (attempt === 0 && network) await sleep(input.retryDelayMs ?? 250);
        else break; // busy/limited/missing or second failure: next backup model, now
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("The AI provider could not answer. Please try again.");
}

/**
 * Streaming direct call (SSE). Falls back to one non-stream reply when the
 * provider/app gives no readable stream. onText receives the full text so far.
 */
export async function directChatStream(input: DirectChatInput & { onText: (full: string) => void }): Promise<string> {
  if (input.provider === "opencodefree") {
    const text = await opencodeFreeChat(input.model, input.messages);
    if (text) input.onText(text);
    return text;
  }
  // Same promise as directChat: a busy/missing model falls back to the same
  // key's backup models instead of erroring the chat. Once text has started
  // streaming we never restart on another model (the reply would duplicate).
  const models = fallbackModels(input.provider, input.model);
  let lastErr: unknown;
  for (const model of models) {
    let full = "";
    try {
      const req = buildDirectRequest(input.provider, input.apiKey, model, input.messages, true, input.custom);
      const res = await send(req, input.fetchImpl, input.signal, input.custom);
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw withStatus(directError(input.provider, res.status, data, input.apiKey, input.custom), res.status);
      }
      if (!res.body) {
        const text = await directChat({ ...input, model });
        if (text) input.onText(text);
        return text;
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      const take = (line: string) => {
        const delta = parseDirectStreamLine(input.provider, line);
        if (delta) { full += delta; input.onText(full); }
      };
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i: number;
        while ((i = buf.indexOf("\n")) >= 0) { take(buf.slice(0, i)); buf = buf.slice(i + 1); }
      }
      if (buf.trim()) take(buf);
      if (!full.trim()) {
        // Stream opened but carried no text (some gateways / a busy model):
        // one plain call, which itself retries and falls back.
        const text = await directChat({ ...input, model });
        if (text) input.onText(text);
        return text;
      }
      return full.trim();
    } catch (e) {
      lastErr = e;
      if ((e as { name?: string })?.name === "AbortError") throw e;
      if (full.trim()) throw e; // already streaming: never restart
      const err = e as StatusError;
      const network = /No internet connection|Could not reach/.test(err?.message ?? "");
      if (!err?.retryable && !network) throw e;
      // SPEED (30 Dec): backup model at once, no 600ms sleep before it
      if (network) await sleep(input.retryDelayMs ?? 250);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("The AI provider could not answer. Please try again.");
}

/** Settings "Test AI": a tiny real question on the user's own key. */
export async function testDirectKey(provider: ProviderId, apiKey: string, model: string, fetchImpl?: FetchImpl): Promise<string> {
  const reply = await directChat({
    provider, apiKey, model, fetchImpl,
    messages: [{ role: "user", content: "Reply with exactly: AI is working" }],
  });
  return reply || "AI is working";
}
