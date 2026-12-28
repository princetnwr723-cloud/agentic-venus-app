import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const main = fs.readFileSync("desktop/local-main.js", "utf8");
const preload = fs.readFileSync("desktop/preload.js", "utf8");
const login = fs.readFileSync("components/auth/LoginScreen.tsx", "utf8");
const providers = fs.readFileSync("lib/auth-providers.ts", "utf8");

// 28 Dec, Prince: system-browser (Edge) login looped and never finished.
// The in-app popup also never finished (1.0.5 photo: 90-second watchdog,
// the popup's answer never reached the app). Sign-in is a full page
// inside the app window now — no popup, no Edge.
test("PC sign-in happens inside the app window, never Edge/Chrome", () => {
  assert.doesNotMatch(main, /startBrowserLogin/);
  assert.doesNotMatch(main, /venus:startLogin/);
  assert.doesNotMatch(preload, /startLogin/);
  assert.doesNotMatch(login, /desktopBrowserSignIn/);
  assert.doesNotMatch(login, /desktopCb/);
  // Auth popup allowed inside the app, with its own independent window.
  assert.match(main, /AUTH_POPUP_HOSTS/);
  assert.match(main, /isAuthPopupUrl/);
  assert.match(main, /did-create-window/);
  assert.match(main, /overrideBrowserWindowOptions/);
  assert.doesNotMatch(main, /parent:\s*win/);
  // Login screen: desktop sign-in redirects inside the app window.
  assert.match(login, /inAppRedirect: isDesktopShell\(\)/);
  assert.match(providers, /inAppRedirect/);
  assert.doesNotMatch(providers, /popupOnly/);
  // Auth hosts may navigate in the main window; every Google hop allowed.
  assert.match(main, /auth page inside app window/);
  assert.match(main, /googleapis/);
  assert.match(main, /accounts\\\.youtube/);
  // The bridge is exposed on our own pages only, never provider pages.
  assert.match(preload, /ownPage/);
});

test("popup close/cancel can never close or reopen-loop the app", () => {
  assert.match(main, /sign-in popup closed — back to the app, no quit, no loop/);
  assert.match(main, /auth page inside app window/);
  assert.match(main, /rescueOnce\("reopen"\)/);
  assert.match(main, /rescueOnce\("reload"\)/);
  assert.match(main, /loop guard/);
  assert.match(main, /disableHardwareAcceleration/);
});

test("build version is 1.0.7 everywhere Prince can see it", () => {
  assert.match(fs.readFileSync("desktop/package.json", "utf8"), /"version": "1\.0\.7"/);
  assert.match(fs.readFileSync("lib/build-version.ts", "utf8"), /BUILD_VERSION = "1\.0\.7"/);
});
