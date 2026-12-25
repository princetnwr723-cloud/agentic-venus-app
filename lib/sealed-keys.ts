"use client";
// Sealed API keys, device + Firebase (see lib/sealed-keys-core.mjs for the
// crypto and the honest trust limit). The SAME sealed box is kept:
//   - on this device: localStorage `av:sealed-keys:{uid}` (ciphertext only)
//   - in Firebase:    users/{uid}/tijori/appKeys (owner-only rule, ciphertext)
// Same profile login on a new phone/PC -> box downloads, opens by itself,
// AI works. The key is never typed again and never stored in plain text.
import { doc, getDoc, setDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import {
  createSealedKeysDoc, isSealedKeysDoc, mergeSealedKeysDocs,
  openSealedKeysDoc, upsertSealedKey,
} from "@/lib/sealed-keys-core.mjs";

export type SealedKeysDoc = Record<string, unknown> & { updatedAt?: number; entries?: Record<string, unknown> };
export type OpenedKeys = Record<string, { value: string; hint: string; updatedAt: number }>;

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
async function saveFirebaseSealed(uid: string, sealedDoc: SealedKeysDoc): Promise<void> {
  // Ciphertext only. Firestore rules: users/{uid}/tijori/** owner read/write.
  await setDoc(firebaseRef(uid), sealedDoc);
}

const sameDoc = (a: SealedKeysDoc | null, b: SealedKeysDoc | null) =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * Login-time sync: merge device + Firebase copies (newest entry per provider
 * wins), fold in any legacy plain device keys once, write the merged sealed
 * box back to both places, and return the opened keys for this session.
 * Firebase being unreachable never blocks the device copy.
 */
export async function syncSealedKeys(
  uid: string,
  legacyPlain: Record<string, string> = {},
): Promise<{ opened: OpenedKeys; firebaseSynced: boolean }> {
  const device = loadDeviceSealed(uid);
  let firebase: SealedKeysDoc | null = null;
  let firebaseReachable = true;
  try { firebase = await loadFirebaseSealed(uid); }
  catch { firebaseReachable = false; }

  let merged: SealedKeysDoc | null;
  try { merged = await mergeSealedKeysDocs(uid, device, firebase) as SealedKeysDoc | null; }
  catch { merged = device; firebaseReachable = false; /* unreadable box: device copy still opens, Firebase left untouched */ }
  // Legacy plain keys (older app builds kept them in localStorage): seal them
  // in once, only where no sealed entry exists yet. Caller deletes the plain.
  const legacy = Object.entries(legacyPlain).filter(([, v]) => typeof v === "string" && v.trim() && !v.startsWith("vault:"));
  if (legacy.length) {
    if (!merged) merged = await createSealedKeysDoc(uid, Object.fromEntries(legacy)) as SealedKeysDoc;
    else {
      const have = await openSealedKeysDoc(uid, merged) as OpenedKeys;
      for (const [name, value] of legacy) {
        if (!have[name]) merged = await upsertSealedKey(uid, merged, name, value) as SealedKeysDoc;
      }
    }
  }
  if (!merged) return { opened: {}, firebaseSynced: firebaseReachable };

  saveDeviceSealed(uid, merged);
  let firebaseSynced = firebaseReachable;
  if (firebaseReachable && !sameDoc(merged, firebase)) {
    try { await saveFirebaseSealed(uid, merged); }
    catch { firebaseSynced = false; /* device copy is safe; next login retries */ }
  }
  return { opened: await openSealedKeysDoc(uid, merged) as OpenedKeys, firebaseSynced };
}

/**
 * Save one key sealed on BOTH device and Firebase. Device always lands;
 * Firebase is best-effort here because login-time sync re-uploads the device
 * copy if this write was offline. Returns whether Firebase took it now.
 */
export async function saveSealedKey(
  uid: string, name: string, value: string,
): Promise<{ firebaseSynced: boolean }> {
  const device = loadDeviceSealed(uid);
  let firebase: SealedKeysDoc | null = null;
  try { firebase = await loadFirebaseSealed(uid); } catch { /* offline: device first */ }
  let next: SealedKeysDoc;
  try {
    const merged = await mergeSealedKeysDocs(uid, device, firebase) as SealedKeysDoc | null;
    next = await upsertSealedKey(uid, merged, name, value) as SealedKeysDoc;
  } catch {
    // Existing box unreadable: saving a fresh key must still work.
    next = await createSealedKeysDoc(uid, { [name]: value }) as SealedKeysDoc;
  }
  saveDeviceSealed(uid, next);
  try {
    await saveFirebaseSealed(uid, next);
    return { firebaseSynced: true };
  } catch {
    return { firebaseSynced: false };
  }
}
