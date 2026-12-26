import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";

const read = (p) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");

test("login is direct: native sheet in app, postman nowhere in login", () => {
  const native = read("lib/native.ts");
  assert.match(native, /registerPlugin<FirebaseAuthPlugin>\("FirebaseAuthentication"\)/);
  assert.match(native, /signInWithGoogle\(\)/);
  assert.match(native, /signInWithCredential\(auth, credential\)/);
  assert.doesNotMatch(native, /native-login|auth\/redeem|postmanUrl/);
  const worker = read("postman/worker.mjs");
  assert.doesNotMatch(worker, /native-login|auth\/start|auth\/redeem|checkout-done|FIREBASE_API_KEY/);
  assert.match(worker, /\/checkout/);
  assert.match(worker, /\/whop\/webhook/);
  assert.match(worker, /\/billing\/state/);
  assert.match(worker, /\/resend\/webhook/);
  assert.equal(existsSync(new URL("../../app/native-login/page.tsx", import.meta.url)), false);
  const cfg = read("mobile/capacitor.config.js");
  assert.match(cfg, /FirebaseAuthentication:\{skipNativeAuth:true/);
  const pkg = JSON.parse(read("mobile/package.json"));
  assert.ok(pkg.dependencies["@capacitor-firebase/authentication"]);
  assert.match(read("mobile/scripts/prepare-android.mjs"), /rgcfaIncludeGoogle = true/);
});

test("build stops unless google-services.json matches this app + SHA-1", () => {
  const prep = read("mobile/scripts/prepare-android.mjs");
  assert.match(prep, /google-services\.json is missing in this build/);
  assert.match(prep, /client_type === 3/);
  assert.match(prep, /client_type === 1/);
  assert.match(prep, /b53fe3baef1e98f5afeb5e1e0e6ff1189e90e836/);
  assert.match(prep, /com\.google\.gms\.google-services/);
  assert.match(prep, /process\.exit\(1\)/);
  const native = read("lib/native.ts");
  assert.match(native, /nativeLoginError/);
  assert.doesNotMatch(read("components/auth/LoginScreen.tsx"), /default: return "Something went wrong\. Try again\.";/);
});
