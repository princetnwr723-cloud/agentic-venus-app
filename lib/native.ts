"use client";
// Runs only inside the Android app (Capacitor). On the website every function here quietly does nothing.
import { Capacitor, registerPlugin } from "@capacitor/core";
import { GithubAuthProvider, GoogleAuthProvider, OAuthProvider, signInWithCredential, type AuthCredential } from "firebase/auth";
import { auth } from "@/lib/firebase";
import type { SocialProviderId } from "@/lib/auth-providers";
import { isNativeShell } from "@/lib/app-home";

export const APP_SCHEME = "agenticvenus";
const FCM_KEY = "venus_fcm_token";
const RUNNER_ID = 4101;
const RUNNER_MAX_MS = 5 * 3600_000; // Android 15 stops "data sync" services after about 6 hours

type Handle = { remove: () => Promise<void> };
type PushPlugin = {
  checkPermissions(): Promise<{ receive: string }>;
  requestPermissions(): Promise<{ receive: string }>;
  register(): Promise<void>;
  createChannel(c: { id: string; name: string; description?: string; importance: number; visibility?: number; vibration?: boolean }): Promise<void>;
  addListener(ev: "registration", cb: (t: { value: string }) => void): Promise<Handle>;
  addListener(ev: "registrationError", cb: (e: { error: string }) => void): Promise<Handle>;
  addListener(ev: "pushNotificationActionPerformed", cb: (a: { notification: { data?: Record<string, unknown> } }) => void): Promise<Handle>;
};
type BrowserPlugin = { open(o: { url: string }): Promise<void> };
type SplashPlugin = { hide(o?: { fadeOutDuration?: number }): Promise<void> };
type FirebaseAuthPlugin = {
  signInWithGoogle(): Promise<{ credential: { idToken?: string; accessToken?: string } | null }>;
  signInWithApple(): Promise<{ credential: { idToken?: string; nonce?: string } | null }>;
  signInWithGithub(): Promise<{ credential: { accessToken?: string; idToken?: string } | null }>;
};
type AppPlugin = {
  addListener(ev: "appUrlOpen", cb: (e: { url: string }) => void): Promise<Handle>;
  addListener(ev: "backButton", cb: (e: { canGoBack: boolean }) => void): Promise<Handle>;
  getLaunchUrl(): Promise<{ url: string } | undefined>;
  minimizeApp(): Promise<void>;
  exitApp(): Promise<void>;
};
type FgOptions = { id: number; title: string; body: string; smallIcon: string; notificationChannelId?: string };
type FgPlugin = {
  checkPermissions(): Promise<{ display: string }>;
  requestPermissions(): Promise<{ display: string }>;
  createNotificationChannel(c: { id: string; name: string; description?: string; importance: number }): Promise<void>;
  startForegroundService(o: FgOptions): Promise<void>;
  updateForegroundService(o: FgOptions): Promise<void>;
  stopForegroundService(): Promise<void>;
};

let cache: { push: PushPlugin; browser: BrowserPlugin; app: AppPlugin; fg: FgPlugin; splash: SplashPlugin; firebaseAuth: FirebaseAuthPlugin } | null = null;
function P() {
  if (!cache) {
    cache = {
      push: registerPlugin<PushPlugin>("PushNotifications"),
      browser: registerPlugin<BrowserPlugin>("Browser"),
      app: registerPlugin<AppPlugin>("App"),
      fg: registerPlugin<FgPlugin>("ForegroundService"),
      splash: registerPlugin<SplashPlugin>("SplashScreen"),
      firebaseAuth: registerPlugin<FirebaseAuthPlugin>("FirebaseAuthentication"),
    };
  }
  return cache;
}

export function isNativeApp(): boolean {
  // app shell detection (bridge, ?app=1, remembered flag) — routing uses this
  return isNativeShell();
}

/** True only when the real Capacitor bridge is present, so plugin calls are safe. */
function hasPlugins(): boolean {
  return typeof window !== "undefined" && Capacitor.isNativePlatform();
}

/**
 * The phone back button, app-style. Registering a listener stops Capacitor's
 * default "walk the WebView history" behaviour (the website-undo feel).
 * onBack decides: close a sheet, go to the previous in-app screen, or leave.
 */
export async function initNativeBack(onBack: () => "leave" | void): Promise<() => void> {
  if (!hasPlugins()) return () => {};
  const h = await P().app.addListener("backButton", () => {
    if (onBack() === "leave") {
      // minimize like a normal app; exit only if minimize is unavailable
      void P().app.minimizeApp().catch(() => P().app.exitApp()).catch(() => {});
    }
  });
  return () => { void h.remove(); };
}

// ---------------- Social login (direct, native sheet) ----------------
// Prince's rule: NO postman in login, no keys in the Worker, nothing to paste.
// Google blocks its web sign-in inside an app WebView (disallowed_useragent),
// so the phone shows Google's own native sign-in sheet through the
// @capacitor-firebase/authentication plugin (skipNativeAuth: true in
// mobile/capacitor.config.js). The sheet returns a token and we hand it
// straight to the Firebase JS SDK already running in the app: one login,
// same account, chats/profile/plan sync as before. The only config lives
// where it belongs: google-services.json in the Android build (GitHub secret
// GOOGLE_SERVICES_JSON) + the app SHA-1 in the Firebase console. Apple and
// GitHub use the same native plugin flow; email/password never left the app.
const PROVIDER_LABEL: Record<SocialProviderId, string> = { google: "Google", apple: "Apple", github: "GitHub" };

/** Turn a native-sheet / Firebase failure into one clear English line.
 *  The old path let an unknown error code fall through to a generic
 *  "Something went wrong", which hid the real cause on the phone. */
function nativeLoginError(provider: SocialProviderId, err: unknown): Error {
  const label = PROVIDER_LABEL[provider];
  const code = String((err as { code?: unknown })?.code ?? "");
  const raw = err instanceof Error ? err.message : String(err ?? "");
  const text = `${code} ${raw}`.toLowerCase();
  if (/cancel|12501|user.?canceled|user.?cancelled/.test(text))
    return new Error(`${label} sign-in was cancelled. Tap ${label} again, or use email.`);
  if (/network|12500|7:|unavailable|timeout/.test(text) && !/developer/.test(text))
    return new Error(`No internet connection reached ${label}. Check it and try again.`);
  if (/developer_error|developer error|10:|code: 10|sha|certificate|oauth|client.?id|default_web_client_id|google-services|configuration|config/.test(text))
    return new Error(`${label} sign-in is not set up for this app build yet. Install the newest app build, or use email.`);
  if (code === "auth/operation-not-allowed")
    return new Error(`${label} sign-in is not enabled yet. Enable it in Firebase Authentication.`);
  if (code === "auth/account-exists-with-different-credential")
    return new Error("That email already has an account with another sign-in method. Sign in with that method first.");
  if (code === "auth/invalid-credential" || code === "auth/invalid-id-token" || code === "auth/credential-already-in-use")
    return new Error(`${label} sign-in could not be verified. Tap ${label} again, or use email.`);
  if (code === "auth/network-request-failed")
    return new Error("No internet connection. Check it and try again.");
  // Keep the code visible: one screenshot then names the exact cause.
  return new Error(`${label} sign-in did not finish${code ? ` (${code})` : ""}. Try again, or use email.`);
}

export async function nativeProviderLogin(provider: SocialProviderId): Promise<void> {
  if (!hasPlugins()) throw new Error("Open the AgenticVenus app to use this sign-in.");
  const plugin = P().firebaseAuth;
  let credential: AuthCredential;
  try {
    if (provider === "google") {
      const r = await plugin.signInWithGoogle();
      if (!r.credential?.idToken && !r.credential?.accessToken)
        throw new Error("Google sign-in did not finish. Try again, or use email.");
      credential = GoogleAuthProvider.credential(r.credential.idToken ?? null, r.credential.accessToken ?? null);
    } else if (provider === "apple") {
      const r = await plugin.signInWithApple();
      if (!r.credential?.idToken)
        throw new Error("Apple sign-in did not finish. Try again, or use email.");
      credential = new OAuthProvider("apple.com").credential({
        idToken: r.credential.idToken, rawNonce: r.credential.nonce,
      });
    } else {
      const r = await plugin.signInWithGithub();
      if (!r.credential?.accessToken)
        throw new Error("GitHub sign-in did not finish. Try again, or use email.");
      credential = GithubAuthProvider.credential(r.credential.accessToken);
    }
    await signInWithCredential(auth, credential);
  } catch (err) {
    // Our own clear lines above pass through untouched.
    if (err instanceof Error && /sign-in (did not finish|was cancelled|is not)/.test(err.message)) throw err;
    throw nativeLoginError(provider, err);
  }
}

export async function nativeGoogleLogin(): Promise<void> {
  return nativeProviderLogin("google");
}

/** Kept for NativeBridge compatibility: login no longer returns by deep link. */
export async function initNativeLinks(): Promise<() => void> {
  return () => {};
}

// ---------------- push ----------------
let pushOn = false;

async function saveToken(token: string) {
  localStorage.setItem(FCM_KEY, token);
  const m = /Android [^;)]+;\s*([^;)]+)/.exec(navigator.userAgent);
  await fetch("/api/devices", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token, platform: Capacitor.getPlatform() === "ios" ? "ios" : "android", name: m?.[1]?.trim() || (Capacitor.getPlatform() === "ios" ? "iPhone / iPad" : "Android phone"), appVersion: "1" }),
  }).catch(() => {});
}

/** Asks for the notification permission, creates the alert channel and saves this phone's token on the server. */
export async function enablePush(): Promise<boolean> {
  if (!hasPlugins()) return false;
  const { push } = P();
  try {
    if (pushOn) {
      // same app session, maybe another account signed in: attach this phone to the account again
      const t = localStorage.getItem(FCM_KEY);
      if (t) await saveToken(t); else await push.register();
      return true;
    }
    // channels exist only on Android; on iPhone this call is rejected and must not stop the permission request
    for (const ch of [
      { id: "venus_chat", name: "Coworker messages", description: "Messages from your coworkers" },
      { id: "venus_proactive", name: "Proactive suggestions", description: "Work your teammate noticed — just say yes" },
      { id: "venus_routines", name: "Routines", description: "Scheduled routine results" },
      { id: "venus_alerts", name: "Needs you", description: "Approvals, payments and questions" },
    ]) await push.createChannel({ ...ch, importance: 5, visibility: 1, vibration: true }).catch(() => {});
    let perm = await push.checkPermissions();
    if (perm.receive === "prompt" || perm.receive === "prompt-with-rationale") perm = await push.requestPermissions();
    if (perm.receive !== "granted") return false;
    await push.addListener("registration", (t) => { void saveToken(t.value); });
    await push.addListener("registrationError", () => {});
    await push.addListener("pushNotificationActionPerformed", (a) => {
      const url = a.notification.data?.url;
      if (typeof url !== "string" || !url.startsWith("/") || url.startsWith("//")) return;
      // App-style: hand the deep link to the router (NativeBridge listens).
      // A full reload here replayed the loader and felt like a website.
      // sessionStorage covers the cold-start tap, before the router is up.
      try { sessionStorage.setItem("av:push-url", url); } catch { /* private mode */ }
      window.dispatchEvent(new CustomEvent("venus:push-url", { detail: url }));
    });
    await push.register();
    pushOn = true;
    return true;
  } catch {
    return false;
  }
}

/** Called right before sign-out: this phone stops getting this account's alerts. */
export async function disableThisDevice(): Promise<void> {
  const token = localStorage.getItem(FCM_KEY);
  if (!token) return;
  await fetch("/api/devices", {
    method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }),
  }).catch(() => {});
}

// ---------------- background runner (foreground service) ----------------
type Status = { jobs: Array<{ task: string; startedAt: number }>; needsYou: number };

/** While a computer task runs, a steady "Venus is working" notification keeps Android from killing the app and shows the state. */
export function startRunnerLoop(): () => void {
  if (!hasPlugins()) return () => {};
  const { fg } = P();
  let stopped = false, on = false, paused = false, denied = false, ready = false, startedAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function allowed(): Promise<boolean> {
    if (ready) return true;
    if (denied) return false;
    try {
      let p = await fg.checkPermissions();
      if (p.display !== "granted") p = await fg.requestPermissions();
      if (p.display !== "granted") { denied = true; return false; }
      await fg.createNotificationChannel({ id: "venus_runner", name: "Venus runner", description: "Shows while a task runs in the background", importance: 2 });
      ready = true;
      return true;
    } catch {
      denied = true;
      return false;
    }
  }

  async function show(title: string, body: string) {
    const o: FgOptions = { id: RUNNER_ID, title, body, smallIcon: "ic_stat_venus", notificationChannelId: "venus_runner" };
    if (!on) { await fg.startForegroundService(o); on = true; startedAt = Date.now(); }
    else await fg.updateForegroundService(o);
  }
  async function hide() {
    if (!on) return;
    on = false;
    await fg.stopForegroundService().catch(() => {});
  }

  async function tick() {
    let next = 45_000;
    try {
      if (!paused && (document.visibilityState === "visible" || on)) {
        const r = await fetch("/api/device/status", { cache: "no-store" });
        if (r.ok) {
          const s = (await r.json()) as Status;
          if (s.jobs.length) {
            if (on && Date.now() - startedAt > RUNNER_MAX_MS) { await hide(); paused = true; }
            else if (await allowed()) {
              const what = s.jobs.length > 1 ? `${s.jobs.length} tasks running` : s.jobs[0].task;
              await show("Venus is working", what + (s.needsYou ? ` • ⏸️ ${s.needsYou} approval waiting` : ""));
              next = 20_000;
            }
          } else {
            await hide();
          }
        }
      }
    } catch { /* network blip: try again soon */ }
    if (!stopped) timer = setTimeout(() => { void tick(); }, next);
  }

  const onVisible = () => { if (document.visibilityState === "visible") paused = false; };
  document.addEventListener("visibilitychange", onVisible);
  void tick();

  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    document.removeEventListener("visibilitychange", onVisible);
    void hide();
  };
}
/**
 * The native splash (small buddy on dark) is held until the first real
 * screen paints, then faded out once. Called by NativeBridge when auth
 * settles; a no-op on the website and if the plugin is absent.
 */
let splashHidden = false;
export async function hideSplash(): Promise<void> {
  if (splashHidden || !hasPlugins()) return;
  splashHidden = true;
  try { await P().splash.hide({ fadeOutDuration: 200 }); } catch { /* older build without the plugin */ }
}
