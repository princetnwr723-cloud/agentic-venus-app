"use client";
// PC app sign-in through the real system browser (27 Dec night, fourth
// Google-login failure): Firebase's popup inside Electron kept dying —
// black screen, app gone, then a reopen loop instead of the chats.
// So the popup path is gone on desktop. Now:
//   1. App makes a PKCE verifier/challenge + state, asks Electron to open
//      the login page in the real Chrome/Edge, with a loopback listener
//      waiting on 127.0.0.1 for the answer.
//   2. In the browser, Google sign-in runs normally (localhost is an
//      authorized Firebase domain). The page trades the signed-in user's
//      ID token + challenge for a one-time code at the postman, then sends
//      the browser to the loopback callback with code + state.
//   3. Electron hands the code back here; the app redeems code + verifier
//      at the postman for a Firebase custom token and signs in. The session
//      persists in the app profile, so reopening goes straight to chats.
// The code alone is useless without the verifier, which never leaves the app.
import { signInWithCustomToken, type User } from "firebase/auth";
import { auth } from "@/lib/firebase";
import { postmanFetch } from "@/lib/postman-client";
import { isDesktopShell } from "@/lib/app-home";
import type { SocialProviderId } from "@/lib/auth-providers";

type Bridge = {
  isDesktop?: boolean;
  startLogin?: (provider: string, challenge: string, state: string) =>
    Promise<{ ok: boolean; code?: string; error?: string }>;
};

const bridge = (): Bridge | null =>
  (window as unknown as { venusDesktop?: Bridge }).venusDesktop ?? null;

/** True only inside the installed PC app with the browser-login bridge. */
export function desktopBrowserLoginAvailable(): boolean {
  return isDesktopShell() && typeof bridge()?.startLogin === "function";
}

const b64url = (buf: ArrayBuffer | Uint8Array): string => {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  bytes.forEach((b) => { s += String.fromCharCode(b); });
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

export async function makePkce(): Promise<{ verifier: string; challenge: string; state: string }> {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: b64url(digest), state: b64url(crypto.getRandomValues(new Uint8Array(16))) };
}

/**
 * Desktop social sign-in via the system browser. Resolves once signed in
 * (the login screen's effect then moves to the chats); throws a plain
 * message on cancel/timeout so the screen can show it once, calmly.
 */
export async function desktopBrowserSignIn(provider: SocialProviderId): Promise<void> {
  const b = bridge();
  if (!b?.startLogin) throw new Error("Browser sign-in is not available in this build. Use email sign-in below.");
  const { verifier, challenge, state } = await makePkce();
  const answer = await b.startLogin(provider, challenge, state);
  if (!answer?.ok || !answer.code) {
    throw new Error(answer?.error || "Sign-in did not finish. Try again, or use email below.");
  }
  const r = await postmanFetch("/native-auth/redeem", { code: answer.code, verifier });
  const j = (await r.json().catch(() => ({}))) as { token?: string; error?: string };
  if (!r.ok || !j.token) throw new Error(j.error || "Sign-in did not finish. Try again, or use email below.");
  await signInWithCustomToken(auth, j.token);
}

export type DesktopCallback = { provider: SocialProviderId; challenge: string; state: string; cbport: number };

/** When the login page is opened in the system browser by the PC app. */
export function readDesktopCallback(search: string): DesktopCallback | null {
  const q = new URLSearchParams(search);
  if (q.get("desktop") !== "1") return null;
  const provider = q.get("provider") || "google";
  const challenge = q.get("challenge") || "";
  const state = q.get("state") || "";
  const cbport = Number(q.get("cbport") || 0);
  if (!/^[A-Za-z0-9_-]{43}$/.test(challenge) || !/^[A-Za-z0-9_-]{10,64}$/.test(state)) return null;
  if (!Number.isInteger(cbport) || cbport < 1024 || cbport > 65535) return null;
  if (provider !== "google" && provider !== "apple" && provider !== "github") return null;
  return { provider, challenge, state, cbport };
}

/**
 * Browser side, after Google sign-in succeeded there: trade the ID token +
 * challenge for a one-time code, then hand it to the app's loopback
 * listener. Returns the callback address so the page can also offer it as
 * a button if the automatic jump is blocked.
 */
export async function finishDesktopCallback(user: User, cb: DesktopCallback): Promise<string> {
  const r = await postmanFetch("/native-auth/start", { challenge: cb.challenge });
  const j = (await r.json().catch(() => ({}))) as { code?: string; error?: string };
  if (!r.ok || !j.code) throw new Error(j.error || "Sign-in did not finish. Go back to the app and try again.");
  void user;
  return `http://127.0.0.1:${cb.cbport}/callback?code=${encodeURIComponent(j.code)}&state=${encodeURIComponent(cb.state)}`;
}
