import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const src = readFileSync(new URL("../../lib/download-links.ts", import.meta.url), "utf8");
test("download links point at verified desktop-v0.1.0 assets", () => {
  for (const a of ["AgenticVenus-0.1.0-win-x64.exe","AgenticVenus-0.1.0-mac-arm64.dmg","AgenticVenus-0.1.0-mac-x64.dmg","AgenticVenus-0.1.0-linux-x86_64.AppImage"])
    assert.ok(src.includes(a), a);
  assert.ok(src.includes("princetnwr723-cloud/Agentic-Venus/releases/download/"));
  assert.ok(!src.includes("AgenticVenus/releases"), "repo name needs the hyphen");
  // current buttons must not point at arm files that do not exist yet
  assert.ok(!src.includes("${BASE}/AgenticVenus-0.1.0-win-arm64"), "no v0.1.0 arm build");
  assert.ok(src.includes("SUPPORTED_SYSTEMS") && src.includes("Windows 10 or 11") && src.includes("macOS 11 or later"));
});
test("every download surface uses the shared links, no Coming soon", () => {
  for (const f of ["app/venus-dive/page.tsx","components/landing2/data.ts","components/settings/sections.tsx"])
    assert.ok(readFileSync(new URL("../../"+f, import.meta.url),"utf8").includes("DOWNLOAD_LINKS"), f);
  for (const f of ["app/venus-dive/page.tsx","components/landing2/Lower.tsx","components/venus-dive/VenusDiveDemo.tsx"]) {
    const s = readFileSync(new URL("../../"+f, import.meta.url),"utf8");
    assert.ok(!s.includes("Coming soon"), f);
  }
});

test("no Android APK download surface: Venus Dive is PC-only", () => {
  assert.ok(!src.includes("NEXT_PUBLIC_DOWNLOAD_ANDROID_URL"), "no APK env link");
  assert.ok(!src.includes("ANDROID_APK_READY"), "no APK ready flag");
  assert.ok(!/releases\/download\/[^"'\s]*\.apk/.test(src), "no hardcoded APK download URL");
  for (const f of ["app/venus-dive/page.tsx","components/landing2/Lower.tsx"]) {
    const s = readFileSync(new URL("../../"+f, import.meta.url),"utf8");
    assert.ok(!s.includes("ANDROID_APK_READY"), f);
    assert.ok(!/Download Android APK|Download APK/.test(s), `${f}: no APK button`);
  }
});

test("desktop build stays light: one installer per OS, split Mac builds", () => {
  const pkg = JSON.parse(readFileSync(new URL("../../desktop/package.json", import.meta.url), "utf8"));
  // Prince, 27 Dec: 600MB bundle ko 200MB ke andar rakho. Ek Windows x64
  // installer, ek Linux x64 AppImage; Mac par arm64 + x64 alag dmg.
  assert.deepEqual(pkg.build.win.target, [{ target: "nsis", arch: ["x64"] }]);
  const mac = JSON.stringify(pkg.build.mac);
  assert.ok(mac.includes('"arm64"') && mac.includes('"x64"') && mac.includes('"dmg"'), mac);
  assert.ok(!mac.includes('"universal"'), mac);
  assert.equal(pkg.build.mac.minimumSystemVersion, "11.0");
  assert.deepEqual(pkg.build.linux.target, [{ target: "AppImage", arch: ["x64"] }]);
  const wf = readFileSync(new URL("../../.github/workflows/desktop-release.yml", import.meta.url), "utf8");
  assert.ok(wf.includes("desktop/dist/*.exe") && wf.includes("desktop/dist/*.dmg") && wf.includes("desktop/dist/*.AppImage"));
  assert.ok(wf.includes("windows-latest") && wf.includes("macos-latest"));
});
