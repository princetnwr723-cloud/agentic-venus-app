"use client";
// Venus Dive step/end transport (29 Dec 2026).
// App shell (desktop app / installed PWA): there is no website server
// behind the shell, so steps go to the Supabase postman
// (POST /venus-dive/step|end, Firebase ID token + anon key) — never to
// the shell host's /api, which secure-fetch would answer 503 anyway.
// Website tab: the website's own /api/venus-dive/* exactly as before
// (secure-fetch adds the Authorization header there).
import { isAppShell } from "@/lib/app-home";
import { postmanFetch, supabaseAnonKey, supabaseUrl } from "@/lib/postman-client";

/** Public postman config the desktop main process needs for its own
 *  step calls (pushed via venusDesktop.setDiveAuth, memory only). */
export function divePostmanConfig(): { supabaseUrl: string; anonKey: string; configured: boolean } {
  const url = supabaseUrl();
  const anonKey = supabaseAnonKey();
  return { supabaseUrl: url, anonKey, configured: Boolean(url && anonKey) };
}

export async function diveStepFetch(body: Record<string, unknown>): Promise<Response> {
  if (isAppShell()) return postmanFetch("/venus-dive/step", body);
  return fetch("/api/venus-dive/step", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function diveEndFetch(sessionId: string): Promise<Response> {
  if (isAppShell()) return postmanFetch("/venus-dive/end", { sessionId });
  return fetch("/api/venus-dive/end", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sessionId }),
  });
}
