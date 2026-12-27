// Where "home" and "sign in" are, inside the phone app versus on the website.
// The app must never show the website landing page: its home is the Main
// agent chat (/dashboard) and its sign-in page is /app-login. The old /m
// chats-list screen is only a loading redirect now. On the website nothing changes.
//
// Detection does not rely only on the Capacitor bridge: the app opens
// /app-login?app=1, and that flag is remembered, so even if the bridge is
// slow or missing the app still behaves like an app, never like the website.

const FLAG = "venus.nativeApp";

export function markNativeApp(): void {
  try { localStorage.setItem(FLAG, "1"); } catch { /* private mode */ }
}

/** The phone app only (Capacitor). Venus Dive / meetings checks use this. */
export function isPhoneShell(): boolean {
  if (typeof window === "undefined") return false;
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  if (cap?.isNativePlatform?.()) { markNativeApp(); return true; }
  try {
    if (new URLSearchParams(window.location.search).get("app") === "1") { markNativeApp(); return true; }
    return localStorage.getItem(FLAG) === "1";
  } catch {
    return false;
  }
}

/**
 * The installed Windows/Mac/Linux app (Electron). Its local server is only a
 * shell: it has NO owner secrets, so chat must go direct on the user's own
 * key and owner-key work (connectors, cloud PC, billing) to the Supabase
 * postman — exactly like the phone app. Before this check existed the PC app
 * fell into the website path and every reply died on "server auth is not
 * configured" (Prince's laptop, 27 Dec).
 */
export function isDesktopShell(): boolean {
  if (typeof window === "undefined") return false;
  const desk = (window as unknown as { venusDesktop?: { isDesktop?: boolean } }).venusDesktop;
  if (desk?.isDesktop) return true;
  return /\bElectron\//.test(navigator.userAgent || "");
}

/** Any installed app shell (phone or PC): no website server behind it. */
export function isNativeShell(): boolean {
  return isPhoneShell() || isDesktopShell();
}

/** Running as the installed home-screen app (PWA), not a browser tab. */
export function isStandalonePwa(): boolean {
  if (typeof window === "undefined") return false;
  return Boolean(window.matchMedia?.("(display-mode: standalone)").matches)
    || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

/** Chat home: the Main agent chat in the app and the installed PWA, landing on the website. */
export function appHomePath(): string {
  if (isNativeShell()) return "/dashboard";
  return isStandalonePwa() ? "/dashboard" : "/";
}

/**
 * Sign-in: the app's own login in the native app, the plain login screen in the
 * installed PWA (never the landing page), the website home on the web.
 */
export function signInPath(): string {
  if (isNativeShell()) return "/app-login";
  return isStandalonePwa() ? "/login" : "/";
}

// Website-only pages. Inside the app these must bounce to the chat (signed
// in) or the app login (signed out) — the landing page never appears in the app.
export const WEBSITE_ONLY_PATHS = ["/", "/pricing", "/venus-dive", "/login", "/site"];

/** Where a website-only page should go inside the app, or null to stay. Pure, for tests. */
export function nativeBounce(path: string, signedIn: boolean): string | null {
  const clean = path.split(/[?#]/)[0] || "/";
  const websiteOnly = WEBSITE_ONLY_PATHS.some((p) => clean === p || (p !== "/" && clean.startsWith(p + "/")));
  if (websiteOnly) return signedIn ? "/dashboard" : "/app-login";
  if (signedIn && clean.startsWith("/app-login")) return "/dashboard";
  return null;
}

/**
 * Same idea for the installed PWA: website-only pages bounce to the chat
 * (signed in) or the plain login screen (signed out) — the landing page never
 * appears inside the installed app. /login itself stays when signed out.
 * Pure, for tests.
 */
export function pwaBounce(path: string, signedIn: boolean): string | null {
  const clean = path.split(/[?#]/)[0] || "/";
  if (clean === "/login" || clean.startsWith("/login/")) return signedIn ? "/dashboard" : null;
  const websiteOnly = WEBSITE_ONLY_PATHS.some((p) => clean === p || (p !== "/" && clean.startsWith(p + "/")));
  if (websiteOnly) return signedIn ? "/dashboard" : "/login";
  return null;
}

/** Alias used by newer app-shell code: phone, PC or installed PWA. */
export function isAppShell(): boolean {
  return isNativeShell() || isStandalonePwa();
}
