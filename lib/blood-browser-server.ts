// Server-only Blood Browser client (Prince, 31 Dec 2026).
//
// Blood Browser is the fast public-page reader behind the ONE web door
// (web.read). The model never sees its 24 tools, so it cannot get confused
// between them and Composio's 2,500 connected tools: lib/web-router-core.ts
// decides the engine, this file only talks to the service.
//
// Safety shape, by design:
// - public http(s) pages only (private hosts refused before any request)
// - no cookies, no session, no user headers, no API keys are ever sent
// - the service token goes only in the Authorization header to OUR service
// - kill switch: BLOOD_BROWSER_ENABLED=false stops it instantly
// - circuit breaker: repeated failures pause it, the old reader takes over
// - every failure returns null so webRead falls back instead of erroring
import { bloodConfig, bloodNeedsFallback, formatBloodPage, isPublicPageUrl } from "./web-router-core.ts";

type BloodResult = { text: string; cached: boolean };

const cache = new Map<string, { t: number; v: string }>();
const CACHE_TTL_MS = 5 * 60_000;
let failures = 0;
let pausedUntil = 0;

export function bloodStatus(env: Record<string, string | undefined> = process.env) {
  const cfg = bloodConfig(env);
  return {
    enabled: cfg.enabled && Date.now() >= pausedUntil,
    configured: cfg.enabled,
    hasToken: cfg.hasToken,
    reason: cfg.enabled && Date.now() < pausedUntil ? "paused after repeated failures; fallback reader is serving" : cfg.reason,
  };
}

/** Test hook: reset cache + breaker between cases. */
export function resetBloodStateForTest() {
  cache.clear();
  failures = 0;
  pausedUntil = 0;
}

async function bloodMarkdown(url: string, maxChars: number): Promise<BloodResult | null> {
  const cfg = bloodConfig(process.env);
  if (!cfg.enabled || Date.now() < pausedUntil) return null;
  if (!isPublicPageUrl(url)) return null;

  const target = /^https?:\/\//i.test(url) ? url : `https://${url}`;
  const ck = `${target}:${maxChars}`;
  const hit = cache.get(ck);
  if (hit && Date.now() - hit.t < CACHE_TTL_MS) return { text: hit.v, cached: true };

  try {
    const res = await fetch(`${cfg.url}/v1/markdown`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        ...(process.env.BLOOD_BROWSER_TOKEN ? { Authorization: `Bearer ${process.env.BLOOD_BROWSER_TOKEN}` } : {}),
      },
      // json:true asks for the envelope {content, status, ...}. main_only
      // keeps nav/footer junk out; images off keeps it fast and cheap.
      // Deliberately NO cookies/session/headers: public pages only.
      body: JSON.stringify({
        url: target,
        json: true,
        main_only: true,
        images: false,
        timeout_ms: 12_000,
        wait_until: "settled",
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const data = (await res.json().catch(() => null)) as
      | { content?: string; data?: string; status?: number; error?: { message?: string } }
      | null;
    const markdown = String(data?.content ?? data?.data ?? "");
    const pageStatus = Number(data?.status ?? res.status);
    if (!res.ok || bloodNeedsFallback({ status: pageStatus, text: markdown, error: data?.error?.message })) {
      throw new Error(`blood fallback (${res.status}/${pageStatus})`);
    }
    const text = formatBloodPage(target, markdown, maxChars);
    if (cache.size > 250) cache.clear();
    cache.set(ck, { t: Date.now(), v: text });
    failures = 0;
    return { text, cached: false };
  } catch {
    failures += 1;
    if (failures >= 3) {
      pausedUntil = Date.now() + 60_000;
      failures = 0;
    }
    return null; // caller falls back to the old reader / cloud browser
  }
}

/** Read one public page through Blood Browser, or null to fall back. */
export async function bloodRead(url: string, maxChars = 4500): Promise<string | null> {
  const r = await bloodMarkdown(url, maxChars);
  return r?.text ?? null;
}

/**
 * Read up to 8 public pages in parallel through the same one door.
 * Pages Blood cannot read come back as null entries so the caller can
 * fall back per page instead of losing the whole batch.
 */
export async function bloodReadMany(urls: string[], maxCharsEach = 3000): Promise<Array<string | null>> {
  const list = [...new Set(urls.map((u) => String(u ?? "").trim()).filter(Boolean))].slice(0, 8);
  return Promise.all(list.map((u) => bloodRead(u, maxCharsEach)));
}
