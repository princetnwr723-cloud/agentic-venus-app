// Inside the phone app there is no Next.js server: Capacitor serves the
// bundled .html files. Next's client router, however, navigates by fetching
// an RSC payload from the server ("/app-login?_rsc=..."). That file does not
// exist in the bundle, so the fetch fails and the app is left on the black
// loading surface for ever (orange buddy, then a pure black screen).
//
// Fix, once, for every route change in the app: intercept those RSC fetches.
// Prefetches are quietly refused (nothing to prefetch from a bundle). A real
// navigation becomes a full load of the bundled page ("/app-login.html"),
// which Capacitor can serve. On the website and in the desktop app (which
// runs a real local server) this does nothing.

import { isPhoneShell } from "./app-home.ts";

/** "/app-login" -> "/app-login.html"; "/" -> "/index.html"; query/hash kept, "_rsc" dropped. Pure, for tests. */
export function bundledHref(pathname: string, search = "", hash = ""): string {
  const clean = pathname === "/" ? "/index" : pathname.replace(/\/+$/, "");
  const file = clean.endsWith(".html") ? clean : clean + ".html";
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  params.delete("_rsc");
  const qs = params.toString();
  return file + (qs ? "?" + qs : "") + hash;
}

/** True when this fetch is Next asking a server for a route payload. Pure, for tests. */
export function isRoutePayloadRequest(pathname: string, search: string, headers: Headers): boolean {
  if (pathname.startsWith("/api/") || pathname.startsWith("/_next/")) return false;
  return headers.get("RSC") === "1" || new URLSearchParams(search).has("_rsc");
}

let installed = false;

export function installNativeNavigation(): void {
  // PHONE ONLY. isNativeShell() is also true in the PC app, but the PC app
  // runs a real local Next server: intercepting its route fetches sent
  // login -> "/dashboard.html", which that server does not have, and
  // Prince got Next's white 404 page right after Google sign-in worked
  // (28 Dec night, 1.0.7). The desktop router must be left alone.
  if (installed || typeof window === "undefined" || !isPhoneShell()) return;
  installed = true;
  installNativeWindowOpen();
  installNativeAnchors();
  const orig = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    try {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const u = new URL(url, window.location.origin);
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      if (u.origin === window.location.origin && isRoutePayloadRequest(u.pathname, u.search, headers)) {
        if (headers.get("Next-Router-Prefetch") === "1") {
          // No server to prefetch from; the real navigation below loads the page.
          return Promise.resolve(new Response(null, { status: 404 }));
        }
        window.location.assign(bundledHref(u.pathname, u.search, u.hash));
        // Never settle: the page is unloading, and settling would let Next
        // paint its black loading surface over the screen we are leaving.
        return new Promise<Response>(() => {});
      }
    } catch { /* fall through to the plain fetch */ }
    return orig(input, init);
  };
}


// Every other way a page can escape to https://localhost in Chrome
// (ERR_CONNECTION_REFUSED): window.open("") placeholders that later get a
// sign-in address, window.open("/relative"), and plain <a href="/relative">
// or target="_blank" links. External https opens in the real browser;
// same-origin stays inside the bundled app.
function openOutside(url: string): void {
  const cap = (window as unknown as {
    Capacitor?: { Plugins?: { Browser?: { open: (o: { url: string }) => Promise<void> } } };
  }).Capacitor;
  const browser = cap?.Plugins?.Browser;
  if (browser) { void browser.open({ url }).catch(() => window.location.assign(url)); }
  else window.location.assign(url);
}

type FakeWindow = { closed: boolean; close: () => void; location: { href: string } };
function fakeWindow(): FakeWindow {
  const w: FakeWindow = {
    closed: false,
    close: () => { w.closed = true; },
    location: {
      get href() { return ""; },
      set href(v: string) { routeOpenedUrl(v); },
    } as { href: string },
  };
  return w;
}

function routeOpenedUrl(raw: string): void {
  if (!raw || raw === "about:blank") return;
  try {
    const u = new URL(raw, window.location.origin);
    if (u.origin === window.location.origin) {
      window.location.assign(bundledHref(u.pathname, u.search, u.hash));
    } else if (u.protocol === "https:" || u.protocol === "http:") {
      openOutside(u.href);
    } else {
      window.location.assign(u.href); // upi:, tel:, mailto: hand to the phone
    }
  } catch { /* unparseable: do nothing rather than open localhost in Chrome */ }
}

function installNativeWindowOpen(): void {
  window.open = ((url?: string | URL) => {
    routeOpenedUrl(url ? String(url) : "");
    return fakeWindow();
  }) as typeof window.open;
}

function installNativeAnchors(): void {
  document.addEventListener("click", (e) => {
    const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
    if (!a || a.hasAttribute("download")) return;
    const href = a.getAttribute("href") || "";
    if (!href || href.startsWith("#")) return;
    let u: URL;
    try { u = new URL(href, window.location.origin); } catch { return; }
    if (u.origin === window.location.origin) {
      // Plain anchors and target="_blank" would load /terms (no such bundled
      // file) or open localhost in Chrome. Load the bundled page instead.
      // Next <Link> clicks are left to the router/RSC intercept above.
      // Normal in-app links are left to the router/RSC intercept above;
      // only new-tab links would escape to Chrome on localhost.
      if (a.target === "_blank") {
        e.preventDefault();
        window.location.assign(bundledHref(u.pathname, u.search, u.hash));
      }
    } else if (a.target === "_blank" && (u.protocol === "https:" || u.protocol === "http:")) {
      e.preventDefault();
      openOutside(u.href);
    }
  }, true);
}
