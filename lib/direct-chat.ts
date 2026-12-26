"use client";
// Direct chat for the bundled app (Android): there is no /api server inside
// the app, so the phone talks to the AI provider itself with the USER's own
// key (sealed on device + Firebase, opened by keys-context). No house key,
// no postman in chat, the key is never logged and never put in an error.
// Desktop/web keep the old /api/chat path; this is only the native path.
// Endpoints mirror lib/ai-providers-server.ts (the server chat code).
import type { ProviderId } from "./providers.ts";
import { providerMeta } from "./providers.ts";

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
): DirectRequest {
  const key = String(apiKey ?? "").trim();
  if (!key) throw new Error("No API key saved for this chat's model. Add your key in Settings, then try again.");
  if (key.startsWith("vault:"))
    throw new Error("This key is saved on your website profile and cannot open in the app yet. Save the same key once in Settings here and it will open automatically on every device.");
  if (!model?.trim()) throw new Error("No model is chosen for this chat. Pick a model, then try again.");
  if (DIRECT_PLAN_PROVIDERS.includes(provider))
    throw new Error(`${providerMeta(provider).label} runs on a computer, not directly in the phone app. Add an API key in Settings to chat here, or open AgenticVenus on a computer for your plan.`);

  const system = messages.filter((m) => m.role === "system").map((m) => m.content).filter(Boolean).join("\n\n");
  const rest = messages.filter((m) => m.role !== "system");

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
        generationConfig: { maxOutputTokens: MAX_TOKENS },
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
        messages: messages.map((m) => ({ role: m.role, content: openAIStyleContent(m) })),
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
      messages: messages.map((m) => ({ role: m.role, content: openAIStyleContent(m) })),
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
export function directError(provider: ProviderId, status: number, data: unknown, apiKey = ""): Error {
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

async function send(req: DirectRequest, fetchImpl?: FetchImpl, signal?: AbortSignal): Promise<Response> {
  const f = fetchImpl ?? fetch;
  try {
    return await f(req.url, { method: "POST", headers: req.headers, body: JSON.stringify(req.body), ...(signal ? { signal } : {}) });
  } catch (e) {
    if ((e as { name?: string })?.name === "AbortError") throw e;
    throw new Error("No internet connection reached the AI provider. Check your connection and try again.");
  }
}

export type DirectChatInput = {
  provider: ProviderId; apiKey: string; model: string; messages: DirectMsg[];
  fetchImpl?: FetchImpl; signal?: AbortSignal;
};

/** One direct call with the user's own key. Returns the reply text. */
export async function directChat(input: DirectChatInput): Promise<string> {
  const req = buildDirectRequest(input.provider, input.apiKey, input.model, input.messages, false);
  const res = await send(req, input.fetchImpl, input.signal);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw directError(input.provider, res.status, data, input.apiKey);
  return parseDirectReply(input.provider, data).trim();
}

/**
 * Streaming direct call (SSE). Falls back to one non-stream reply when the
 * provider/app gives no readable stream. onText receives the full text so far.
 */
export async function directChatStream(input: DirectChatInput & { onText: (full: string) => void }): Promise<string> {
  const req = buildDirectRequest(input.provider, input.apiKey, input.model, input.messages, true);
  const res = await send(req, input.fetchImpl, input.signal);
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw directError(input.provider, res.status, data, input.apiKey);
  }
  if (!res.body) {
    const text = await directChat(input);
    if (text) input.onText(text);
    return text;
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let full = "";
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
    // Stream opened but carried no text (some gateways): one plain call.
    const text = await directChat(input);
    if (text) input.onText(text);
    return text;
  }
  return full.trim();
}

/** Settings "Test AI": a tiny real question on the user's own key. */
export async function testDirectKey(provider: ProviderId, apiKey: string, model: string, fetchImpl?: FetchImpl): Promise<string> {
  const reply = await directChat({
    provider, apiKey, model, fetchImpl,
    messages: [{ role: "user", content: "Reply with exactly: AI is working" }],
  });
  return reply || "AI is working";
}
