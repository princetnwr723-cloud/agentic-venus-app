import {
  GithubAuthProvider,
  GoogleAuthProvider,
  OAuthProvider,
  getRedirectResult,
  signInWithPopup,
  signInWithRedirect,
  type Auth,
  type AuthError,
  type AuthProvider,
  type User,
} from "firebase/auth";
import {
  REDIRECT_ERROR_KEY, REDIRECT_PENDING_KEY, decodeRedirectPending,
  encodeRedirectPending, openExternalMode, redirectReturnState,
  shouldRetryAsRedirect, socialSignInMode,
  type RedirectReturn, type SocialSignInEnv, type SocialSignInMode,
} from "@/lib/social-signin-core";

/** The social sign-in providers shown on the login screen. */
export type SocialProviderId = "google" | "apple" | "github";

export const SOCIAL_PROVIDER_LABELS: Record<SocialProviderId, string> = {
  google: "Google",
  apple: "Apple",
  github: "GitHub",
};

export function isSocialProviderId(value: string | null | undefined): value is SocialProviderId {
  return value === "google" || value === "apple" || value === "github";
}

/**
 * Build the Firebase provider for a social sign-in button.
 *
 * Apple and GitHub must also be enabled in Firebase Console →
 * Authentication → Sign-in method. See docs/APPLE_GITHUB_SIGNIN.md.
 * No provider secrets belong in this repo: Firebase holds them.
 */
export function createSocialAuthProvider(provider: SocialProviderId): AuthProvider {
  switch (provider) {
    case "apple": {
      const apple = new OAuthProvider("apple.com");
      apple.addScope("email");
      apple.addScope("name");
      return apple;
    }
    case "github": {
      const github = new GithubAuthProvider();
      github.addScope("user:email");
      return github;
    }
    case "google":
    default:
      return new GoogleAuthProvider();
  }
}

/* ---- popup vs full-page redirect (iPad keyboard fix, 23 Dec 2026) ----
   In the iPad home-screen app, signInWithPopup opens Google's page in a
   cramped sheet and the keyboard never appears. There (and on any iPhone/
   iPad, and any installed app) sign-in goes full page with
   signInWithRedirect: the provider page gets the whole screen and a normal
   keyboard, then returns here. Desktop keeps the popup. See
   lib/social-signin-core.ts for the tested decision logic. */

export function currentSignInEnv(): SocialSignInEnv {
  const nav = window.navigator as Navigator & { standalone?: boolean };
  let standalone = nav.standalone === true;
  try {
    standalone = standalone || window.matchMedia("(display-mode: standalone)").matches;
  } catch { /* older browser: navigator.standalone already checked */ }
  return {
    userAgent: nav.userAgent || "",
    platform: nav.platform || "",
    maxTouchPoints: nav.maxTouchPoints || 0,
    standalone,
  };
}

export function currentSocialSignInMode(): SocialSignInMode {
  return socialSignInMode(currentSignInEnv());
}

/** True when an off-site page should replace this page instead of opening a sheet/new tab. */
export function openExternalFullPage(): boolean {
  return openExternalMode(currentSignInEnv()) === "full-page";
}

/**
 * Open an off-site page (tool connect sign-in, billing portal, hosted
 * checkout). Full page in the installed app / on iPad+iPhone so the page
 * gets a real keyboard; a new tab in a normal browser. Returns false only
 * when a new tab was blocked, so callers can show their fallback link.
 */
export function openExternalPage(url: string): boolean {
  // Inside the phone app a relative address opened in Chrome is
  // https://localhost/... with no server: ERR_CONNECTION_REFUSED. Stay in app.
  try {
    const u = new URL(url, window.location.origin);
    const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
    if (cap?.isNativePlatform?.() && u.origin === window.location.origin) {
      const clean = u.pathname === "/" ? "/index" : u.pathname.replace(/\/+$/, "");
      window.location.assign((clean.endsWith(".html") ? clean : clean + ".html") + u.search + u.hash);
      return true;
    }
  } catch { /* fall through */ }
  if (openExternalFullPage()) {
    window.location.assign(url);
    return true;
  }
  return window.open(url, "_blank", "noopener,noreferrer") !== null;
}

/**
 * Connector sign-in (Composio -> Gmail/Slack/... OAuth) from the PC app.
 * It must open in the system browser, never in an app window: the old flow
 * pre-opened a blank app window and then pointed it at Composio, but the
 * desktop shell only lets auth hosts navigate inside a child window, so
 * the Composio page was silently stopped and Prince got a black
 * "Sign in — AgenticVenus" window with "Waiting for sign-in..." for ever
 * (29 Dec photo). Google also refuses OAuth in embedded windows. The app
 * already polls the connection state, so finishing in the browser turns
 * the connector green here by itself — no return link needed.
 * Returns true when the desktop shell handled it (system browser opened).
 */
export async function openConnectSignIn(url: string): Promise<boolean> {
  const desk = (window as unknown as {
    venusDesktop?: { isDesktop?: boolean; openExternal?: (u: string) => Promise<{ ok?: boolean }> };
  }).venusDesktop;
  if (!desk?.isDesktop) return false;
  if (desk.openExternal) {
    try { return (await desk.openExternal(url))?.ok === true; } catch { return false; }
  }
  // Older desktop shell without the bridge: a non-auth https window.open
  // is handed to the system browser by the shell itself.
  return window.open(url, "_blank", "noopener,noreferrer") !== null || true;
}

function markRedirectPending(provider: SocialProviderId) {
  const raw = encodeRedirectPending(SOCIAL_PROVIDER_LABELS[provider], Date.now());
  // localStorage: the return may land in a fresh tab/context in the
  // home-screen app, where sessionStorage from before the redirect is gone.
  try { localStorage.setItem(REDIRECT_PENDING_KEY, raw); } catch { /* private mode */ }
  try { sessionStorage.setItem(REDIRECT_PENDING_KEY, raw); } catch { /* private mode */ }
}

function readRedirectPending() {
  let raw: string | null = null;
  try { raw = localStorage.getItem(REDIRECT_PENDING_KEY); } catch { /* private mode */ }
  if (!raw) { try { raw = sessionStorage.getItem(REDIRECT_PENDING_KEY); } catch { /* private mode */ } }
  return decodeRedirectPending(raw, Date.now());
}

function clearRedirectPending() {
  try { localStorage.removeItem(REDIRECT_PENDING_KEY); } catch { /* private mode */ }
  try { sessionStorage.removeItem(REDIRECT_PENDING_KEY); } catch { /* private mode */ }
}

/** Is a redirect sign-in expected back right now? (Login shows the loader, never the form.) */
export function socialRedirectPending(): boolean {
  return readRedirectPending() !== null;
}

/**
 * Start social sign-in the right way for this device.
 * Resolves with the user for a popup, or "redirecting" when the page is
 * leaving for the provider (the return is handled by
 * consumeSocialRedirectResult on the next load). A blocked desktop popup
 * quietly retries as a redirect instead of dead-ending.
 */
export async function startSocialSignIn(
  auth: Auth,
  provider: SocialProviderId,
  opts?: { inAppRedirect?: boolean },
): Promise<User | "redirecting"> {
  // PC app (28 Dec night, 1.0.6): sign-in is a full page INSIDE the app
  // window, never a popup and never the system browser. The popup's
  // answer never reached the app (Google/Firebase sever window.opener
  // with COOP, and Google refuses embedded windows), so it sat for the
  // whole 90-second watchdog on Prince's laptop (1.0.5 photo). A
  // redirect has no opener to sever: this same window goes to the
  // provider page and comes back here signed in, straight to chats.
  // The desktop shell allows only auth hosts to navigate in-window.
  if (opts?.inAppRedirect) {
    markRedirectPending(provider);
    await signInWithRedirect(auth, createSocialAuthProvider(provider));
    return "redirecting";
  }
  if (currentSocialSignInMode() === "redirect") {
    markRedirectPending(provider);
    await signInWithRedirect(auth, createSocialAuthProvider(provider));
    return "redirecting"; // page is navigating away; callers stay busy
  }
  try {
    const cred = await signInWithPopup(auth, createSocialAuthProvider(provider));
    return cred.user;
  } catch (err) {
    const code = (err as AuthError)?.code ?? "";
    if (shouldRetryAsRedirect(code)) {
      markRedirectPending(provider);
      await signInWithRedirect(auth, createSocialAuthProvider(provider));
      return "redirecting";
    }
    throw err;
  }
}

let redirectResultPromise: Promise<RedirectReturn> | null = null;

/**
 * Finish a redirect sign-in on page load, exactly once. Safe on every load:
 * with nothing pending it is a no-op. On failure the plain-English message
 * is parked for the login screen to show once; the pending marker is always
 * cleared, so returning can never loop.
 */
export function consumeSocialRedirectResult(auth: Auth): Promise<RedirectReturn> {
  if (redirectResultPromise) return redirectResultPromise;
  redirectResultPromise = (async (): Promise<RedirectReturn> => {
    const pending = readRedirectPending();
    // Nothing expected and Firebase has nothing for us: skip the call on
    // ordinary loads. When a redirect is pending we must ask Firebase.
    if (!pending) return { kind: "none" };
    let hasUser = false;
    let errorCode = "";
    try {
      const cred = await getRedirectResult(auth);
      hasUser = Boolean(cred?.user);
    } catch (err) {
      errorCode = (err as AuthError)?.code ?? "auth/unknown";
    }
    const result = redirectReturnState(pending, hasUser, errorCode);
    clearRedirectPending();
    if (result.kind === "error") {
      try { sessionStorage.setItem(REDIRECT_ERROR_KEY, result.message); } catch { /* private mode */ }
    }
    return result;
  })();
  return redirectResultPromise;
}

/** The parked plain-English redirect error, shown once on the login screen. */
export function takeSocialRedirectError(): string {
  try {
    const msg = sessionStorage.getItem(REDIRECT_ERROR_KEY) || "";
    if (msg) sessionStorage.removeItem(REDIRECT_ERROR_KEY);
    return msg;
  } catch {
    return "";
  }
}
