import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (p) => fs.readFileSync(new URL("../../" + p, import.meta.url), "utf8");

test("auto updater is automatic, no installer button", () => {
  const src = read("desktop/lib/auto-update.js");
  assert.match(src, /autoDownload = true/);
  assert.match(src, /autoInstallOnAppQuit = true/);
  assert.match(src, /checkForUpdates/);
  assert.doesNotMatch(src, /quitAndInstall\(\)/); // never forces mid-work restart
});

test("desktop package publishes to GitHub releases, one-click NSIS", () => {
  const pkg = JSON.parse(read("desktop/package.json"));
  assert.ok(pkg.dependencies["electron-updater"]);
  assert.equal(pkg.build.publish[0].provider, "github");
  assert.equal(pkg.build.publish[0].repo, "agentic-venus-app");
  assert.equal(pkg.build.nsis.oneClick, true);
});

test("main wires auto update and version matches", () => {
  assert.match(read("desktop/local-main.js"), /setupAutoUpdate\(app, log\)/);
  const pkg = JSON.parse(read("desktop/package.json"));
  assert.ok(read("lib/build-version.ts").includes(`"${pkg.version}"`));
});
