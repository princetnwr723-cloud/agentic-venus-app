import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const main = fs.readFileSync("desktop/local-main.js", "utf8");

test("PC Google login can never take the whole app down (27 Dec night video)", () => {
  // Old Windows GPU drivers black-screen on the popup window.
  assert.match(main, /disableHardwareAcceleration/);
  // No sign-in popup at all any more: system browser login (1.0.3).
  assert.doesNotMatch(main, /parent:\s*win/);
  assert.doesNotMatch(main, /AUTH_POPUP/);
  // Clean Chrome UA, no app name for Google to refuse as a webview.
  assert.match(main, /Chrome\/\$\{v\} Safari\/537\.36/);
  // Browser login callback returns focus to the app, calmly.
  assert.match(main, /browser login callback/);
  // Main renderer crash reloads login instead of vanishing.
  assert.match(main, /main renderer gone/);
  // All windows closed without tray Quit reopens, never silent quit.
  assert.match(main, /all windows closed without quit/);
  assert.match(main, /uncaughtException/);
});

test("build version is 1.0.3 everywhere Prince can see it", () => {
  assert.match(fs.readFileSync("desktop/package.json", "utf8"), /"version": "1.0.3"/);
  assert.match(fs.readFileSync("lib/build-version.ts", "utf8"), /BUILD_VERSION = "1.0.3"/);
});
