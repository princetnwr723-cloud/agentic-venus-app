import test from "node:test";
import assert from "node:assert/strict";
// 29 Dec photo: Connectors screen showed the raw secret name
// ("Composio rejected the API key. Check COMPOSIO_API_KEY in the postman
// secrets.") and the agent repeated it in chat, guessing the key was missing
// while health said it was present. 401 (invalid/revoked) and 403 (scoped /
// organization key, wrong project) are different fixes and must not merge.
import { composioRefusedMessage, composioKeyCheck, composioKeyValue, composioKeyLooksReal, handleRequest } from "../../supabase/functions/postman/index.ts";
import { friendlyErrorText } from "../../lib/friendly-error.ts";

test("401 and 403 give different owner fixes, upstream detail kept, no secret name", () => {
  const a = composioRefusedMessage(401, "Invalid API key");
  const b = composioRefusedMessage(403, "Insufficient permissions");
  assert.match(a, /401: Invalid API key/);
  assert.match(a, /replace it with a full project API key/);
  assert.match(b, /403: Insufficient permissions/);
  assert.match(b, /not a scoped or organization key/);
  for (const m of [a, b]) {
    assert.doesNotMatch(m, /COMPOSIO_API_KEY|postman secrets/);
    assert.match(m, /Do not name any secret/);
  }
  // an upstream message naming an env var is sanitized, never repeated
  assert.doesNotMatch(composioRefusedMessage(401, "bad COMPOSIO_API_KEY value"), /COMPOSIO_API_KEY/);
});

test("screen sentence is calm and never shows the secret name", () => {
  const out = friendlyErrorText(new Error("Composio rejected the API key. Check COMPOSIO_API_KEY in the postman secrets."));
  assert.match(out, /Connected apps are paused/);
  assert.doesNotMatch(out, /COMPOSIO_API_KEY|postman|secret/i);
  const out2 = friendlyErrorText(new Error(composioRefusedMessage(403, "Insufficient permissions")));
  assert.match(out2, /Connected apps are paused/);
  assert.doesNotMatch(out2, /403|COMPOSIO|secret/i);
});

test("health check probe distinguishes accepted vs refused, cached, no key leaked", async () => {
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(JSON.stringify({ items: [] }), { status: 200 });
    assert.deepEqual(await composioKeyCheck({ COMPOSIO_API_KEY: "ak_testkey1234567890" }, 1_000_000), { composioKey: "accepted" });
    globalThis.fetch = async () => new Response(JSON.stringify({ error: { message: "Invalid API key" } }), { status: 401 });
    const refused = await composioKeyCheck({ COMPOSIO_API_KEY: "ak_testkey0987654321" }, 1_000_000 + 61_000);
    assert.equal(refused.composioKey, "refused_401");
    assert.ok(!JSON.stringify(refused).includes("ak_testkey0987654321"));
    assert.deepEqual(await composioKeyCheck({}, 1_000_000 + 122_000), { composioKey: "not_configured" });
  } finally { globalThis.fetch = realFetch; }
});

test("plain health shape unchanged without check param", async () => {
  const r = await handleRequest(new Request("https://x.supabase.co/functions/v1/postman/health"), { COMPOSIO_API_KEY: "fake" });
  const j = await r.json();
  assert.equal(j.configured.COMPOSIO_API_KEY, true);
  assert.equal(j.checks, undefined);
});

test("29 Dec deep check: name pasted as value is caught as wrong_format, ak_ line normalized", async () => {
  // upstream masked the stored value as COM**_KEY = name/placeholder, not ak_
  const bad = await composioKeyCheck({ COMPOSIO_API_KEY: "COMPOSIO_API_KEY" }, 2_000_000);
  assert.equal(bad.composioKey, "wrong_format");
  assert.match(bad.detail, /starts with ak_/);
  assert.equal(composioKeyLooksReal("COMPOSIO_API_KEY"), false);
  // a whole pasted env line or quoted value yields the real token
  assert.equal(composioKeyValue("COMPOSIO_API_KEY=ak_abc1234567890XYZ"), "ak_abc1234567890XYZ");
  assert.equal(composioKeyValue('  "ak_abc1234567890XYZ"  '), "ak_abc1234567890XYZ");
  assert.equal(composioKeyLooksReal("COMPOSIO_API_KEY=ak_abc1234567890XYZ"), true);
});
