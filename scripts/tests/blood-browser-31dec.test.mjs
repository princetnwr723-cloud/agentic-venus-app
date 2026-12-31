// Blood Browser behind one web door (Prince, 31 Dec 2026):
// public research -> fast reader, login/click/payment -> cloud browser,
// email/calendar -> Composio, local folder -> Venus Harness. The model
// never sees Blood's own tools, so it cannot get confused.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { routeWebTask, bloodConfig, isPublicPageUrl, bloodNeedsFallback, formatBloodPage } from "../../lib/web-router-core.ts";
import { bloodRead, bloodReadMany, bloodStatus, resetBloodStateForTest } from "../../lib/blood-browser-server.ts";
import { bloodConfigPure, bloodPublicUrlPure, bloodNeedsFallbackPure, handleRequest } from "../../supabase/functions/postman/index.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

test("router: one door, right engine, agent cannot confuse tools", () => {
  assert.equal(routeWebTask("Delhi ke 20 hotels compare karo, price rating location").engine, "blood");
  assert.equal(routeWebTask("Compare these three product prices").door, "web.search → web.read");
  assert.equal(routeWebTask("Sabse sasta wala book kar do").engine, "cloud");
  assert.equal(routeWebTask("Login karke checkout karo").engine, "cloud");
  assert.equal(routeWebTask("Meri email check karo").engine, "composio");
  assert.equal(routeWebTask("Check my calendar for tomorrow").engine, "composio");
  assert.equal(routeWebTask("Mere folder me login bug fix karo").engine, "harness");
  assert.equal(routeWebTask("anything", { harnessChosen: true }).engine, "harness");
  assert.equal(routeWebTask("hi").engine, "none");
  assert.equal(routeWebTask("Read https://example.com/pricing").engine, "blood");
});

test("config: kill switch, token never in URL, private pages refused", () => {
  assert.equal(bloodConfig({}).enabled, false);
  assert.equal(bloodConfig({ BLOOD_BROWSER_URL: "https://blood.example.com", BLOOD_BROWSER_ENABLED: "false" }).enabled, false);
  assert.equal(bloodConfig({ BLOOD_BROWSER_URL: "https://user:pass@blood.example.com" }).enabled, false);
  const ok = bloodConfig({ BLOOD_BROWSER_URL: "https://blood.example.com/", BLOOD_BROWSER_TOKEN: "x" });
  assert.equal(ok.enabled, true);
  assert.equal(ok.url, "https://blood.example.com");
  assert.equal(ok.hasToken, true);
  assert.equal(isPublicPageUrl("https://example.com/a"), true);
  assert.equal(isPublicPageUrl("http://127.0.0.1/admin"), false);
  assert.equal(isPublicPageUrl("http://169.254.169.254/latest/meta-data"), false);
  assert.equal(isPublicPageUrl("https://localhost:9222"), false);
  // postman mirror agrees
  assert.equal(bloodConfigPure({ BLOOD_BROWSER_URL: "https://blood.example.com" }).enabled, true);
  assert.equal(bloodPublicUrlPure("http://10.0.0.5/"), false);
});

test("fallback: blocked, login-walled, empty and error pages never pass as content", () => {
  const good = "# Hotel\n" + "price rating location ".repeat(30);
  assert.equal(bloodNeedsFallback({ status: 200, text: good }), false);
  assert.equal(bloodNeedsFallback({ status: 403, text: good }), true);
  assert.equal(bloodNeedsFallback({ status: 200, text: "Sign in to continue" }), true);
  assert.equal(bloodNeedsFallback({ status: 200, text: "tiny" }), true);
  assert.equal(bloodNeedsFallback({ error: "boom", text: good }), true);
  assert.equal(bloodNeedsFallbackPure(429, good, ""), true);
  assert.match(formatBloodPage("https://example.com", good), /^SOURCE: https:\/\/example\.com\nREADER: Blood Browser/);
});

test("client: markdown envelope, source link, cache, no cookies/session sent", async () => {
  const realFetch = globalThis.fetch;
  const calls = [];
  process.env.BLOOD_BROWSER_URL = "https://blood.example.com";
  process.env.BLOOD_BROWSER_TOKEN = "test-token";
  delete process.env.BLOOD_BROWSER_ENABLED;
  resetBloodStateForTest();
  globalThis.fetch = async (url, init) => {
    calls.push([String(url), init]);
    return new Response(JSON.stringify({
      status: 200,
      content: "# Pricing\n" + "Pro plan details and limits. ".repeat(20),
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const one = await bloodRead("https://example.com/pricing", 4500);
    assert.match(one, /SOURCE: https:\/\/example\.com\/pricing/);
    assert.match(one, /READER: Blood Browser/);
    const again = await bloodRead("https://example.com/pricing", 4500);
    assert.equal(again, one);
    assert.equal(calls.length, 1); // cache: same page is not read twice
    assert.equal(calls[0][0], "https://blood.example.com/v1/markdown");
    assert.equal(calls[0][1].headers.Authorization, "Bearer test-token");
    const body = JSON.parse(calls[0][1].body);
    assert.equal(body.url, "https://example.com/pricing");
    assert.equal(body.cookies, undefined);
    assert.equal(body.session, undefined);
    assert.equal(body.headers, undefined);
    const many = await bloodReadMany(["https://a.example.com", "https://b.example.com"], 3000);
    assert.equal(many.length, 2);
    assert.ok(many.every((m) => m && m.includes("SOURCE:")));
    assert.equal(bloodStatus().enabled, true);
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.BLOOD_BROWSER_URL;
    delete process.env.BLOOD_BROWSER_TOKEN;
    resetBloodStateForTest();
  }
});

test("client: kill switch and failures return null so the old reader serves", async () => {
  const realFetch = globalThis.fetch;
  process.env.BLOOD_BROWSER_URL = "https://blood.example.com";
  process.env.BLOOD_BROWSER_ENABLED = "false";
  resetBloodStateForTest();
  let called = 0;
  globalThis.fetch = async () => { called += 1; throw new Error("down"); };
  try {
    assert.equal(await bloodRead("https://example.com"), null);
    assert.equal(called, 0); // kill switch: service is not even called
    delete process.env.BLOOD_BROWSER_ENABLED;
    assert.equal(await bloodRead("https://example.com"), null); // failure -> fallback, never throw
    assert.equal(await bloodRead("http://127.0.0.1/admin"), null); // private: refused before fetch
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.BLOOD_BROWSER_URL;
    delete process.env.BLOOD_BROWSER_ENABLED;
    resetBloodStateForTest();
  }
});

test("one door in app + always-on: web.read urls, router prompt, cloud fallback", async () => {
  const plugins = read("lib/tools/plugins.ts");
  assert.match(plugins, /name: "web\.read"/);
  assert.match(plugins, /urls\?:string\[\]/);
  assert.match(plugins, /webReadMany\(urls, 3000\)/);
  assert.doesNotMatch(plugins, /blood\./); // no Blood tool names for the model
  const web = read("lib/web-tools-server.ts");
  assert.match(web, /bloodRead\(u\.toString\(\), maxChars\)/);
  assert.match(web, /export async function webReadMany/);
  assert.match(read("lib/tools/prompt.ts"), /ONE WEB DOOR, ROUTER BEHIND IT/);
  assert.match(read("lib/agent/worker.ts"), /ONE WEB DOOR, ROUTER BEHIND IT/);

  const postman = read("supabase/functions/postman/index.ts");
  assert.match(postman, /"- web\.read \{url\} or \{urls:\[\.\.\.up to 8\]\}/);
  assert.match(postman, /READER: Cloud browser \(fallback\)/);
  assert.match(postman, /"BLOOD_BROWSER_URL", "BLOOD_BROWSER_TOKEN", "BLOOD_BROWSER_ENABLED"/);
  assert.match(postman, /bloodBrowser: \{ configured: blood\.enabled/);

  // health reports configured state only, never the token value
  const r = await handleRequest(new Request("https://x.supabase.co/functions/v1/postman/health"),
    { BLOOD_BROWSER_URL: "https://blood.example.com", BLOOD_BROWSER_TOKEN: "never-show-me" });
  const j = await r.json();
  assert.equal(j.bloodBrowser.configured, true);
  assert.equal(j.bloodBrowser.hasToken, true);
  assert.ok(!JSON.stringify(j).includes("never-show-me"));

  // deployment pack + kill switch documented for Prince
  assert.match(read("services/blood-browser/docker-compose.yml"), /ghcr\.io\/context-dot-dev\/blood-browser/);
  assert.match(read("services/blood-browser/docker-compose.yml"), /read_only: true/);
  assert.match(read("services/blood-browser/README-Prince.md"), /BLOOD_BROWSER_ENABLED=false/);
  assert.match(read(".env.example"), /BLOOD_BROWSER_URL=/);
});

test("version is 1.0.32 everywhere Prince looks", () => {
  assert.match(read("desktop/package.json"), /"version": "1\.0\.32"/);
  assert.match(read("lib/build-version.ts"), /BUILD_VERSION = "1\.0\.32"/);
});
