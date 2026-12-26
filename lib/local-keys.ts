"use client";
// Legacy device-local keys (older separate-app builds) + the Settings test.
// Keys now live SEALED on the device AND in Firebase (lib/sealed-keys.ts), so
// the same profile login opens them on any device with no re-typing. This
// file only reads the old plain localStorage copy once so keys-context can
// seal it in and delete the plain text. House key: never — user key only.
import type { ProviderId } from "@/lib/providers";
import { isNativeShell } from "@/lib/app-home";
import { testDirectKey } from "@/lib/direct-chat";

const storeKey = (uid: string) => `av:local-keys:${uid}`;

export type LocalKeys = { apiKeys: Partial<Record<ProviderId, string>>; e2bKey: string | null };

export function loadLocalKeys(uid: string): LocalKeys {
  try {
    const raw = localStorage.getItem(storeKey(uid));
    if (!raw) return { apiKeys: {}, e2bKey: null };
    const d = JSON.parse(raw) as Partial<LocalKeys>;
    return { apiKeys: d.apiKeys ?? {}, e2bKey: d.e2bKey ?? null };
  } catch { return { apiKeys: {}, e2bKey: null }; }
}

export function saveLocalProviderKey(uid: string, provider: ProviderId, key: string): void {
  const cur = loadLocalKeys(uid);
  cur.apiKeys[provider] = key.trim();
  localStorage.setItem(storeKey(uid), JSON.stringify(cur));
}

export function saveLocalE2bKey(uid: string, key: string): void {
  const cur = loadLocalKeys(uid);
  cur.e2bKey = key.trim();
  localStorage.setItem(storeKey(uid), JSON.stringify(cur));
}

/** After the plain legacy copy is sealed (device + Firebase), delete it. */
export function clearLocalKeys(uid: string): void {
  try { localStorage.removeItem(storeKey(uid)); } catch { /* private mode */ }
}

/** One-tap proof from Settings: ask the user's own key a tiny question.
 *  Bundled app: direct to the provider (no /api server inside the app). */
export async function testProviderKey(provider: ProviderId, apiKey: string, model: string): Promise<string> {
  if (isNativeShell()) return testDirectKey(provider, apiKey, model);
  const res = await fetch("/api/chat", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ provider, apiKey, model, messages: [{ role: "user", content: "Reply with exactly: AI is working" }] }),
  });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(d?.error || "The provider refused the key. Check the key and try again.");
  return String(d.reply ?? "").trim() || "AI is working";
}
