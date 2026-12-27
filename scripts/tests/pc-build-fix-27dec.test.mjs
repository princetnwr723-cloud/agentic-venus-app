import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const read = (p) => fs.readFileSync(new URL("../../" + p, import.meta.url), "utf8");

test("PC app (Electron) is recognised as the app shell", () => {
  assert.match(read("lib/app-home.ts"), /venusDesktop/);
  assert.match(read("desktop/local-main.js"), /app-login\?app=1/);
});
test("buddies and logo are embedded, not file paths", () => {
  assert.match(read("lib/buddies.ts"), /buddyImage\(pic\.file\)/);
  assert.match(read("components/BuddyLoader.tsx"), /buddyImage\("loader-body"\)/);
  assert.match(read("components/Logo.tsx"), /LOGO_IMAGE/);
  assert.ok((read("lib/buddy-images.ts").match(/data:image/g) || []).length >= 200);
});
test("build version is visible and matches the desktop package", () => {
  const v = read("lib/build-version.ts").match(/BUILD_VERSION = "([\d.]+)"/)[1];
  assert.equal(JSON.parse(read("desktop/package.json")).version, v);
  assert.match(read("components/auth/LoginScreen.tsx"), /BUILD_LABEL/);
});
