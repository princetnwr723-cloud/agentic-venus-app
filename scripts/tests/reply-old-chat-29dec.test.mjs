// 29 Dec: Prince — "new chats me ai work kr raha hai old me nahi".
// Old chats sent their whole history in every request and the provider
// call failed (503) or crawled. History sent is now bounded, a busy model
// retries and falls back to a sibling model on the same key, and the
// Settings "Test AI" step is gone (key works right after Save).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { boundHistory, buildDirectRequest, directChat, directChatStream, fallbackModels } from "../../lib/direct-chat.ts";

const KEY = "AIzaSyFAKEKEYFORTESTS000000000000000";

test("boundHistory: giant old chat is trimmed to the newest messages", () => {
  const msgs = [];
  for (let i = 0; i < 400; i++) msgs.push({ role: i % 2 ? "assistant" : "user", content: `message ${i} ` + "x".repeat(1000) });
  msgs.push({ role: "user", content: "hlo" });
  const kept = boundHistory(msgs);
  const total = kept.reduce((n, m) => n + m.content.length, 0);
  assert.ok(total <= 95_000, `sent history ${total} chars is bounded`);
  assert.equal(kept[kept.length - 1].content, "hlo");
  assert.equal(kept[0].role, "user");
});

test("boundHistory: same-role neighbours merge, empties drop, giant single shrinks", () => {
  const kept = boundHistory([
    { role: "assistant", content: "old reply" },
    { role: "user", content: "" },
    { role: "user", content: "one" },
    { role: "user", content: "two" },
    { role: "assistant", content: "y".repeat(50_000) },
    { role: "user", content: "hlo" },
  ]);
  assert.equal(kept[0].role, "user");
  assert.ok(kept.some((m) => m.content.includes("one") && m.content.includes("two")));
  assert.ok(kept.every((m) => m.content.length <= 12_100));
});

test("gemini request from an old chat stays bounded", () => {
  const msgs = [{ role: "system", content: "You are Main." }];
  for (let i = 0; i < 300; i++) msgs.push({ role: i % 2 ? "assistant" : "user", content: "z".repeat(2000) });
  msgs.push({ role: "user", content: "hlo" });
  const req = buildDirectRequest("gemini", KEY, "gemini-3.5-flash", msgs, true);
  assert.ok(JSON.stringify(req.body).length < 130_000);
  assert.match(req.url, /gemini-3\.5-flash:streamGenerateContent/);
});

test("fallbackModels: flash -> lite -> stable flash; refused key never falls back", async () => {
  assert.deepEqual(fallbackModels("gemini", "gemini-3.5-flash").slice(0, 2), ["gemini-3.5-flash", "gemini-3.5-flash-lite"]);
  let calls = 0;
  const badKey = async () => { calls++; return new Response(JSON.stringify({ error: { message: "bad key" } }), { status: 403 }); };
  await assert.rejects(
    () => directChat({ provider: "gemini", apiKey: KEY, model: "gemini-3.5-flash", messages: [{ role: "user", content: "hlo" }], fetchImpl: badKey, retryDelayMs: 1 }),
    /refused this API key/,
  );
  assert.equal(calls, 1);
});

test("busy model (503) falls back to sibling model and reply comes", async () => {
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(String(url));
    if (String(url).includes("gemini-3.5-flash:")) return new Response(JSON.stringify({ error: { message: "overloaded" } }), { status: 503 });
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "Hello Prince" }] } }] }), { status: 200 });
  };
  const reply = await directChat({
    provider: "gemini", apiKey: KEY, model: "gemini-3.5-flash",
    messages: [{ role: "user", content: "hlo" }], fetchImpl, retryDelayMs: 1,
  });
  assert.equal(reply, "Hello Prince");
  assert.ok(seen.some((u) => u.includes("gemini-3.5-flash-lite")), "lite sibling was tried");
});

test("stream 503 before any text falls back too", async () => {
  const fetchImpl = async (url) => {
    if (String(url).includes("gemini-3.5-flash:")) return new Response("{}", { status: 503 });
    return new Response('data: {"candidates":[{"content":{"parts":[{"text":"Hi there"}]}}]}\n', { status: 200 });
  };
  let shown = "";
  const full = await directChatStream({
    provider: "gemini", apiKey: KEY, model: "gemini-3.5-flash",
    messages: [{ role: "user", content: "hlo" }], fetchImpl, retryDelayMs: 1,
    onText: (t) => { shown = t; },
  });
  assert.equal(full, "Hi there");
  assert.equal(shown, "Hi there");
});

test("Settings has no Test AI step; key works right after Save", () => {
  const src = readFileSync(new URL("../../components/settings/KeysSection.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(src, /Test AI|handleTest|testProviderKey/);
  assert.match(src, /no test needed|no test step/);
});
