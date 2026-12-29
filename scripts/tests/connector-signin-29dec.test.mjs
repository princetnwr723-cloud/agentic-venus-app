// Prince's 29 Dec photo: Gmail reconnect opened a black
// "Sign in — AgenticVenus" window and the panel sat on
// "Waiting for sign-in...". Root: the renderer pre-opened a blank
// window, then pointed it at Composio; the desktop shell only lets
// auth hosts navigate inside a child window, so the Composio page
// was silently stopped on the black blank page.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (p) => fs.readFileSync(p, "utf8");

test("PC app never pre-opens a blank window for connector sign-in", () => {
  for (const p of [
    "components/connectors/ComposioHub.tsx",
    "components/dashboard/ConnectCard.tsx",
    "components/onboarding/SetupTools.tsx",
  ]) {
    const src = read(p);
    assert.match(src, /isDesktopShell\(\) \? null : window\.open\("", "_blank"\)/, p);
    assert.match(src, /openConnectSignIn\(r\.url\)/, p);
  }
});

test("connector sign-in opens in the system browser from the PC app", () => {
  const auth = read("lib/auth-providers.ts");
  assert.match(auth, /export async function openConnectSignIn/);
  assert.match(auth, /desk\.openExternal\(url\)/);
  const preload = read("desktop/preload.js");
  assert.match(preload, /openExternal: \(url\) => ipcRenderer\.invoke\("venus:openExternal"/);
  const main = read("desktop/local-main.js");
  assert.match(main, /ipcMain\.handle\("venus:openExternal"/);
  assert.match(main, /u\.protocol !== "https:"/);
  assert.match(main, /shell\.openExternal\(u\.href\)/);
  // the app polls connection state, so browser sign-in turns it green here
  assert.match(read("components/connectors/ComposioHub.tsx"), /setWatch\(\(x\)/);
});

test("child window can never sit black and silent again", () => {
  const main = read("desktop/local-main.js");
  // Composio's own journey may navigate in a child window (older code)
  assert.match(main, /composio\\\.dev/);
  // sign-in window paints white while loading, never black
  assert.match(main, /title: "Sign in — AgenticVenus", backgroundColor: "#ffffff"/);
  // navigation outside auth continues in the system browser, not a dead end
  assert.match(main, /popup navigation outside auth sent to system browser/);
  assert.doesNotMatch(main, /popup navigation outside auth stopped inside app/);
});

test("build version is 1.0.17 everywhere Prince can see it", () => {
  assert.match(read("desktop/package.json"), /"version": "1\.0\.17"/);
  assert.match(read("lib/build-version.ts"), /BUILD_VERSION = "1\.0\.17"/);
});
