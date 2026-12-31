// 31 Dec night: Prince — every long Venus Harness task ended with
// "Google (Gemini) is having trouble right now" (twice on screen).
// Root: exactModel disabled BOTH the sibling fallback and the retry, so
// one Gemini-lite 503 killed the whole task; heavy context (uncapped
// rules + 14k tool results) helped trigger it. Fix: retry the SAME exact
// model with backoff, shrink payload per retry, JSON mode, empty-reply
// retry, timeout, lighter context, paused-with-progress, error shown once.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildDirectRequest, directChat } from "../../lib/direct-chat.ts";

const KEY = "AIzaSyFAKEKEYFORTESTS000000000000000";
const okGemini = (text) => new Response(
  JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }), { status: 200 });
const busy = () => new Response(JSON.stringify({ error: { message: "high demand" } }), { status: 503 });

test("exact model rides out 503s on the SAME model, never swaps", async () => {
  const urls = []; let n = 0; const retries = [];
  const reply = await directChat({
    provider: "gemini", apiKey: KEY, model: "gemini-3.5-flash-lite", exactModel: true,
    attempts: 9, retryDelayMs: 1, jsonMode: true,
    messages: [{ role: "user", content: "task" }],
    onRetry: (r) => retries.push(r.attempt),
    fetchImpl: async (url) => { urls.push(String(url)); return ++n <= 3 ? busy() : okGemini('{"type":"final","text":"done"}'); },
  });
  assert.match(reply, /done/);
  assert.equal(n, 4);
  assert.ok(urls.every((u) => u.includes("gemini-3.5-flash-lite:")), "same exact model every attempt");
  assert.deepEqual(retries, [1, 2, 3]);
});

test("payload shrinks on later attempts (context compaction)", async () => {
  const sizes = []; let n = 0;
  const big = "x".repeat(20_000);
  await directChat({
    provider: "gemini", apiKey: KEY, model: "gemini-3.5-flash-lite", exactModel: true,
    attempts: 5, retryDelayMs: 1,
    messages: [{ role: "user", content: big }],
    messagesForAttempt: (a) => [{ role: "user", content: a === 0 ? big : big.slice(0, 2_000) }],
    fetchImpl: async (url, init) => { sizes.push(String(init.body).length); return ++n <= 2 ? busy() : okGemini("ok"); },
  });
  assert.ok(sizes[1] < sizes[0] / 4, `retry payload shrank: ${sizes.join(",")}`);
});

test("empty 200 reply is a busy spell and retries", async () => {
  let n = 0;
  const reply = await directChat({
    provider: "gemini", apiKey: KEY, model: "gemini-3.5-flash-lite", exactModel: true,
    attempts: 5, retryDelayMs: 1,
    messages: [{ role: "user", content: "task" }],
    fetchImpl: async () => (++n === 1 ? okGemini("") : okGemini("real answer")),
  });
  assert.equal(reply, "real answer");
  assert.equal(n, 2);
});

test("refused key never retries, even on a long task", async () => {
  let n = 0;
  await assert.rejects(() => directChat({
    provider: "gemini", apiKey: KEY, model: "gemini-3.5-flash-lite", exactModel: true,
    attempts: 9, retryDelayMs: 1,
    messages: [{ role: "user", content: "task" }],
    fetchImpl: async () => { n++; return new Response("{}", { status: 403 }); },
  }), /refused this API key/);
  assert.equal(n, 1);
});

test("hung call times out and retries instead of hanging the task", async () => {
  let n = 0;
  const reply = await directChat({
    provider: "gemini", apiKey: KEY, model: "gemini-3.5-flash-lite", exactModel: true,
    attempts: 3, retryDelayMs: 1, timeoutMs: 30,
    messages: [{ role: "user", content: "task" }],
    fetchImpl: async (url, init) => {
      if (++n === 1) return new Promise((_, reject) => {
        init.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
      });
      return okGemini("after timeout");
    },
  });
  assert.equal(reply, "after timeout");
});

test("jsonMode asks Gemini for JSON; harness wiring is long-task safe", () => {
  const req = buildDirectRequest("gemini", KEY, "gemini-3.5-flash-lite",
    [{ role: "user", content: "task" }], false, undefined, { jsonMode: true });
  assert.equal(req.body.generationConfig.responseMimeType, "application/json");
  const client = readFileSync(new URL("../../lib/venus-harness-client.ts", import.meta.url), "utf8");
  assert.match(client, /attempts: 9/);
  assert.match(client, /Model busy — retrying, your work is saved/);
  assert.match(client, /messagesForAttempt: shrinkForAttempt/);
  assert.match(client, /paused here instead of losing the work/);
  assert.doesNotMatch(client, /24_000/); // uncapped rules gone
  const card = readFileSync(new URL("../../components/dashboard/VenusHarness.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(card, /note: msg/); // error shown once, not twice (Prince photo)
});
