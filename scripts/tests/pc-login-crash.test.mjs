import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const main = fs.readFileSync("desktop/local-main.js", "utf8");

test("PC Google login can never take the whole app down (27 Dec night video)", () => {
  // Old Windows GPU drivers black-screen on the popup window.
  assert.match(main, /disableHardwareAcceleration/);
  // Sign-in popup inside the app (1.0.5), independent window, no parent.
  assert.doesNotMatch(main, /parent:\s*win/);
  assert.match(main, /AUTH_POPUP_HOSTS/);
  assert.doesNotMatch(main, /startBrowserLogin/);
  // Clean Chrome UA, no app name for Google to refuse as a webview.
  assert.match(main, /Chrome\/\$\{v\} Safari\/537\.36/);
  // Popup close returns focus to the app, calmly, never quit/loop.
  assert.match(main, /sign-in popup closed/);
  // Main renderer crash reloads login instead of vanishing.
  assert.match(main, /main renderer gone/);
  // All windows closed without tray Quit reopens, never silent quit.
  assert.match(main, /all windows closed without quit/);
  assert.match(main, /uncaughtException/);
});

test("build version is 1.0.8 everywhere Prince can see it", () => {
  assert.match(fs.readFileSync("desktop/package.json", "utf8"), /"version": "1.0.8"/);
  assert.match(fs.readFileSync("lib/build-version.ts", "utf8"), /BUILD_VERSION = "1.0.8"/);
});

test("third-party storage partitioning is off so the Firebase redirect result reaches the app (1.0.7)", () => {
  const main = fs.readFileSync("desktop/local-main.js", "utf8");
  assert.match(main, /ThirdPartyStoragePartitioning/);
  assert.match(main, /PartitionedCookies/);
  assert.match(main, /appendSwitch\(\s*"disable-features"/);
});
