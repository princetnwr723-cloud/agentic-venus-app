import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { bundledHref, isRoutePayloadRequest } from "../../lib/native-nav.ts";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

// Prince, 26 Dec: Android app opened on the orange buddy, then a pure black
// screen. Cause: Next's client router fetched an RSC payload from a server
// that does not exist inside the bundled app, and never recovered.
test("app route changes load the bundled page, not a server payload", () => {
  assert.equal(bundledHref("/app-login"), "/app-login.html");
  assert.equal(bundledHref("/m"), "/m.html");
  assert.equal(bundledHref("/"), "/index.html");
  assert.equal(bundledHref("/dashboard", "?_rsc=abc"), "/dashboard.html");
  assert.equal(bundledHref("/checkout", "?plan=pro&_rsc=abc", "#pay"), "/checkout.html?plan=pro#pay");
  assert.equal(bundledHref("/app-login.html"), "/app-login.html");

  const rsc = new Headers({ RSC: "1" });
  assert.equal(isRoutePayloadRequest("/app-login", "", rsc), true);
  assert.equal(isRoutePayloadRequest("/app-login", "?_rsc=abc", new Headers()), true);
  assert.equal(isRoutePayloadRequest("/api/chat", "", rsc), false);
  assert.equal(isRoutePayloadRequest("/_next/static/chunk.js", "", rsc), false);
  assert.equal(isRoutePayloadRequest("/app-login", "", new Headers()), false);

  // installed before any screen can navigate, and only inside the phone app
  assert.match(read("../../lib/auth-context.tsx"), /installNativeNavigation\(\)/);
  // PHONE only: gating on isNativeShell() also caught the PC app, whose
  // local server has no .html routes — login -> /dashboard.html -> white
  // 404 (Prince, 28 Dec night, 1.0.7).
  assert.match(read("../../lib/native-nav.ts"), /!isPhoneShell\(\)/);
  assert.doesNotMatch(read("../../lib/native-nav.ts"), /!isNativeShell\(\)/);
  // the build itself refuses to ship a bundle missing the opening screens
  assert.match(read("../../mobile/scripts/bundle-same-ui.mjs"), /app-login\.html/);
});
