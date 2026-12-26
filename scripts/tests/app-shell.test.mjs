import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { nativeBounce, WEBSITE_ONLY_PATHS } from "../../lib/app-home.ts";
import { decideBack, registerBackHandler, runBackHandlers } from "../../lib/back-stack.ts";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

// Prince: Android app me website landing page aa gaya.
// 26 Dec: app open -> loading -> direct Main agent chat. The /m chats-list
// screen is no longer the landing; signed-in home is /dashboard everywhere.
test("app never shows the landing page, signed-in home is the Main chat", () => {
  for (const p of WEBSITE_ONLY_PATHS) {
    assert.equal(nativeBounce(p, true), "/dashboard", p);
    assert.equal(nativeBounce(p, false), "/app-login", p);
  }
  assert.equal(nativeBounce("/dashboard", true), null);
  assert.equal(nativeBounce("/app-login", true), "/dashboard");
  assert.equal(nativeBounce("/connectors", true), null);
  const home = read("../../lib/app-home.ts");
  assert.match(home, /if \(isNativeShell\(\)\) return "\/dashboard";/); // appHomePath
  assert.doesNotMatch(home, /return "\/m"/);
  const bridge = read("../../components/NativeBridge.tsx");
  assert.match(bridge, /nativeBounce\(path, !!user\)/);
  // bundled app: no remote website, entry page is the dashboard itself
  const cap = read("../../mobile/capacitor.config.js");
  assert.match(cap, /webDir:"www-bundled"/);
  assert.doesNotMatch(cap, /url:/);
  const bundle = read("../../mobile/scripts/bundle-same-ui.mjs");
  assert.match(bundle, /copyFileSync\(path\.join\(out, "dashboard\.html"\), path\.join\(out, "index\.html"\)\)/);
});

test("no auth redirect sends the app to the website home", () => {
  for (const f of ["app/dashboard/page.tsx", "app/connectors/page.tsx", "components/surfaces/SurfaceShell.tsx"]) {
    const src = read("../../" + f);
    assert.doesNotMatch(src, /router\.(replace|push)\("\/"\)/, f);
    assert.match(src, /signInPath\(\)/, f);
  }
});

// Prince: back karne par app website undo jaisa back hota hai.
test("back closes sheet/drawer first, then previous screen, then leaves", () => {
  assert.deepEqual(decideBack({ overlayOpen: true, history: ["/dashboard"], signedIn: true }), { kind: "close-overlay" });
  assert.deepEqual(
    decideBack({ overlayOpen: false, history: ["/dashboard", "/connectors"], signedIn: true }),
    { kind: "go", path: "/dashboard" },
  );
  assert.deepEqual(decideBack({ overlayOpen: false, history: ["/dashboard"], signedIn: true }), { kind: "leave-app" });
  // signed-in back never lands on landing/login, nor on the old /m list screen
  assert.deepEqual(
    decideBack({ overlayOpen: false, history: ["/", "/app-login", "/m", "/dashboard"], signedIn: true }),
    { kind: "leave-app" },
  );
  assert.deepEqual(
    decideBack({ overlayOpen: false, history: ["/m", "/connectors"], signedIn: true }),
    { kind: "go", path: "/dashboard" },
  );
  assert.deepEqual(
    decideBack({ overlayOpen: false, history: ["/settings"], signedIn: true }),
    { kind: "go", path: "/dashboard" },
  );
  assert.deepEqual(
    decideBack({ overlayOpen: false, history: ["/settings"], signedIn: false }),
    { kind: "go", path: "/app-login" },
  );
});

test("no screen sends a signed-in user to the old /m list landing", () => {
  for (const f of [
    "components/auth/LoginScreen.tsx",
    "app/choose-plan/page.tsx",
    "components/settings/sections.tsx",
    "app/m/welcome/page.tsx",
    "app/m/reliability/page.tsx",
  ]) {
    assert.doesNotMatch(read("../../" + f), /"\/m"/, f);
  }
  // /m itself is a loading screen that redirects to the Main chat;
  // first launch in the app still gets the welcome cards once.
  const m = read("../../app/m/page.tsx");
  assert.match(m, /BuddyLoader/);
  assert.match(m, /router\.replace\("\/dashboard"\)/);
  assert.match(m, /av:welcomed/);
  assert.match(m, /"\/m\/welcome"/);
  assert.doesNotMatch(m, /listChats|New bot/);
  // dashboard opens the Main chat by default, creates it in the app if missing
  const dash = read("../../app/dashboard/page.tsx");
  assert.match(dash, /open\.find\(\(c\) => isMainChat\(c\)\)/);
  assert.match(dash, /isNativeShell\(\) && !mainCreateTriedRef\.current/);
  assert.match(dash, /handleMainChat\(\)\.catch/);
});

test("back handler stack closes topmost first", () => {
  const closed = [];
  const off1 = registerBackHandler(() => closed.push("drawer"));
  const off2 = registerBackHandler(() => closed.push("sheet"));
  assert.equal(runBackHandlers(), true);
  assert.deepEqual(closed, ["sheet"]);
  off2();
  assert.equal(runBackHandlers(), true);
  assert.deepEqual(closed, ["sheet", "drawer"]);
  off1();
  assert.equal(runBackHandlers(), false);
});

test("native back listener replaces WebView history behaviour", () => {
  const native = read("../../lib/native.ts");
  assert.match(native, /addListener\("backButton"/);
  assert.match(native, /minimizeApp/);
  const bridge = read("../../components/NativeBridge.tsx");
  assert.match(bridge, /initNativeBack/);
  assert.match(bridge, /runBackHandlers\(\)/);
});

// Prince tablet: model sheet ke neeche templates ghus rahe, drawer se sheet aadha kata.
test("model sheet portals to body above templates and drawer", () => {
  const sheet = read("../../components/ui/GlassSheet.tsx");
  assert.match(sheet, /createPortal\(/);
  assert.match(sheet, /document\.body/);
  assert.match(sheet, /z-\[120\]/);
  assert.match(sheet, /registerBackHandler\(onClose\)/);
  const sidebar = read("../../components/dashboard/Sidebar.tsx");
  assert.match(sidebar, /registerBackHandler\(closeDrawer\)/);
});
