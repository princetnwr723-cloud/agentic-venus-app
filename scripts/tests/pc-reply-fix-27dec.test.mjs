// PC app reply/connectors/buddies regression guard (Prince's laptop, 27 Dec):
// the installed PC app must be recognised as an app shell (direct chat on the
// user's key + Supabase postman), never the website /api path that demands
// owner server-auth secrets. Technical error copy never reaches the screen,
// the Fix-it tray shows one calm card, and buddies are embedded in the app.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");

test("desktop shell detection exists and joins the app shell", () => {
  const home = read("lib/app-home.ts");
  assert.match(home, /export function isDesktopShell/);
  assert.match(home, /venusDesktop/);
  assert.match(home, /Electron\\\//);
  assert.match(home, /return isPhoneShell\(\) \|\| isDesktopShell\(\)/);
});

test("phone-only checks stay phone-only (Venus Dive lives on PC)", () => {
  assert.match(read("components/dashboard/Sidebar.tsx"), /isPhoneShell/);
  assert.match(read("components/dashboard/SettingsModal.tsx"), /isPhoneShell/);
  assert.match(read("lib/native.ts"), /isPhoneShell/);
});

test("server-auth jargon never reaches the screen", () => {
  const friendly = read("lib/friendly-error.ts");
  assert.match(friendly, /server auth is not configured/);
  assert.match(friendly, /FIREBASE_\[A-Z_\]\+/);
  assert.match(read("lib/reply-guard-core.ts"), /the connection needs a moment/);
});

test("Fix-it tray shows one calm card, no stack", () => {
  const tray = read("components/autorepair/AutoRepair.tsx");
  assert.match(tray, /failures\.slice\(0, 1\)/);
  assert.doesNotMatch(tray, /more ·/);
});

test("buddies are embedded, no /buddies/ file path in render code", () => {
  assert.doesNotMatch(read("lib/buddies.ts"), /href="\/buddies\//);
  assert.doesNotMatch(read("components/BuddyLoader.tsx"), /src="\/buddies\//);
  const imgs = read("lib/buddy-images.ts");
  assert.match(imgs, /data:image\/webp;base64,/);
});
