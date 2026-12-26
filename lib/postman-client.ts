"use client";
// App -> postman (Cloudflare Worker) for plan buy/state/portal. The website is
// landing only; the app never needs Vercel for payments. When
// NEXT_PUBLIC_POSTMAN_URL is set (app builds), billing calls go to the postman
// with the user's Firebase ID token. Without it (old website build) they fall
// back to the local /api routes so nothing breaks during the move.
import { auth } from "@/lib/firebase";

export const DEFAULT_POSTMAN_URL = "https://agenticvenus-postman.agenticvnus.workers.dev";
export const postmanUrl = (): string =>
  String(process.env.NEXT_PUBLIC_POSTMAN_URL || DEFAULT_POSTMAN_URL).trim().replace(/\/$/, "");

async function billingFetch(postmanPath: string, localPath: string, body: unknown): Promise<Response> {
  const base = postmanUrl();
  if (!base) {
    return fetch(localPath, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) });
  }
  const token = auth.currentUser ? await auth.currentUser.getIdToken() : "";
  return fetch(`${base}${postmanPath}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body ?? {}),
  });
}
export const billingStateFetch = (sync = false) =>
  billingFetch("/billing/state", "/api/billing/state", sync ? { sync: true } : {});
export const billingCheckoutFetch = (plan: string) =>
  billingFetch("/checkout", "/api/billing/checkout", { plan });
export const billingPortalFetch = () =>
  billingFetch("/billing/portal", "/api/billing/portal", {});
