// Bundle the exact main-repo UI into the mobile app (iPhone + Android).
// Run after `npm run build` at repo root. No website is opened:
// Capacitor serves these bundled files inside the app.
import fs from "node:fs";
import path from "node:path";
const root = path.resolve(process.cwd(), "..");
const appHtml = path.join(root, ".next/server/app");
const out = path.join(process.cwd(), "www-bundled");
if (!fs.existsSync(appHtml)) { console.error("Build first: npm run build"); process.exit(1); }
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
// every prerendered page, same markup as main website
for (const f of fs.readdirSync(appHtml, { recursive: true })) {
  const src = path.join(appHtml, String(f));
  if (!fs.statSync(src).isFile() || !String(f).endsWith(".html")) continue;
  const dest = path.join(out, String(f));
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
}
// The screens the app must open with. If one is missing from the bundle the
// phone shows a black screen, so fail the build here instead, loudly.
for (const page of ["dashboard.html", "app-login.html", "m.html"]) {
  if (!fs.existsSync(path.join(out, page))) {
    console.error(`Bundled UI is missing ${page} — the app would open on a black screen. Build stopped.`);
    process.exit(1);
  }
}
// app entry = dashboard (signed out, the same login card shows first)
fs.copyFileSync(path.join(out, "dashboard.html"), path.join(out, "index.html"));
// static chunks + public assets (buddies, logos, icons)
fs.cpSync(path.join(root, ".next/static"), path.join(out, "_next/static"), { recursive: true });
fs.cpSync(path.join(root, "public"), out, { recursive: true });
console.log("Bundled same UI ->", out);
