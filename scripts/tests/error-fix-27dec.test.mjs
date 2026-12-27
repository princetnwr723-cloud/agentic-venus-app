// Prince, 27 Dec: "sab fix kro kahi bhi error nahi aana chaahie".
// Guards the error class found on the PC test: black screen, raw technical
// error text, dead buttons, hydration-unsafe first render.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");

test("desktop package carries the bundled server (no black screen)", () => {
  const pkg = JSON.parse(read("desktop/package.json"));
  const res = pkg.build.extraResources;
  assert.ok(res.length >= 3);
  for (const r of res) assert.equal(r.filter[0], "**/*", r.from);
  assert.ok(res.some((r) => r.from.endsWith(".next/standalone")));
  // electron-builder drops node_modules from extraResources unless it has
  // its own entry; without it the packaged server dies: Cannot find module 'next'.
  assert.ok(res.some((r) => r.from.endsWith(".next/standalone/node_modules") && r.to === "app-server/node_modules"));
  // size halka (Prince 27 Dec): ek installer per OS, serverless Chromium bahar
  assert.equal(pkg.build.compression, "maximum");
  assert.deepEqual(pkg.build.electronLanguages, ["en-US"]);
  assert.deepEqual(pkg.build.win.target, [{ target: "nsis", arch: ["x64"] }]);
  assert.ok(JSON.stringify(res).includes("@sparticuz"));
});

test("desktop opens as the app shell, signed out -> login card first", () => {
  const main = read("desktop/local-main.js");
  assert.match(main, /loadURL\(origin \+ "\/app-login"\)/);
  assert.doesNotMatch(main, /dashboard\?app=1/);
  assert.match(read("components/NativeBridge.tsx"), /venusDesktop/);
});

test("desktop start-up survives a slow first open and Retry really restarts", () => {
  const main = read("desktop/local-main.js");
  const preload = read("desktop/preload.js");
  const start = read("desktop/renderer/start.html");
  assert.match(main, /listen\(0, "127\.0\.0\.1"/); // free port, never a tray clash
  assert.match(main, /waitReady\(port, server, 180000\)/); // Defender scan room
  assert.match(main, /attempt <= 3/);
  assert.match(main, /logs.*main\.log/s);
  assert.match(main, /ipcMain\.handle\("venus:retryStart", \(\) => boot\(\)\)/);
  assert.match(preload, /retryStart: \(\) => ipcRenderer\.invoke\("venus:retryStart"\)/);
  assert.match(start, /venusDesktop\.retryStart\(\)/);
  assert.match(start, /\.\.\/build\/icon\.png/);
});

test("real buddy logo is wired into installer, shortcut, taskbar and window", () => {
  const pkg = JSON.parse(read("desktop/package.json"));
  assert.equal(pkg.scripts.postinstall, "node make-icons.js");
  assert.ok(pkg.build.files.includes("build/icon.png"));
  assert.equal(pkg.build.win.icon, "build/icon.ico");
  assert.equal(pkg.build.nsis.installerIcon, "build/icon.ico");
  assert.equal(pkg.build.nsis.uninstallerIcon, "build/icon.ico");
  assert.equal(pkg.build.nsis.installerHeaderIcon, "build/icon.ico");
  assert.equal(pkg.build.mac.icon, "build/icon.icns");
  assert.equal(pkg.build.dmg.icon, "build/icon.icns");
  assert.equal(pkg.build.linux.icon, "build/icon.png");
  assert.match(read("desktop/local-main.js"), /build", "icon\.png/);
  assert.match(read("desktop/make-icons.js"), /icon\.ico/);
  assert.match(read("desktop/make-icons.js"), /icon\.icns/);
});

test("every preload bridge channel has a handler in local-main", () => {
  const preload = read("desktop/preload.js");
  const main = read("desktop/local-main.js");
  const channels = [...preload.matchAll(/ipcRenderer\.(?:invoke|sendSync)\("(venus:[a-zA-Z]+)"/g)].map((m) => m[1]);
  assert.ok(channels.length >= 7);
  for (const c of new Set(channels)) {
    assert.ok(main.includes(`"${c}"`), `missing handler for ${c}`);
  }
});

test("login screen never shows a raw auth code or message", () => {
  const s = read("components/auth/LoginScreen.tsx");
  assert.doesNotMatch(s, /did not finish \(\$\{code\}\)/);
  assert.doesNotMatch(s, /err instanceof Error && !code \? err\.message/);
});

test("no raw error.message reaches the screen in the fixed surfaces", () => {
  for (const f of [
    "components/surfaces/data.ts",
    "components/onboarding/SetupTools.tsx",
    "app/channel-pay/page.tsx",
    "app/tijori/TijoriClient.tsx",
    "components/control/ActivityTab.tsx",
  ]) {
    const s = read(f);
    assert.doesNotMatch(s, /set\w+\((e|err) instanceof Error \? (e|err)\.message/, f);
    assert.doesNotMatch(s, /setMsg\(e\.message\)/, f);
    assert.doesNotMatch(s, /\{r\.error\.message\}/, f);
  }
});

test("loading replay is never a plain black screen", () => {
  const s = read("app/loading.tsx");
  assert.doesNotMatch(s, /bg-\[#0e0e0e\]" aria-hidden/);
  assert.match(s, /role="status"/);
});

test("timers start at 0 so server and first client render match", () => {
  for (const f of [
    "components/dashboard/WorkingBar.tsx",
    "components/agent/AgentDock.tsx",
    "components/dashboard/PayCard.tsx",
    "components/dashboard/StepsPanel.tsx",
  ]) {
    const s = read(f);
    assert.doesNotMatch(s, /useState\(\(\) => Date\.now\(\)\)/, f);
    assert.doesNotMatch(s, /useState\(Date\.now\(\)\)/, f);
  }
});

test("crash card copy is the calm one everywhere", () => {
  assert.doesNotMatch(read("components/ViewErrorBoundary.tsx"), /Something went wrong while loading it/);
});

test("BuddyLoader CSS is a stylesheet, not inline style text (hydration #425)", () => {
  const s = read("components/BuddyLoader.tsx");
  assert.doesNotMatch(s, /<style>/);
  assert.match(s, /buddy-loader\.css/);
  assert.match(read("components/buddy-loader.css"), /\.av-bl-body > img/);
});
