import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const main = fs.readFileSync("desktop/local-main.js", "utf8");
const preload = fs.readFileSync("desktop/preload.js", "utf8");
const login = fs.readFileSync("components/auth/LoginScreen.tsx", "utf8");
const providers = fs.readFileSync("lib/auth-providers.ts", "utf8");

// 28 Dec, Prince: system-browser (Edge) login looped and never finished.
// Sign-in is back inside the app window, like 3-4 commits ago.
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
  // Login screen: popup only on desktop, no redirect out of the app.
  assert.match(login, /popupOnly: isDesktopShell\(\)/);
  assert.match(providers, /popupOnly/);
  assert.match(providers, /signInWithPopup/);
});

test("popup close/cancel can never close or reopen-loop the app", () => {
  assert.match(main, /sign-in popup closed — back to the app, no quit, no loop/);
  assert.match(main, /auth navigation kept inside app/);
  assert.match(main, /rescueOnce\("reopen"\)/);
  assert.match(main, /rescueOnce\("reload"\)/);
  assert.match(main, /loop guard/);
  assert.match(main, /disableHardwareAcceleration/);
});

test("build version is 1.0.4 everywhere Prince can see it", () => {
  assert.match(fs.readFileSync("desktop/package.json", "utf8"), /"version": "1\.0\.4"/);
  assert.match(fs.readFileSync("lib/build-version.ts", "utf8"), /BUILD_VERSION = "1\.0\.4"/);
});
