// 29 Dec: Prince — "key saved on one device must work on all devices".
// The system existed (sealed box on device + Firebase) but failed silently:
// a failed Firebase write still showed "Saved", an already-open second
// device never picked up a new key, and the model choice never synced.
// These guards pin: honest sync errors, live onSnapshot sync with cleanup,
// model-preference sync, transactional writes, and delete tombstones that
// stop a deleted key resurrecting from a stale device. The sealing format
// is unchanged — boxes saved before tombstones existed still open.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  createSealedKeysDoc, deleteSealedKey, isSealedKeysDoc, mergeSealedKeysDocs,
  openSealedKeysDoc, sealedKeyNames, sealedTombstones, upsertSealedKey,
} from "../../lib/sealed-keys-core.mjs";
import {
  newerModelPref, normalizeModelPref, sameModelPref,
} from "../../lib/model-pref-core.mjs";

const UID = "user-abc-123";
// Fake test keys only — never a real key in a test.
const OPENAI = "sk-test-openai-0000000000000001";
const ANTHROPIC = "sk-ant-test-000000000000000002";
const src = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), "utf8");

test("old-format box (no tombstones field) still opens exactly as before", async () => {
  const doc = await createSealedKeysDoc(UID, { openai: OPENAI }, 1000);
  delete doc.tombstones; // a box saved before 29 Dec
  assert.equal(isSealedKeysDoc(doc), true);
  assert.deepEqual(sealedTombstones(doc), {});
  assert.equal((await openSealedKeysDoc(UID, doc)).openai.value, OPENAI);
  // ...and merging it with a newer box keeps the key.
  const other = await createSealedKeysDoc(UID, { anthropic: ANTHROPIC }, 2000);
  const merged = await mergeSealedKeysDocs(UID, doc, other);
  const opened = await openSealedKeysDoc(UID, merged);
  assert.equal(opened.openai.value, OPENAI);
  assert.equal(opened.anthropic.value, ANTHROPIC);
});

test("delete leaves a tombstone; a stale device cannot resurrect the key", async () => {
  let firebase = await createSealedKeysDoc(UID, { openai: OPENAI, anthropic: ANTHROPIC }, 1000);
  const staleDevice = structuredClone(firebase); // second device, still open, old copy
  firebase = await deleteSealedKey(UID, firebase, "openai", 5000);
  assert.deepEqual(sealedTombstones(firebase), { openai: 5000 });
  assert.deepEqual(sealedKeyNames(firebase), ["anthropic"]);
  assert.equal((await openSealedKeysDoc(UID, firebase)).openai, undefined);

  // The stale device syncs later: the delete wins, the other key survives.
  const merged = await mergeSealedKeysDocs(UID, staleDevice, firebase);
  const opened = await openSealedKeysDoc(UID, merged);
  assert.equal(opened.openai, undefined, "deleted key resurrected from stale device");
  assert.equal(opened.anthropic.value, ANTHROPIC);
  assert.deepEqual(sealedTombstones(merged), { openai: 5000 });
});

test("saving again after a delete is a fresh key and clears the tombstone", async () => {
  let doc = await createSealedKeysDoc(UID, { openai: OPENAI }, 1000);
  doc = await deleteSealedKey(UID, doc, "openai", 5000);
  doc = await upsertSealedKey(UID, doc, "openai", "sk-test-openai-fresh-00000009", 6000);
  assert.deepEqual(sealedTombstones(doc), {});
  assert.equal((await openSealedKeysDoc(UID, doc)).openai.value, "sk-test-openai-fresh-00000009");
  // A device still holding only the tombstone merges to the fresh key.
  const tombOnly = await deleteSealedKey(UID, await createSealedKeysDoc(UID, {}, 1000), "openai", 5000);
  const merged = await mergeSealedKeysDocs(UID, tombOnly, doc);
  assert.equal((await openSealedKeysDoc(UID, merged)).openai.value, "sk-test-openai-fresh-00000009");
});

test("model preference: validation, old device copies, newest wins", () => {
  const valid = ["anthropic", "openai", "gemini"];
  assert.deepEqual(
    normalizeModelPref({ provider: "gemini", model: "gemini-2.5-flash", updatedAt: 42 }, valid),
    { provider: "gemini", model: "gemini-2.5-flash", updatedAt: 42 });
  // Old localStorage copy without a timestamp counts as time 0.
  assert.equal(normalizeModelPref({ provider: "openai", model: "gpt-4o" }, valid).updatedAt, 0);
  assert.equal(normalizeModelPref({ provider: "nope", model: "x", updatedAt: 1 }, valid), null);
  assert.equal(normalizeModelPref({ provider: "openai", model: "  ", updatedAt: 1 }, valid), null);
  assert.equal(normalizeModelPref(null, valid), null);
  const older = { provider: "openai", model: "gpt-4o", updatedAt: 10 };
  const newer = { provider: "gemini", model: "gemini-2.5-pro", updatedAt: 20 };
  assert.equal(newerModelPref(older, newer), newer);
  assert.equal(newerModelPref(newer, older), newer);
  assert.equal(newerModelPref(null, older), older);
  assert.ok(sameModelPref(older, { ...older }));
  assert.ok(!sameModelPref(older, newer));
});

test("sync failure is surfaced, never a fake Saved", () => {
  const ctx = src("lib/keys-context.tsx");
  assert.match(ctx, /Saved on this device only\. It could not sync to your other devices yet/);
  // saveProviderKey/saveE2bKey throw on firebaseSynced:false instead of resolving.
  assert.match(ctx, /if \(!firebaseSynced\) \{[\s\S]*?throw new Error\(KEY_SYNC_ERROR\)/);
  assert.match(ctx, /syncError: keySyncError \?\? modelSyncError/);
  const keys = src("components/settings/KeysSection.tsx");
  assert.match(keys, /syncError && \(/);
  assert.match(keys, /role="alert"/);
  // The removed test-key step stays removed.
  assert.doesNotMatch(keys, /Test AI|handleTest|testProviderKey/);
});

test("live listener on the sealed box + model pref, cleaned up on sign-out", () => {
  const sealed = src("lib/sealed-keys.ts");
  assert.match(sealed, /export function watchSealedKeys/);
  assert.match(sealed, /onSnapshot\(\s*firebaseRef\(uid\)/);
  const pref = src("lib/model-pref.ts");
  assert.match(pref, /"tijori", "appPrefs"/);
  assert.match(pref, /export function watchModelPref/);
  assert.match(pref, /onSnapshot\(/);
  const ctx = src("lib/keys-context.tsx");
  assert.match(ctx, /watchSealedKeys\(user\.uid/);
  assert.match(ctx, /watchModelPref\(user\.uid/);
  assert.match(ctx, /MODEL_PREF_EVENT/);
  // Cleanup: every unsubscribe runs when the effect tears down (sign-out/unmount).
  assert.match(ctx, /for \(const off of unsubscribes\)/);
});

test("Firebase writes are transactional merges; delete goes through the tombstone path", () => {
  const sealed = src("lib/sealed-keys.ts");
  assert.match(sealed, /runTransaction\(db, async \(tx\) => \{/);
  assert.match(sealed, /mergeTolerant\(uid, device, firebase\)/);
  assert.match(sealed, /export async function deleteSealedKey/);
  assert.match(sealed, /deleteSealedKeyInDoc\(uid, merged, name, now\)/);
  // An unreadable stored box is never overwritten (that would wipe other keys).
  assert.match(sealed, /Refuse to overwrite it/);
  const pref = src("lib/model-pref.ts");
  assert.match(pref, /runTransaction\(db, async \(tx\) => \{/);
  assert.match(pref, /remote\.updatedAt > pref\.updatedAt/);
  // Firestore rules already allow the owner the whole tijori area (appKeys + appPrefs).
  assert.match(src("firestore.rules"), /match \/users\/\{uid\}\/tijori\/\{document=\*\*\}/);
});
