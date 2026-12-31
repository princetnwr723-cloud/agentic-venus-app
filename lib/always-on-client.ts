"use client";
// App -> postman /jobs (always-on background agent).
// Prince (31 Dec): "Koi button mat dena always on rahega agent" — there is
// NO switch anywhere. When the person saves an API key, the app seals that
// key on the server by itself (ensureAlwaysOn below), so routines and long
// chat work finish even with the app/laptop closed. The key is sent over
// https with their Firebase token, sealed at once, never returned.
import { postmanFetch } from "@/lib/postman-client";
import type { PublicJob } from "@/lib/always-on-jobs-core";
import { friendlyErrorText } from "@/lib/friendly-error";

export const ALWAYS_ON_ENABLED = true;

/** Providers whose key can run in the background (plan sign-ins cannot). */
export const BACKGROUND_PROVIDERS = [
  "openai", "anthropic", "gemini", "grok", "openrouter", "mistral",
  "perplexity", "groq", "deepseek", "cohere", "apinex", "opencode",
] as const;

const DEFAULT_MODEL: Record<string, string> = {
  openai: "gpt-5", anthropic: "claude-sonnet-4-5", gemini: "gemini-2.5-flash",
  grok: "grok-4", openrouter: "openai/gpt-5", mistral: "mistral-large-latest",
  perplexity: "sonar-pro", groq: "llama-3.3-70b-versatile",
  deepseek: "deepseek-chat", cohere: "command-a-03-2025",
  apinex: "gpt-5", opencode: "gpt-5",
};

export type AlwaysOnState = {
  enabled: boolean; provider: string; model: string; jobs: PublicJob[];
};

async function call(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await postmanFetch("/jobs", body);
  const d = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || d.ok === false)
    throw new Error(friendlyErrorText(new Error(String(d.error || "Background work could not do that just now."))));
  return d;
}

export async function alwaysOnState(): Promise<AlwaysOnState> {
  const d = await call({ action: "state" });
  return {
    enabled: d.enabled === true,
    provider: String(d.provider ?? ""),
    model: String(d.model ?? ""),
    jobs: Array.isArray(d.jobs) ? (d.jobs as PublicJob[]) : [],
  };
}

export const enableAlwaysOn = (provider: string, model: string, key: string) =>
  call({ action: "enable", provider, model, key });

export const disableAlwaysOn = () => call({ action: "disable" });

export const createBackgroundJob = (goal: string, chatId: string, allowWrites = false) =>
  call({ action: "create", kind: "chat", goal, chatId, allowWrites });

export const stopBackgroundJob = (jobId: string) => call({ action: "stop", jobId });

export const decideBackgroundJob = (jobId: string, approve: boolean, answer?: string) =>
  call({ action: "decide", jobId, approve, ...(answer ? { answer } : {}) });

/** After a routine change, tell the runner when the next one is due. */
export const syncAlwaysOnSchedule = () =>
  call({ action: "sync_schedule" }).catch(() => null);

/**
 * Automatic always-on: pick the person's current provider/model (or their
 * first saved key) and seal it on the server. No button, no card, silent.
 * Runs at most once per provider+model+key fingerprint per device; a key
 * change re-seals by itself. Free-plan refusal is silent (routines keep
 * running on app open, exactly as before).
 */
let ensuredFor = "";
export async function ensureAlwaysOn(
  apiKeys: Partial<Record<string, string>>,
  pref: { provider: string; model: string } | null,
): Promise<boolean> {
  const usable = BACKGROUND_PROVIDERS.filter((id) => {
    const k = apiKeys[id];
    return typeof k === "string" && k.length >= 8 && !k.startsWith("vault:");
  });
  if (!usable.length) return false;
  const provider = pref && usable.includes(pref.provider as typeof usable[number])
    ? pref.provider : usable[0];
  const model = pref?.provider === provider && pref.model
    ? pref.model : (DEFAULT_MODEL[provider] ?? "");
  if (!model) return false;
  const key = String(apiKeys[provider] ?? "");
  const fingerprint = `${provider}|${model}|${key.length}|${key.slice(-4)}`;
  if (ensuredFor === fingerprint) return true;
  try {
    if (localStorage.getItem("av:always-on") === fingerprint) {
      ensuredFor = fingerprint;
      return true;
    }
  } catch { /* private mode: still seal below */ }
  try {
    await enableAlwaysOn(provider, model, key);
    ensuredFor = fingerprint;
    try { localStorage.setItem("av:always-on", fingerprint); } catch { /* ignore */ }
    return true;
  } catch {
    return false; // silent: free plan / offline — app-open behaviour stays
  }
}
