import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// The PC window must fit the screen it opens on. A fixed 1440x900 window
// on a 1366x768 laptop at 125%/150% scaling hung off both edges and the
// login layout looked cut (Prince's video, 27 Dec).
const src = readFileSync(new URL("../../desktop/local-main.js", import.meta.url), "utf8");
const match = src.match(/function windowBounds\(workArea\) \{[\s\S]*?\n\}/);
assert.ok(match, "windowBounds exists in desktop/local-main.js");
const windowBounds = eval(`(${match[0].replace("function windowBounds", "function")})`);

test("1366x768 at 125% scaling: window fits work area and maximises", () => {
  const b = windowBounds({ x: 0, y: 0, width: 1093, height: 574 });
  assert.ok(b.width <= 1093 && b.height <= 574);
  assert.equal(b.maximize, true);
});

test("1366x768 at 150% scaling: window fits work area and maximises", () => {
  const b = windowBounds({ x: 0, y: 0, width: 910, height: 472 });
  assert.ok(b.width <= 910 && b.height <= 472);
  assert.equal(b.maximize, true);
});

test("1366x768 at 100%: window fits and maximises", () => {
  const b = windowBounds({ x: 0, y: 0, width: 1366, height: 728 });
  assert.ok(b.width <= 1366 && b.height <= 728);
  assert.equal(b.maximize, true);
});

test("big screen: ideal 1440x900 centred, no maximise", () => {
  const b = windowBounds({ x: 0, y: 0, width: 1920, height: 1040 });
  assert.equal(b.width, 1440);
  assert.equal(b.height, 900);
  assert.equal(b.x, 240);
  assert.equal(b.y, 70);
  assert.equal(b.maximize, false);
});

test("second monitor offset: window stays inside that work area", () => {
  const b = windowBounds({ x: 1920, y: 0, width: 1366, height: 728 });
  assert.ok(b.x >= 1920 && b.x + b.width <= 1920 + 1366);
  assert.ok(b.y >= 0 && b.y + b.height <= 728);
});

test("no fixed 1440x900 window size left in openMain", () => {
  assert.ok(!/width: 1440, height: 900/.test(src));
  assert.ok(/minWidth: 380/.test(src));
});

// Continue with Google opened a popup that closed at once (27 Dec video):
// the app origin was http://127.0.0.1:<port>, which Firebase Auth does not
// authorize for sign-in popups. localhost is authorized by default.
test("app origin is localhost so Firebase sign-in popup can finish", () => {
  assert.ok(/origin = `http:\/\/localhost:\$\{port\}`/.test(src));
  assert.ok(!/origin = `http:\/\/127\.0\.0\.1/.test(src));
});

test("sign-in popup gets Chrome UA, fits screen, redirect fallback allowed", () => {
  assert.ok(/did-create-window/.test(src));
  assert.ok(/overrideBrowserWindowOptions/.test(src));
  assert.ok(/!AUTH_POPUP\.test\(url\)/.test(src)); // will-navigate lets auth pages load
});
