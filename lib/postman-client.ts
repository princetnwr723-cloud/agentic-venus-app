"use client";
// App -> postman (Supabase Edge Function) for plan buy/state/portal and
// connectors. The app (native or installed iPhone PWA) never needs a website
// server for payments/connectors. Prince moved the postman to
// Supabase on 26 Dec 2026: owner keys live in Supabase Edge Function secrets,
// pasted once in the dashboard.
//
// Build-time public values (GitHub Actions variables, same place as the
// NEXT_PUBLIC_FIREBASE_* values):
//   NEXT_PUBLIC_SUPABASE_URL       https://<project-ref>.supabase.co
//   NEXT_PUBLIC_SUPABASE_ANON_KEY  the project's anon/publishable key.
// The anon key is PUBLIC by design — like the Firebase web apiKey, it only
// names the project; it cannot read data or spend anything. The real owner
// keys (Whop, Composio, Firebase service account) never leave Supabase
// secrets. Every call also carries the user's Firebase ID token, which the
// function verifies itself.
import { auth } from "@/lib/firebase";
import { isAppShell } from "@/lib/app-home";

export const supabaseUrl = (): string =>
  String(process.env.NEXT_PUBLIC_SUPABASE_URL || "").trim().replace(/\/$/, "");
export const supabaseAnonKey = (): string =>
  String(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "").trim();
/** Base URL of the postman function, or "" when Supabase is not set up yet. */
export const postmanUrl = (): string => {
  const base = supabaseUrl();
  return base ? `${base}/functions/v1/postman` : "";
};
export const postmanConfigured = (): boolean => Boolean(supabaseUrl() && supabaseAnonKey());

function postmanHeaders(token: string): Record<string, string> {
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${token}`,
    apikey: supabaseAnonKey(),
  };
}

async function billingFetch(postmanPath: string, localPath: string, body: unknown): Promise<Response> {
  const base = postmanUrl();
  if (!base) {
    // App shell (native or installed PWA): never fall back to the shell
    // host's /api — that host may be static-only. Say so calmly.
    if (isAppShell()) {
      return new Response(
        JSON.stringify({ error: "Plans are not set up in this app build yet. Owner: finish the Supabase postman setup, then reopen the app." }),
        { status: 503, headers: { "Content-Type": "application/json" } },
      );
    }
    // Website tab, Supabase not set up in this build yet: the website's own
    // /api path, so nothing breaks on the live site.
    return fetch(localPath, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) });
  }
  const token = auth.currentUser ? await auth.currentUser.getIdToken() : "";
  return fetch(`${base}${postmanPath}`, {
    method: "POST",
    headers: postmanHeaders(token),
    body: JSON.stringify(body ?? {}),
  });
}
export const billingStateFetch = (sync = false) =>
  billingFetch("/billing/state", "/api/billing/state", sync ? { sync: true } : {});
export const billingCheckoutFetch = (plan: string) =>
  billingFetch("/checkout", "/api/billing/checkout", { plan });
export const billingPortalFetch = () =>
  billingFetch("/billing/portal", "/api/billing/portal", {});

/**
 * Connectors (Composio) from the bundled app. The Composio owner key cannot
 * ship inside the app, so in the native shell these calls go to the postman
 * (POST /composio on Supabase, Firebase ID token; the function holds
 * COMPOSIO_API_KEY as a Supabase secret). It never receives a user API key,
 * chat or agent work — only the connector action, app slug and chat id. On
 * the website the caller keeps using /api/composio; this helper is only for
 * the app path. The token is passed in because ComposioHub already receives
 * getToken.
 */
export async function composioFetch(body: Record<string, unknown>, token: string): Promise<Response> {
  const base = postmanUrl();
  if (!base) {
    // Honest setup state, never a crash and never fake success: the
    // Connectors screen shows its setup note from configured:false.
    const action = String((body as { action?: unknown })?.action ?? "");
    if (action === "state") {
      return new Response(
        JSON.stringify({ configured: false, connected: [], waiting: [], universal: [], chat: [], auto: [], apps: [] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response(
      JSON.stringify({ error: "Connectors are not set up yet. Owner: finish the Supabase setup, then reopen this screen." }),
      { status: 503, headers: { "Content-Type": "application/json" } },
    );
  }
  return fetch(`${base}/composio`, {
    method: "POST",
    headers: postmanHeaders(token),
    body: JSON.stringify(body ?? {}),
  });
}

/** Cloud PC (E2B desktop) from the bundled app. Owner E2B key stays in
 * Supabase secrets; postman checks Firebase token + paid plan/cloud hours
 * on every call and proxies sandbox wake/screen/pause/kill/command. */
export async function cloudFetch(body: Record<string, unknown>): Promise<Response> {
  const base = postmanUrl();
  if (!base) {
    return new Response(JSON.stringify({ configured: false, error: "The cloud computer is not set up yet." }),
      { status: 503, headers: { "Content-Type": "application/json" } });
  }
  const token = auth.currentUser ? await auth.currentUser.getIdToken() : "";
  // Never hang forever: a stuck wake kept the panel on "Opening your
  // computer…" with no error and no way out (29 Dec photo).
  try {
    return await fetch(`${base}/cloud`, { method: "POST", headers: postmanHeaders(token), body: JSON.stringify(body ?? {}), signal: AbortSignal.timeout(120_000) });
  } catch {
    return new Response(JSON.stringify({ error: "The computer took too long to open. Please try again in a moment." }),
      { status: 504, headers: { "Content-Type": "application/json" } });
  }
}

/** Generic app -> postman call (tools/meetings/channels/mcp/sites/email/account/marketplace).
 *  App-shell path: the caller decides; on the website /api stays. */
export async function postmanFetch(path: string, body: Record<string, unknown>): Promise<Response> {
  const base = postmanUrl();
  if (!base) {
    return new Response(JSON.stringify({ error: "This is not set up yet. Owner: finish the Supabase postman setup, then reopen the app." }),
      { status: 503, headers: { "Content-Type": "application/json" } });
  }
  const token = auth.currentUser ? await auth.currentUser.getIdToken() : "";
  return fetch(`${base}${path}`, { method: "POST", headers: postmanHeaders(token), body: JSON.stringify(body ?? {}) });
}

/** GET/DELETE variants for the Part 3 routes (status, devices, MCP page). */
export async function postmanGet(path: string): Promise<Response> {
  const base = postmanUrl();
  if (!base) return new Response(JSON.stringify({ error: "This is not set up yet. Owner: finish the Supabase postman setup, then reopen the app." }), { status: 503, headers: { "Content-Type": "application/json" } });
  const token = auth.currentUser ? await auth.currentUser.getIdToken() : "";
  return fetch(`${base}${path}`, { headers: postmanHeaders(token) });
}
export async function postmanDelete(path: string, body: Record<string, unknown>): Promise<Response> {
  const base = postmanUrl();
  if (!base) return new Response(JSON.stringify({ error: "This is not set up yet." }), { status: 503, headers: { "Content-Type": "application/json" } });
  const token = auth.currentUser ? await auth.currentUser.getIdToken() : "";
  return fetch(`${base}${path}`, { method: "DELETE", headers: postmanHeaders(token), body: JSON.stringify(body ?? {}) });
}

