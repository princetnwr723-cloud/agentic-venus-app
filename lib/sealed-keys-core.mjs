// Sealed API keys — device + Firebase, auto-open after login, never plain.
//
// Prince's rule (25 Dec 2026): a key saved in the profile must not have to be
// typed again in the app. So the same sealed box lives in TWO places:
//   1. on this device (localStorage), and
//   2. in Firebase at users/{uid}/tijori/appKeys (owner-only Firestore rule).
// Login with the same profile on any device -> the box opens by itself and
// the AI works. No re-entering the key.
//
// Crypto: AES-256-GCM. A random per-user data key (DEK) seals each entry
// (AAD-bound to uid + entry name, so entries cannot be swapped between users
// or providers). The DEK is wrapped by a key derived with PBKDF2-HMAC-SHA256
// (600k rounds, random salt) from the account uid, which is what makes
// auto-open after login possible with nothing extra to type.
//
// Honest limit, by design: because it auto-opens after login alone, this box
// protects the key from plain-text exposure — other users, a casual look in
// the Firebase console, a leaked document — but not from the Firebase project
// admin who also has this code and the uid. That is the same trust level as
// the website vault today (server VAULT_KEY can open profile keys). The
// stricter passphrase tijori (lib/tijori-crypto.mjs) remains the option when
// a key must be openable by nobody but the user, at the cost of typing the
// passphrase on each new device.
const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder(), dec = new TextDecoder();
export const SEALED_KEYS_FORMAT = "av-sealed-keys-v1";
export const SEALED_PBKDF2_ROUNDS = 600_000;
const NAME_RE = /^[a-z0-9]{2,20}$/;

const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(String(s)), (c) => c.charCodeAt(0));

const kekCache = new Map(); // uid:salt -> Promise<CryptoKey>, session only
async function kek(uid, salt) {
  const cacheKey = `${uid}:${b64(salt)}`;
  if (!kekCache.has(cacheKey)) {
    if (kekCache.size > 8) kekCache.clear();
    kekCache.set(cacheKey, (async () => {
      const base = await subtle.importKey(
        "raw", enc.encode(`agenticvenus:sealed-keys:v1:${uid}`), "PBKDF2", false, ["deriveKey"]);
      return subtle.deriveKey(
        { name: "PBKDF2", salt, iterations: SEALED_PBKDF2_ROUNDS, hash: "SHA-256" },
        base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    })());
  }
  return kekCache.get(cacheKey);
}
const rawKey = (bytes) => subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);

async function seal(key, plainBytes, aad) {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const out = new Uint8Array(await subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: enc.encode(aad) }, key, plainBytes));
  // WebCrypto appends the 16-byte tag; store ct/tag separately like the tijori.
  return { iv: b64(iv), ct: b64(out.slice(0, -16)), tag: b64(out.slice(-16)) };
}
async function open(key, sealed, aad) {
  const ct = unb64(sealed.ct), tag = unb64(sealed.tag);
  const joined = new Uint8Array(ct.length + tag.length);
  joined.set(ct); joined.set(tag, ct.length);
  return new Uint8Array(await subtle.decrypt(
    { name: "AES-GCM", iv: unb64(sealed.iv), additionalData: enc.encode(aad) }, key, joined));
}

export function isSealedKeysDoc(d) {
  return Boolean(d && d.format === SEALED_KEYS_FORMAT && typeof d.salt === "string" &&
    d.wrappedDek && typeof d.wrappedDek.ct === "string" &&
    d.entries && typeof d.entries === "object");
}
export function sealedKeyNames(d) {
  if (!isSealedKeysDoc(d)) return [];
  const tomb = sealedTombstones(d);
  return Object.keys(d.entries).filter(
    (n) => NAME_RE.test(n) && (tomb[n] ?? -1) < (d.entries[n]?.updatedAt ?? 0));
}

/**
 * Delete markers: { providerId: deletedAt }. A tombstone is what stops a key
 * deleted on one device from resurrecting when another device (still holding
 * the old sealed copy) syncs. Optional field — docs saved before tombstones
 * existed simply have none and keep opening exactly as before. The sealing
 * format itself is unchanged.
 */
export function sealedTombstones(d) {
  const out = {};
  if (!isSealedKeysDoc(d) || !d.tombstones || typeof d.tombstones !== "object") return out;
  for (const [name, at] of Object.entries(d.tombstones)) {
    if (NAME_RE.test(name) && typeof at === "number" && Number.isFinite(at) && at > 0) out[name] = at;
  }
  return out;
}
const hintOf = (value) => String(value).replace(/[^A-Za-z0-9]/g, "").slice(-4);

async function newDoc(uid) {
  const dek = globalThis.crypto.getRandomValues(new Uint8Array(32));
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  return {
    dek,
    doc: {
      format: SEALED_KEYS_FORMAT, version: 1, salt: b64(salt),
      wrappedDek: await seal(await kek(uid, salt), dek, `av-sealed-keys:${uid}:dek`),
      entries: {}, tombstones: {}, updatedAt: 0,
    },
  };
}
async function unwrapDek(uid, doc) {
  try {
    return await open(await kek(uid, unb64(doc.salt)), doc.wrappedDek, `av-sealed-keys:${uid}:dek`);
  } catch { throw new Error("Sealed keys could not be opened for this account."); }
}
async function sealEntry(uid, dek, name, value, now) {
  return {
    sealed: await seal(await rawKey(dek), enc.encode(String(value).trim()),
      `av-sealed-keys:${uid}:${name}`),
    hint: hintOf(value), updatedAt: now,
  };
}

/** Create a sealed doc from plain entries { providerId: key, e2b: key }. */
export async function createSealedKeysDoc(uid, plainEntries = {}, now = Date.now()) {
  const { dek, doc } = await newDoc(uid);
  for (const [name, value] of Object.entries(plainEntries)) {
    if (!NAME_RE.test(name) || !String(value ?? "").trim()) continue;
    doc.entries[name] = await sealEntry(uid, dek, name, value, now);
  }
  doc.updatedAt = now;
  return doc;
}

/** Open every entry. Returns { name: { value, hint, updatedAt } }. */
export async function openSealedKeysDoc(uid, doc) {
  if (!isSealedKeysDoc(doc)) return {};
  const dek = await unwrapDek(uid, doc);
  const key = await rawKey(dek);
  const tomb = sealedTombstones(doc);
  const out = {};
  for (const [name, entry] of Object.entries(doc.entries)) {
    if (!NAME_RE.test(name) || !entry?.sealed) continue;
    // Deleted at/after this entry was saved: the delete wins, never resurrect.
    if ((tomb[name] ?? -1) >= (entry.updatedAt ?? 0)) continue;
    try {
      const value = dec.decode(await open(key, entry.sealed, `av-sealed-keys:${uid}:${name}`));
      if (value) out[name] = { value, hint: entry.hint ?? hintOf(value), updatedAt: entry.updatedAt ?? 0 };
    } catch { /* one tampered entry must not lock the rest */ }
  }
  return out;
}

/** Add/replace ONE entry, keeping every other entry sealed as it was. */
export async function upsertSealedKey(uid, doc, name, value, now = Date.now()) {
  if (!NAME_RE.test(name)) throw new Error(`Bad key name: ${name}`);
  if (!String(value ?? "").trim()) throw new Error("Refusing to store an empty key.");
  if (!isSealedKeysDoc(doc)) return createSealedKeysDoc(uid, { [name]: value }, now);
  const dek = await unwrapDek(uid, doc);
  const tombstones = sealedTombstones(doc);
  delete tombstones[name]; // saving again after a delete is a fresh key, not a resurrection
  const next = { ...doc, entries: { ...doc.entries }, tombstones, updatedAt: now };
  next.entries[name] = await sealEntry(uid, dek, name, value, now);
  return next;
}

/**
 * Delete ONE entry and leave a tombstone, keeping every other entry sealed
 * as it was. The tombstone travels with the doc so other devices drop the
 * key too instead of re-uploading their stale copy.
 */
export async function deleteSealedKey(uid, doc, name, now = Date.now()) {
  if (!NAME_RE.test(name)) throw new Error(`Bad key name: ${name}`);
  const base = isSealedKeysDoc(doc) ? doc : (await createSealedKeysDoc(uid, {}, now));
  const entries = { ...base.entries };
  delete entries[name];
  return {
    ...base, entries,
    tombstones: { ...sealedTombstones(base), [name]: now },
    updatedAt: now,
  };
}

/**
 * Merge the device copy and the Firebase copy: newest entry per name wins,
 * so saving a key on the phone never wipes the key saved on the PC.
 * A tombstone at/after an entry's saved time beats that entry (the delete
 * was the later act); an entry saved after the tombstone is a deliberate
 * re-save and wins, dropping the tombstone. Either side may be null/invalid.
 */
export async function mergeSealedKeysDocs(uid, a, b) {
  const da = isSealedKeysDoc(a) ? a : null;
  const db = isSealedKeysDoc(b) ? b : null;
  if (!da) return db;
  if (!db) return da;
  const [oa, ob] = await Promise.all([openSealedKeysDoc(uid, da), openSealedKeysDoc(uid, db)]);
  const ta = sealedTombstones(da), tb = sealedTombstones(db);
  const merged = {};
  const tombstones = {};
  const names = new Set([
    ...Object.keys(oa), ...Object.keys(ob), ...Object.keys(ta), ...Object.keys(tb),
  ]);
  for (const name of names) {
    const pick = (ob[name]?.updatedAt ?? -1) > (oa[name]?.updatedAt ?? -1) ? ob[name] : oa[name];
    const deletedAt = Math.max(ta[name] ?? -1, tb[name] ?? -1);
    if (pick && pick.updatedAt > deletedAt) merged[name] = pick;
    else if (deletedAt > 0) tombstones[name] = deletedAt;
  }
  // Re-seal under the newer doc's DEK so one box survives everywhere.
  const base = (db.updatedAt ?? 0) > (da.updatedAt ?? 0) ? db : da;
  const dek = await unwrapDek(uid, base);
  const out = {
    ...base, entries: {}, tombstones,
    updatedAt: Math.max(da.updatedAt ?? 0, db.updatedAt ?? 0),
  };
  for (const [name, e] of Object.entries(merged)) {
    out.entries[name] = await sealEntry(uid, dek, name, e.value, e.updatedAt || out.updatedAt);
  }
  return out;
}
