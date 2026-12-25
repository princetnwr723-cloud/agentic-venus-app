"use client";
// Separate-app device-local keys.
// On the website keys go to the server vault (/api/vault). In the separate
// PC/mobile app there is no website server with VAULT_KEY, so a key the user
// pastes in Settings is kept ONLY on this device (localStorage, per account)
// and sent straight to the provider through the app's local /api/chat route.
// It is never written to Firestore in plain text and never leaves the device
// except to the provider the user chose. House key: never — user key only.
import type { ProviderId } from "@/lib/providers";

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

/** One-tap proof from Settings: ask the user's own key a tiny question. */
export async function testProviderKey(provider: ProviderId, apiKey: string, model: string): Promise<string> {
  const res = await fetch("/api/chat", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ provider, apiKey, model, messages: [{ role: "user", content: "Reply with exactly: AI is working" }] }),
  });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(d?.error || "The provider refused the key. Check the key and try again.");
  return String(d.reply ?? "").trim() || "AI is working";
}
