"use client";
// Sealed API keys, device + Firebase (see lib/sealed-keys-core.mjs for the
// crypto and the honest trust limit). The SAME sealed box is kept:
//   - on this device: localStorage `av:sealed-keys:{uid}` (ciphertext only)
//   - in Firebase:    users/{uid}/tijori/appKeys (owner-only rule, ciphertext)
// Same profile login on a new phone/PC -> box downloads, opens by itself,
// AI works. The key is never typed again and never stored in plain text.
//
// Sync rules (29 Dec 2026 — a key saved on one device must work on all):
//   - Every Firebase write is a transaction that re-reads the newest box and
//     merges before writing, so two devices saving at once cannot wipe each
//     other, and a delete tombstone cannot be undone by a stale device.
//   - firebaseSynced:false is REAL information, never swallowed: callers show
//     "saved on this device only" instead of a fake "Saved".
//   - watchSealedKeys keeps an already-open device live: a key saved (or
//     deleted) on another device appears here without restart/re-login, and
//     a device copy that is ahead of Firebase (saved while offline) is
//     uploaded when the connection returns.
import { doc, getDoc, onSnapshot, runTransaction, type Unsubscribe } from "firebase/firestore";
import { db } from "@/lib/firebase";
import {
  createSealedKeysDoc, deleteSealedKey as deleteSealedKeyInDoc, isSealedKeysDoc,
  mergeSealedKeysDocs, openSealedKeysDoc, sealedTombstones, upsertSealedKey,
} from "@/lib/sealed-keys-core.mjs";

export type SealedKeysDoc = Record<string, unknown> & {
  updatedAt?: number;
  entries?: Record<string, unknown>;
  tombstones?: Record<string, number>;
};
export type OpenedKeys = Record<string, { value: string; hint: string; updatedAt: number }>;
export type Tombstones = Record<string, number>;

const deviceStoreKey = (uid: string) => `av:sealed-keys:${uid}`;
const firebaseRef = (uid: string) => doc(db, "users", uid, "tijori", "appKeys");

export function loadDeviceSealed(uid: string): SealedKeysDoc | null {
  try {
    const raw = localStorage.getItem(deviceStoreKey(uid));
    const d = raw ? JSON.parse(raw) : null;
    return isSealedKeysDoc(d) ? d : null;
  } catch { return null; }
}
export function saveDeviceSealed(uid: string, sealedDoc: SealedKeysDoc): void {
  try { localStorage.setItem(deviceStoreKey(uid), JSON.stringify(sealedDoc)); } catch { /* private mode */ }
}

async function loadFirebaseSealed(uid: string): Promise<SealedKeysDoc | null> {
  const snap = await getDoc(firebaseRef(uid));
  const d = snap.exists() ? snap.data() : null;
  return isSealedKeysDoc(d) ? (d as SealedKeysDoc) : null;
}

/**
 * Merge device + Firebase, tolerating one unreadable side: if the merge
 * throws (a box this account cannot open), fall back to whichever side does
 * open — Firebase first, since it is the copy other devices rely on.
 * Returns null only when neither side exists/opens.
 */
async function mergeTolerant(
  uid: string, device: SealedKeysDoc | null, firebase: SealedKeysDoc | null,
): Promise<SealedKeysDoc | null> {
  try {
    return await mergeSealedKeysDocs(uid, device, firebase) as SealedKeysDoc | null;
  } catch {
    for (const side of [firebase, device]) {
      if (!side) continue;
      try { await openSealedKeysDoc(uid, side); return side; } catch { /* try the other */ }
    }
    return null;
  }
}

/**
 * Semantic equality of two boxes: same opened keys (value + saved time) and
 * same tombstones. Ciphertext bytes differ after every re-seal, so comparing
 * JSON would "sync" (and re-write) forever.
 */
async function boxesEquivalent(
  uid: string, a: SealedKeysDoc | null, b: SealedKeysDoc | null,
): Promise<boolean> {
  if (!a || !b) return a === b;
  const ta = sealedTombstones(a) as Tombstones;
  const tb = sealedTombstones(b) as Tombstones;
  const tombNames = new Set([...Object.keys(ta), ...Object.keys(tb)]);
  for (const n of tombNames) if (ta[n] !== tb[n]) return false;
  try {
    const [oa, ob] = await Promise.all([
      openSealedKeysDoc(uid, a) as Promise<OpenedKeys>,
      openSealedKeysDoc(uid, b) as Promise<OpenedKeys>,
    ]);
    const names = new Set([...Object.keys(oa), ...Object.keys(ob)]);
    for (const n of names) {
      if (oa[n]?.value !== ob[n]?.value || oa[n]?.updatedAt !== ob[n]?.updatedAt) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * One transactional Firebase write: re-read the newest box inside the
 * transaction, merge this device's copy into it, apply `change`, write back.
 * This is what makes concurrent saves/deletes on two devices safe.
 * Throws when Firebase cannot be reached or the stored box cannot be opened
 * (never overwrites a box it could not read — that would wipe other keys).
 */
async function transactSealedKeys(
  uid: string,
  change: (merged: SealedKeysDoc | null) => Promise<SealedKeysDoc>,
): Promise<SealedKeysDoc> {
  const device = loadDeviceSealed(uid);
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(firebaseRef(uid));
    const raw = snap.exists() ? snap.data() : null;
    const firebase = isSealedKeysDoc(raw) ? (raw as SealedKeysDoc) : null;
    const merged = await mergeTolerant(uid, device, firebase);
    if (!merged && firebase) {
      // A box exists in Firebase but this account cannot open any copy.
      // Refuse to overwrite it; the caller surfaces the sync failure.
      throw new Error("sealed box unreadable");
    }
    const next = await change(merged);
    if (!(await boxesEquivalent(uid, next, firebase))) {
      // Ciphertext only. Firestore rules: users/{uid}/tijori/** owner read/write.
      tx.set(firebaseRef(uid), next);
    }
    return next;
  });
}

/**
 * Login-time sync: merge device + Firebase copies (newest entry per provider
 * wins, tombstones honoured), fold in any legacy plain device keys once,
 * write the merged sealed box back to both places, and return the opened
 * keys for this session. Firebase being unreachable never blocks the device
 * copy — but firebaseSynced:false says so, and the caller must show it.
 */
export async function syncSealedKeys(
  uid: string,
  legacyPlain: Record<string, string> = {},
): Promise<{ opened: OpenedKeys; tombstones: Tombstones; firebaseSynced: boolean }> {
  const legacy = Object.entries(legacyPlain)
    .filter(([, v]) => typeof v === "string" && v.trim() && !v.startsWith("vault:"));
  const foldLegacy = async (merged: SealedKeysDoc | null): Promise<SealedKeysDoc> => {
    if (!legacy.length) {
      if (!merged) throw new Error("no sealed box yet");
      return merged;
    }
    let next = merged ?? await createSealedKeysDoc(uid, {}) as SealedKeysDoc;
    const have = await openSealedKeysDoc(uid, next) as OpenedKeys;
    const tomb = sealedTombstones(next) as Tombstones;
    for (const [name, value] of legacy) {
      // Never resurrect a key the person deleted on another device.
      if (!have[name] && !tomb[name]) {
        next = await upsertSealedKey(uid, next, name, value) as SealedKeysDoc;
      }
    }
    return next;
  };

  try {
    const next = await transactSealedKeys(uid, foldLegacy);
    saveDeviceSealed(uid, next);
    return {
      opened: await openSealedKeysDoc(uid, next) as OpenedKeys,
      tombstones: sealedTombstones(next) as Tombstones,
      firebaseSynced: true,
    };
  } catch {
    // Offline / unreadable Firebase box: work from the device copy, say so.
    const device = loadDeviceSealed(uid);
    let firebase: SealedKeysDoc | null = null;
    let firebaseReachable = true;
    try { firebase = await loadFirebaseSealed(uid); }
    catch { firebaseReachable = false; }
    const merged = await mergeTolerant(uid, device, firebase);
    if (!merged && !legacy.length) {
      // Nothing saved anywhere and Firebase answered: that IS in sync (a new
      // account must not see a sync error). A box Firebase holds but this
      // account cannot open, or no answer at all, is not synced.
      return { opened: {}, tombstones: {}, firebaseSynced: firebaseReachable && !firebase };
    }
    let next: SealedKeysDoc;
    try { next = await foldLegacy(merged); }
    catch { return { opened: {}, tombstones: {}, firebaseSynced: false }; }
    saveDeviceSealed(uid, next);
    return {
      opened: await openSealedKeysDoc(uid, next) as OpenedKeys,
      tombstones: sealedTombstones(next) as Tombstones,
      firebaseSynced: false,
    };
  }
}

/**
 * Save one key sealed on BOTH device and Firebase (transactional merge, so
 * no other device's key is wiped). The device copy always lands; when
 * Firebase cannot take it now, firebaseSynced:false — the caller MUST tell
 * the person it is on this device only, never show a plain "Saved".
 * Login-time sync and the live watcher re-upload the device copy later.
 */
export async function saveSealedKey(
  uid: string, name: string, value: string,
): Promise<{ firebaseSynced: boolean }> {
  const now = Date.now();
  try {
    const next = await transactSealedKeys(
      uid, (merged) => upsertSealedKey(uid, merged, name, value, now) as Promise<SealedKeysDoc>);
    saveDeviceSealed(uid, next);
    return { firebaseSynced: true };
  } catch {
    const device = loadDeviceSealed(uid);
    let next: SealedKeysDoc;
    try {
      next = await upsertSealedKey(uid, device, name, value, now) as SealedKeysDoc;
    } catch {
      // Device box unreadable too: a fresh device box still saves the key;
      // the next successful sync merges it with the Firebase box.
      next = await createSealedKeysDoc(uid, { [name]: value }, now) as SealedKeysDoc;
    }
    saveDeviceSealed(uid, next);
    return { firebaseSynced: false };
  }
}

/**
 * Delete one key everywhere: the entry goes and a tombstone stays, in the
 * same transaction, so no other device can resurrect it by re-uploading a
 * stale copy. firebaseSynced:false = deleted on this device only (the
 * tombstone uploads on the next successful sync).
 */
export async function deleteSealedKey(
  uid: string, name: string,
): Promise<{ firebaseSynced: boolean }> {
  const now = Date.now();
  try {
    const next = await transactSealedKeys(
      uid, (merged) => deleteSealedKeyInDoc(uid, merged, name, now) as Promise<SealedKeysDoc>);
    saveDeviceSealed(uid, next);
    return { firebaseSynced: true };
  } catch {
    const next = await deleteSealedKeyInDoc(uid, loadDeviceSealed(uid), name, now) as SealedKeysDoc;
    saveDeviceSealed(uid, next);
    return { firebaseSynced: false };
  }
}

/**
 * Live sync for an already-open device: watch the Firebase box, merge it
 * with this device's copy (newest wins, tombstones honoured), hand the
 * opened keys to the caller, and upload the merged box when this device is
 * ahead (e.g. a key saved while offline, connection now back).
 * Returns the unsubscribe — call it on sign-out/unmount.
 */
export function watchSealedKeys(
  uid: string,
  onChange: (opened: OpenedKeys, tombstones: Tombstones) => void,
  onSyncState: (synced: boolean) => void,
): Unsubscribe {
  let stopped = false;
  let uploading = false;
  const unsubscribe = onSnapshot(
    firebaseRef(uid),
    // Metadata changes included so regaining connection re-fires the watcher
    // and a device copy saved while offline uploads itself then.
    { includeMetadataChanges: true },
    (snap) => {
      void (async () => {
        const raw = snap.exists() ? snap.data() : null;
        const firebase = isSealedKeysDoc(raw) ? (raw as SealedKeysDoc) : null;
        const device = loadDeviceSealed(uid);
        const merged = await mergeTolerant(uid, device, firebase);
        if (stopped) return;
        if (!merged) {
          // No box anywhere (or none this account can open). Only an error
          // when Firebase actually holds a box we cannot open.
          onChange({}, {});
          onSyncState(!firebase);
          return;
        }
        // Adopt the Firebase box as-is when it already matches the merge, so
        // every device converges on one box instead of re-sealing forever.
        const inSync = await boxesEquivalent(uid, merged, firebase);
        saveDeviceSealed(uid, inSync && firebase ? firebase : merged);
        onChange(
          await openSealedKeysDoc(uid, merged) as OpenedKeys,
          sealedTombstones(merged) as Tombstones,
        );
        if (inSync) { onSyncState(true); return; }
        // This device is ahead of Firebase: upload the merge (transactional
        // re-merge inside, so a concurrent save elsewhere is not wiped).
        // A failed upload writes nothing, so it cannot retrigger itself;
        // the next snapshot (incl. reconnect metadata) tries again.
        if (uploading) { onSyncState(false); return; }
        uploading = true;
        try {
          const next = await transactSealedKeys(uid, async (m) => {
            if (!m) throw new Error("no sealed box yet");
            return m;
          });
          if (!stopped) { saveDeviceSealed(uid, next); onSyncState(true); }
        } catch {
          if (!stopped) onSyncState(false);
        } finally {
          uploading = false;
        }
      })().catch(() => { if (!stopped) onSyncState(false); });
    },
    () => { if (!stopped) onSyncState(false); },
  );
  return () => { stopped = true; unsubscribe(); };
}
