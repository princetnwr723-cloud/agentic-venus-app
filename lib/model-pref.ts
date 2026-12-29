"use client";
// The provider/model a new chat starts on. Kept on this device for instant
// reads AND synced through Firebase (users/{uid}/tijori/appPrefs, owner-only
// rule — the same area as the sealed keys), so choosing a model on the phone
// is the model a new chat uses on the PC, and the other way round.
// lib/keys-context.tsx owns the live listener + push; this module is storage.
import { doc, onSnapshot, runTransaction, type Unsubscribe } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { PROVIDERS, type ProviderId } from "@/lib/providers";
import { normalizeModelPref, sameModelPref } from "@/lib/model-pref-core.mjs";

export type ModelPref = { provider: ProviderId; model: string; updatedAt: number };

const KEY = "av:model";
/** Fired on window when the person changes the model on THIS device. */
export const MODEL_PREF_EVENT = "av:model-pref-changed";
const PROVIDER_IDS = PROVIDERS.map((p) => p.id) as string[];

const prefsRef = (uid: string) => doc(db, "users", uid, "tijori", "appPrefs");

export function getModelPref(): ModelPref | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (normalizeModelPref(JSON.parse(raw), PROVIDER_IDS) as ModelPref | null) : null;
  } catch {
    return null;
  }
}

function writeLocal(pref: ModelPref) {
  try {
    localStorage.setItem(KEY, JSON.stringify(pref));
  } catch {
    // private mode: the Firebase copy still syncs the choice
  }
}

/** The person picked a model here: save on this device and tell keys-context to sync it. */
export function setModelPref(provider: ProviderId, model: string) {
  const pref = normalizeModelPref({ provider, model, updatedAt: Date.now() }, PROVIDER_IDS) as ModelPref | null;
  if (!pref) return;
  writeLocal(pref);
  try {
    window.dispatchEvent(new CustomEvent<ModelPref>(MODEL_PREF_EVENT, { detail: pref }));
  } catch { /* no window (server render) */ }
}

/** A synced choice from another device: save on this device WITHOUT re-syncing it back. */
export function applyRemoteModelPref(pref: ModelPref) {
  writeLocal(pref);
}

/**
 * Push this device's choice to Firebase in a transaction: if another device
 * already chose something newer, that newer choice is kept and returned, so
 * the caller can apply it here instead of clobbering it.
 */
export async function pushModelPref(uid: string, pref: ModelPref): Promise<ModelPref> {
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(prefsRef(uid));
    const remote = snap.exists()
      ? (normalizeModelPref(snap.data(), PROVIDER_IDS) as ModelPref | null)
      : null;
    if (remote && remote.updatedAt > pref.updatedAt) return remote;
    if (!sameModelPref(remote, pref)) tx.set(prefsRef(uid), pref);
    return pref;
  });
}

/** Live-watch the synced choice; returns the unsubscribe for sign-out/unmount. */
export function watchModelPref(
  uid: string,
  onPref: (pref: ModelPref | null) => void,
  onError: () => void,
): Unsubscribe {
  return onSnapshot(
    prefsRef(uid),
    // Metadata changes included so regaining connection retries a push that
    // failed while offline (the local choice is newer than the remote one).
    { includeMetadataChanges: true },
    (snap) => onPref(snap.exists()
      ? (normalizeModelPref(snap.data(), PROVIDER_IDS) as ModelPref | null)
      : null),
    () => onError(),
  );
}
