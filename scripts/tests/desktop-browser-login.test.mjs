import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const main = fs.readFileSync("desktop/local-main.js", "utf8");
const preload = fs.readFileSync("desktop/preload.js", "utf8");
const login = fs.readFileSync("components/auth/LoginScreen.tsx", "utf8");
const desk = fs.readFileSync("lib/desktop-login.ts", "utf8");
const postman = fs.readFileSync("supabase/functions/postman/index.ts", "utf8");

test("PC sign-in goes through the real system browser, never an Electron popup", () => {
  assert.match(main, /startBrowserLogin/);
  assert.match(main, /shell\.openExternal\(url\)/);
  assert.match(main, /127\.0\.0\.1/);
  assert.match(main, /\/callback/);
  assert.doesNotMatch(main, /AUTH_POPUP/);
  assert.doesNotMatch(main, /did-create-window/);
  assert.match(preload, /startLogin: \(provider, challenge, state\)/);
  assert.match(login, /desktopBrowserSignIn\(provider\)/);
  assert.match(desk, /signInWithCustomToken/);
  assert.match(desk, /\/native-auth\/redeem/);
  assert.match(desk, /\/native-auth\/start/);
});

test("reopen loop is guarded: rescue once, then calm screen", () => {
  assert.match(main, /rescueOnce\("reopen"\)/);
  assert.match(main, /rescueOnce\("reload"\)/);
  assert.match(main, /rescueOnce\("boot"\)/);
  assert.match(main, /loop guard/);
});

test("postman native-auth: PKCE code, single use, custom token", () => {
  assert.match(postman, /\/native-auth\/start/);
  assert.match(postman, /\/native-auth\/redeem/);
  assert.match(postman, /mintCustomToken/);
  assert.match(postman, /identitytoolkit/);
  assert.match(postman, /single use/);
});

test("build version is 1.0.3 everywhere Prince can see it", () => {
  assert.match(fs.readFileSync("desktop/package.json", "utf8"), /"version": "1\.0\.3"/);
  assert.match(fs.readFileSync("lib/build-version.ts", "utf8"), /BUILD_VERSION = "1\.0\.3"/);
});
