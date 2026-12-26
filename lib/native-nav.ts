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

import { isNativeShell } from "./app-home.ts";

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
  if (installed || typeof window === "undefined" || !isNativeShell()) return;
  installed = true;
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
