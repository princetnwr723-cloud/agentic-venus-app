import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (p) => fs.readFileSync(new URL("../../" + p, import.meta.url), "utf8");

test("auto updater is automatic, plus Settings button on demand (30 Dec)", () => {
  const src = read("desktop/lib/auto-update.js");
  assert.match(src, /autoDownload = true/);
  assert.match(src, /autoInstallOnAppQuit = true/);
  assert.match(src, /checkForUpdates/);
  assert.match(src, /quitAndInstall\(false, true\)/); // only from the Settings button, never mid-work
});

test("desktop package publishes to GitHub releases, one-click NSIS", () => {
  const pkg = JSON.parse(read("desktop/package.json"));
  assert.ok(pkg.dependencies["electron-updater"]);
  assert.equal(pkg.build.publish[0].provider, "github");
  assert.equal(pkg.build.publish[0].repo, "agentic-venus-app");
  assert.equal(pkg.build.nsis.oneClick, true);
});

test("main wires auto update and version matches", () => {
  assert.match(read("desktop/local-main.js"), /setupAutoUpdate\(app, log,/);
  const pkg = JSON.parse(read("desktop/package.json"));
  assert.ok(read("lib/build-version.ts").includes(`"${pkg.version}"`));
});
