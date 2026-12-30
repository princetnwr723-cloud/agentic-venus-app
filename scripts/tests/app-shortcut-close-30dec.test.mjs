import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";

const read = (p) => fs.readFileSync(new URL("../../" + p, import.meta.url), "utf8");
const require = createRequire(import.meta.url);

test("NSIS shortcut explicit: desktop + Start menu pakka", () => {
  const pkg = JSON.parse(read("desktop/package.json"));
  const nsis = pkg.build.nsis;
  assert.equal(nsis.oneClick, true);
  assert.equal(nsis.perMachine, false);
  assert.equal(nsis.createDesktopShortcut, "always");
  assert.equal(nsis.createStartMenuShortcut, true);
  assert.equal(nsis.shortcutName, "AgenticVenus");
  assert.equal(nsis.runAfterFinish, true);
  assert.equal(nsis.deleteAppDataOnUninstall, false);
});

test("X dabane par app sach me band, tray me chhupta nahi", () => {
  const src = read("desktop/local-main.js");
  assert.match(src, /win\.on\("close", \(\) => \{ quitting = true; app\.quit\(\); \}\)/);
  assert.doesNotMatch(src, /win\.hide\(\)/);
  assert.match(src, /ensureWindowsShortcuts\(app, shell, log\)/);
  assert.match(src, /setAppUserModelId\("app\.agenticvenus\.desktop"\)/);
});

test("missing shortcut self-heal: desktop + Start menu dono bante hain", () => {
  const { ensureWindowsShortcuts } = require("../../desktop/lib/shortcuts.js");
  const made = [];
  const app = {
    isPackaged: true,
    getPath: (name) =>
      name === "desktop" ? "C:\\Users\\Prince\\Desktop" : "C:\\Users\\Prince\\AppData\\Roaming",
  };
  const shell = {
    writeShortcutLink: (linkPath, op, opts) => {
      made.push({ linkPath, op, opts });
      return true;
    },
  };
  const result = ensureWindowsShortcuts(app, shell, () => {}, {
    platform: "win32",
    execPath: "C:\\Users\\Prince\\AppData\\Local\\Programs\\AgenticVenus\\AgenticVenus.exe",
    existsSync: () => false,
    mkdirSync: () => {},
  });
  assert.equal(result.length, 2);
  assert.ok(made[0].linkPath.endsWith("AgenticVenus.lnk"));
  assert.ok(made[1].linkPath.includes("Start Menu"));
  assert.equal(made[0].opts.appUserModelId, "app.agenticvenus.desktop");
});

test("shortcut pehle se hai to dobara nahi banta, Linux par kuch nahi", () => {
  const { ensureWindowsShortcuts } = require("../../desktop/lib/shortcuts.js");
  const app = { isPackaged: true, getPath: () => "C:\\X" };
  let calls = 0;
  const shell = { writeShortcutLink: () => { calls++; return true; } };
  assert.deepEqual(
    ensureWindowsShortcuts(app, shell, () => {}, {
      platform: "win32", execPath: "C:\\X\\AgenticVenus.exe",
      existsSync: () => true, mkdirSync: () => {},
    }),
    []
  );
  assert.deepEqual(
    ensureWindowsShortcuts(app, shell, () => {}, {
      platform: "linux", execPath: "/usr/bin/x",
      existsSync: () => false, mkdirSync: () => {},
    }),
    []
  );
  assert.equal(calls, 0);
});

test("version 1.0.20 har jagah ek", () => {
  const pkg = JSON.parse(read("desktop/package.json"));
  assert.equal(pkg.version, "1.0.20");
  assert.ok(read("lib/build-version.ts").includes('"1.0.20"'));
});
