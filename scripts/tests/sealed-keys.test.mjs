// Sealed API keys: device + Firebase box, auto-open after login, never plain.
import test from "node:test";
import assert from "node:assert/strict";
import {
  createSealedKeysDoc, openSealedKeysDoc, upsertSealedKey,
  mergeSealedKeysDocs, isSealedKeysDoc, sealedKeyNames,
} from "../../lib/sealed-keys-core.mjs";

const UID = "user-abc-123";
// Fake test keys only — never a real key in a test.
const OPENAI = "sk-test-openai-0000000000000001";
const ANTHROPIC = "sk-ant-test-000000000000000002";
const E2B = "e2b_test0000000000000000000003";

test("seal then open: same profile gets the key back, doc holds no plain text", async () => {
  const doc = await createSealedKeysDoc(UID, { openai: OPENAI, e2b: E2B }, 1000);
  assert.equal(isSealedKeysDoc(doc), true);
  assert.deepEqual(sealedKeyNames(doc).sort(), ["e2b", "openai"]);
  const json = JSON.stringify(doc);
  assert.ok(!json.includes(OPENAI) && !json.includes(E2B), "plain key leaked into sealed doc");
  const opened = await openSealedKeysDoc(UID, doc);
  assert.equal(opened.openai.value, OPENAI);
  assert.equal(opened.e2b.value, E2B);
  assert.equal(opened.openai.hint, OPENAI.slice(-4));
});

test("another account cannot open the box", async () => {
  const doc = await createSealedKeysDoc(UID, { openai: OPENAI }, 1000);
  await assert.rejects(() => openSealedKeysDoc("someone-else", doc));
});

test("upsert replaces one key and keeps the others", async () => {
  let doc = await createSealedKeysDoc(UID, { openai: OPENAI, anthropic: ANTHROPIC }, 1000);
  doc = await upsertSealedKey(UID, doc, "openai", "sk-test-openai-rotated-000009", 2000);
  const opened = await openSealedKeysDoc(UID, doc);
  assert.equal(opened.openai.value, "sk-test-openai-rotated-000009");
  assert.equal(opened.openai.updatedAt, 2000);
  assert.equal(opened.anthropic.value, ANTHROPIC);
});

test("device + Firebase merge: newest per provider, nothing wiped", async () => {
  const device = await createSealedKeysDoc(UID, { openai: OPENAI }, 1000);
  let firebase = await createSealedKeysDoc(UID, { anthropic: ANTHROPIC }, 1500);
  firebase = await upsertSealedKey(UID, firebase, "openai", "sk-test-openai-newer-0000007", 3000);
  const merged = await mergeSealedKeysDocs(UID, device, firebase);
  const opened = await openSealedKeysDoc(UID, merged);
  assert.equal(opened.openai.value, "sk-test-openai-newer-0000007");
  assert.equal(opened.anthropic.value, ANTHROPIC);
  // Merging with a missing side returns the other side untouched.
  assert.equal(await mergeSealedKeysDocs(UID, device, null), device);
  assert.equal(await mergeSealedKeysDocs(UID, null, firebase), firebase);
  assert.equal(await mergeSealedKeysDocs(UID, null, null), null);
});

test("tampered entry does not lock the rest; bad names and empty keys refused", async () => {
  const doc = await createSealedKeysDoc(UID, { openai: OPENAI, anthropic: ANTHROPIC }, 1000);
  doc.entries.openai.sealed.ct = Buffer.from("tampered-ciphertext!!").toString("base64");
  const opened = await openSealedKeysDoc(UID, doc);
  assert.equal(opened.openai, undefined);
  assert.equal(opened.anthropic.value, ANTHROPIC);
  await assert.rejects(() => upsertSealedKey(UID, doc, "Bad Name!", OPENAI));
  await assert.rejects(() => upsertSealedKey(UID, doc, "openai", "   "));
});
