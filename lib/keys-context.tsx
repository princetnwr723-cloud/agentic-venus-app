"use client";

import { createContext, useContext, useEffect, useRef, useState } from "react";
import { doc, getDoc, setDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { useAuth } from "@/lib/auth-context";
import type { ProviderId } from "@/lib/providers";
import { MANAGED_E2B_KEY, isOwnE2bKey } from "@/lib/e2b-key";
import { useAccess } from "@/lib/billing-client";
import { ensureAlwaysOn } from "@/lib/always-on-client";
import { loginSiteKey } from "@/lib/login-card-core";
import { loadLocalKeys, clearLocalKeys } from "@/lib/local-keys";
import {
  syncSealedKeys, saveSealedKey, deleteSealedKey, watchSealedKeys,
  type OpenedKeys, type Tombstones,
} from "@/lib/sealed-keys";
import {
  MODEL_PREF_EVENT, applyRemoteModelPref, getModelPref, pushModelPref,
  watchModelPref, type ModelPref,
} from "@/lib/model-pref";
import {
  customProvidersFromOpened, isCustomEntryName, newCustomEntryName,
  serializeCustomProvider, validateCustomProviderInput,
  type CustomProvider, type CustomProviderValue,
} from "@/lib/custom-provider-core.mjs";

export type { CustomProvider };

// Every field is a vault placeholder ("vault:cred.site.e"), never the real login. Only the fields
// the owner entered on the secure login card exist; once=true means delete after first use.
export type SavedLogin = { email?: string; username?: string; phone?: string; password?: string; once?: boolean; onceFields?: string[]; otp?: string; otpAt?: number };

// Plain-English sync failures. A key that only reached this device must NEVER
// look like a plain "Saved" — these sentences are what the person sees instead.
export const KEY_SYNC_ERROR =
  "Saved on this device only. It could not sync to your other devices yet — check your connection and tap Save again.";
export const KEY_DELETE_SYNC_ERROR =
  "Removed on this device only. It could not sync to your other devices yet — check your connection and try again.";
export const KEY_LIVE_SYNC_ERROR =
  "Your keys could not sync with your other devices yet. They still work on this device — check your connection.";
export const MODEL_SYNC_ERROR =
  "Your model choice is saved on this device only. It could not sync to your other devices yet — check your connection.";

type KeysState = {
  apiKeys: Partial<Record<ProviderId, string>>;
  /** The person's own "Add custom" providers, opened from the sealed box.
   *  Their keys also appear in apiKeys under "custom:<id>", so every existing
   *  key lookup (chat, dive, browser task) finds them like a built-in key. */
  customProviders: CustomProvider[];
  e2bKey: string | null;
  savedE2bKey: string | null;
  pcSandboxId: string | null;
  pcCredentials: Record<string, SavedLogin>;
  loading: boolean;
  /** The keys document could not be read: apiKeys may be incomplete, do not treat as "no AI". */
  keysError: boolean;
  /** A key/model choice exists on this device but has not synced to the person's other devices. */
  syncError: string | null;
  saveProviderKey: (provider: ProviderId, key: string) => Promise<void>;
  /** Add (or edit, with existingId) a custom provider. Sealed on this device
   *  AND in Firebase like every key; usable the moment it saves, no test step.
   *  Editing with a blank key keeps the saved key. */
  saveCustomProvider: (input: { name: string; baseUrl: string; apiKey: string; model: string }, existingId?: string) => Promise<CustomProvider>;
  /** Delete a custom provider everywhere (tombstone, like a deleted key). */
  deleteCustomProvider: (id: string) => Promise<void>;
  /** Delete a saved key everywhere (tombstone: other devices drop it too, it cannot resurrect). */
  deleteProviderKey: (provider: ProviderId) => Promise<void>;
  /** After Sign in with ChatGPT / Disconnect: set (or clear with null) the reference the browser keeps for a provider. */
  setProviderRef: (provider: ProviderId, ref: string | null) => void;
  saveE2bKey: (key: string) => Promise<void>;
  deleteE2bKey: () => Promise<void>;
  savePcSandboxId: (sandboxId: string | null) => Promise<void>;
  savePcCredential: (siteKey: string, login: Partial<Record<"email" | "username" | "phone" | "password", string>>, once?: boolean) => Promise<void>;
};

const KeysContext = createContext<KeysState>({
  apiKeys: {}, customProviders: [], e2bKey: null, savedE2bKey: null, pcSandboxId: null, pcCredentials: {}, loading: true, keysError: false, syncError: null,
  saveProviderKey: async () => {}, saveCustomProvider: async () => { throw new Error("Not ready yet."); }, deleteCustomProvider: async () => {}, deleteProviderKey: async () => {}, setProviderRef: () => {}, saveE2bKey: async () => {}, deleteE2bKey: async () => {}, savePcSandboxId: async () => {}, savePcCredential: async () => {},
});

type UserDoc = {
  apiKeys?: Partial<Record<ProviderId, string>>;
  e2bKey?: string;
  pcSandboxId?: string;
  pcCredentials?: Record<string, SavedLogin>;
};

// Inside the desktop app (and only there) the computer key is this PC's own local key, so no E2B key is needed.
// On the website nothing changes: it keeps using the E2B key the user saved.
function desktopLocalKey(): string | null {
  if (typeof window === "undefined") return null;
  const k = (window as unknown as { venusDesktop?: { localKey?: string | null } }).venusDesktop?.localKey;
  return typeof k === "string" && k.startsWith("venus-local:") ? k : null;
}

const isPh = (v: unknown) => typeof v === "string" && v.startsWith("vault:");
const needsMigration = (d?: UserDoc) =>
  Boolean(d && (
    Object.values(d.apiKeys ?? {}).some((v) => v && !isPh(v)) ||
    (d.e2bKey && !isPh(d.e2bKey)) ||
    Object.values(d.pcCredentials ?? {}).some((c) => c && [c.email, c.username, c.phone, c.password].some((v) => v && !isPh(v)))
  ));

async function vault(body: Record<string, unknown>) {
  const res = await fetch("/api/vault", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(d?.error || "Could not save the secret.");
  return d;
}

export function KeysProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const [apiKeys, setApiKeys] = useState<Partial<Record<ProviderId, string>>>({});
  const [customProviders, setCustomProviders] = useState<CustomProvider[]>([]);
  // The key the person saved themselves (Free plan). Paid plans use the platform's computer: the marker below, no key needed.
  const [savedE2bKey, setE2bKey] = useState<string | null>(null);
  const access = useAccess();
  const [pcSandboxId, setPcSandboxId] = useState<string | null>(null);
  const [pcCredentials, setPcCredentials] = useState<Record<string, SavedLogin>>({});
  const [loading, setLoading] = useState(true);
  const [keysError, setKeysError] = useState(false);
  const [keySyncError, setKeySyncError] = useState<string | null>(null);
  const [modelSyncError, setModelSyncError] = useState<string | null>(null);

  // The pieces apiKeys is built from, kept in refs so the live watcher can
  // re-apply them when another device saves/deletes a key:
  // profile placeholders (website vault) + opened sealed keys + sign-in refs.
  const profileKeysRef = useRef<Partial<Record<ProviderId, string>>>({});
  const profileE2bRef = useRef<string | null>(null);
  const sealedRef = useRef<OpenedKeys>({});
  const tombstonesRef = useRef<Tombstones>({});
  const providerRefsRef = useRef<Partial<Record<ProviderId, string | null>>>({});

  function applyKeys() {
    const next: Partial<Record<ProviderId, string>> = { ...profileKeysRef.current };
    // A deleted key stays deleted: its old profile placeholder must not
    // resurrect it as "connected" on this or any other device.
    for (const name of Object.keys(tombstonesRef.current)) {
      if (!sealedRef.current[name]) delete next[name as ProviderId];
    }
    for (const [name, e] of Object.entries(sealedRef.current)) {
      // Custom providers are JSON in the sealed box, not a bare key: they are
      // exposed below as customProviders + apiKeys["custom:<id>"], never as a
      // raw entry a key lookup could mistake for a built-in provider's key.
      if (name !== "e2b" && !isCustomEntryName(name)) next[name as ProviderId] = e.value;
    }
    const customs = customProvidersFromOpened(sealedRef.current);
    for (const c of customs) next[c.providerId as ProviderId] = c.apiKey;
    setCustomProviders(customs);
    for (const [name, ref] of Object.entries(providerRefsRef.current)) {
      if (ref) next[name as ProviderId] = ref;
      else delete next[name as ProviderId];
    }
    setApiKeys(next);
    setE2bKey(
      desktopLocalKey() ??
      sealedRef.current.e2b?.value ??
      (tombstonesRef.current.e2b ? null : profileE2bRef.current),
    );
  }

  useEffect(() => {
    if (!user) {
      profileKeysRef.current = {}; profileE2bRef.current = null;
      sealedRef.current = {}; tombstonesRef.current = {}; providerRefsRef.current = {};
      setApiKeys({}); setCustomProviders([]); setE2bKey(null); setPcSandboxId(null); setPcCredentials({});
      setLoading(false); setKeysError(false); setKeySyncError(null); setModelSyncError(null);
      return;
    }
    let alive = true;
    const unsubscribes: Array<() => void> = [];
    setLoading(true); setKeysError(false); setKeySyncError(null); setModelSyncError(null);
    const read = async () => (await getDoc(doc(db, "users", user.uid))).data() as UserDoc | undefined;

    // Live sync: an already-open device picks up keys saved/deleted on
    // another device, and the model choice follows the person across
    // devices. Everything here is unsubscribed on sign-out/unmount.
    const startWatchers = () => {
      if (!alive || unsubscribes.length) return;
      unsubscribes.push(watchSealedKeys(user.uid, (opened, tombstones) => {
        if (!alive) return;
        // Merge with what this device already knows, newest wins, so a
        // snapshot that raced a just-saved/deleted key here cannot undo it.
        const nextOpened: OpenedKeys = { ...opened };
        const nextTomb: Tombstones = { ...tombstones };
        for (const [name, at] of Object.entries(tombstonesRef.current)) {
          if (at > (nextTomb[name] ?? -1)) nextTomb[name] = at;
        }
        for (const [name, e] of Object.entries(sealedRef.current)) {
          const cur = nextOpened[name];
          if ((!cur || e.updatedAt > cur.updatedAt) && e.updatedAt > (nextTomb[name] ?? -1)) {
            nextOpened[name] = e;
          }
        }
        for (const name of Object.keys(nextOpened)) {
          if ((nextTomb[name] ?? -1) >= nextOpened[name].updatedAt) delete nextOpened[name];
          else delete nextTomb[name];
        }
        sealedRef.current = nextOpened;
        tombstonesRef.current = nextTomb;
        applyKeys();
      }, (synced) => {
        if (alive) setKeySyncError(synced ? null : KEY_LIVE_SYNC_ERROR);
      }));

      const pushPref = (pref: ModelPref) => {
        pushModelPref(user.uid, pref)
          .then((final) => {
            if (!alive) return;
            // Another device chose something newer meanwhile: follow it.
            if (final.updatedAt > (getModelPref()?.updatedAt ?? 0)) applyRemoteModelPref(final);
            setModelSyncError(null);
          })
          .catch(() => { if (alive) setModelSyncError(MODEL_SYNC_ERROR); });
      };
      unsubscribes.push(watchModelPref(user.uid, (remote) => {
        if (!alive) return;
        const local = getModelPref();
        if (!remote) {
          // Nothing synced yet: this device's existing choice seeds Firebase.
          if (local) {
            const seeded = local.updatedAt > 0 ? local : { ...local, updatedAt: Date.now() };
            applyRemoteModelPref(seeded);
            pushPref(seeded);
          }
          return;
        }
        if (!local || remote.updatedAt > local.updatedAt) {
          applyRemoteModelPref(remote);
          setModelSyncError(null);
        } else if (local.updatedAt > remote.updatedAt) {
          pushPref(local); // this device is ahead (e.g. chosen while offline)
        } else {
          setModelSyncError(null);
        }
      }, () => { if (alive) setModelSyncError(MODEL_SYNC_ERROR); }));

      const onModelChanged = (e: Event) => {
        const pref = (e as CustomEvent<ModelPref>).detail;
        if (alive && pref) pushPref(pref);
      };
      window.addEventListener(MODEL_PREF_EVENT, onModelChanged);
      unsubscribes.push(() => window.removeEventListener(MODEL_PREF_EVENT, onModelChanged));
    };

    (async () => {
      let d = await read();
      // One-time, idempotent: encrypt anything that is still stored in plain text.
      const flag = `av:vault:${user.uid}`;
      if (needsMigration(d) || !localStorage.getItem(flag)) {
        try { await vault({ action: "migrate" }); localStorage.setItem(flag, "1"); d = await read(); }
        catch { /* VAULT_KEY not set yet: keep working with the old values */ }
      }
      if (!alive) return;
      // Sealed keys, device + Firebase: the same profile login opens the box
      // by itself on any device, so a saved key is never typed again. Legacy
      // plain device keys are sealed in once here, then the plain copy goes.
      const local = loadLocalKeys(user.uid);
      const legacy: Record<string, string> = {};
      for (const [name, value] of Object.entries(local.apiKeys)) {
        if (typeof value === "string" && value) legacy[name] = value;
      }
      if (local.e2bKey) legacy.e2b = local.e2bKey;
      let opened: OpenedKeys = {};
      let tombstones: Tombstones = {};
      try {
        const result = await syncSealedKeys(user.uid, legacy);
        opened = result.opened;
        tombstones = result.tombstones;
        if (Object.keys(legacy).length && result.firebaseSynced) clearLocalKeys(user.uid);
        if (!result.firebaseSynced &&
            (Object.keys(opened).length || Object.keys(tombstones).length || Object.keys(legacy).length)) {
          setKeySyncError(KEY_LIVE_SYNC_ERROR);
        }
      } catch { /* sealed box unreadable: profile placeholders below still show as connected */ }
      if (!alive) return;
      profileKeysRef.current = d?.apiKeys ?? {};
      profileE2bRef.current = d?.e2bKey && d.e2bKey !== MANAGED_E2B_KEY ? d.e2bKey : null;
      sealedRef.current = opened;
      tombstonesRef.current = tombstones;
      applyKeys();
      setPcSandboxId(d?.pcSandboxId ?? null);
      setPcCredentials(d?.pcCredentials ?? {});
      setLoading(false);
    })()
      .catch(() => { if (alive) { setKeysError(true); setLoading(false); } })
      .then(() => { startWatchers(); });
    return () => {
      alive = false;
      for (const off of unsubscribes) { try { off(); } catch { /* already gone */ } }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  // Paid plan (or the owner): the platform's cloud computer, the marker. Free plan: only the person's own saved E2B key (null = none yet,
  // and the app then opens Settings to ask for it). The desktop app keeps its own PC key. The server enforces the same rule.
  const ownKey = savedE2bKey && (savedE2bKey.startsWith("vault:") || isOwnE2bKey(savedE2bKey)) ? savedE2bKey : null;
  const e2bKey: string | null = desktopLocalKey() ? savedE2bKey : access?.access === "paid" ? MANAGED_E2B_KEY : ownKey;

  async function saveProviderKey(provider: ProviderId, key: string) {
    if (!user) throw new Error("You are signed out. Sign in again, then save the key.");
    if (!key.trim()) throw new Error("Paste your API key first.");
    if (key.trim().length > 512) throw new Error("That is too long for an API key. Paste only the key itself.");
    // Sealed on this device AND in Firebase: same login anywhere opens it
    // automatically, never typed again, never plain in either place.
    const { firebaseSynced } = await saveSealedKey(user.uid, provider, key);
    sealedRef.current = {
      ...sealedRef.current,
      [provider]: { value: key.trim(), hint: key.trim().slice(-4), updatedAt: Date.now() },
    };
    delete tombstonesRef.current[provider];
    delete providerRefsRef.current[provider];
    applyKeys();
    if (!firebaseSynced) {
      // Honest failure: usable here, NOT on the person's other devices yet.
      setKeySyncError(KEY_SYNC_ERROR);
      throw new Error(KEY_SYNC_ERROR);
    }
    setKeySyncError(null);
    // Mirror into the website server vault when reachable, so the website
    // profile shows the same key as connected. Best-effort only: the app
    // never waits on, or breaks without, the website server.
    void vault({ action: "set", name: `provider.${provider}`, value: key }).catch(() => {});
  }

  async function deleteProviderKey(provider: ProviderId) {
    if (!user) throw new Error("You are signed out. Sign in again, then remove the key.");
    const { firebaseSynced } = await deleteSealedKey(user.uid, provider);
    const nextSealed = { ...sealedRef.current };
    delete nextSealed[provider];
    sealedRef.current = nextSealed;
    tombstonesRef.current = { ...tombstonesRef.current, [provider]: Date.now() };
    delete providerRefsRef.current[provider];
    applyKeys();
    if (!firebaseSynced) {
      setKeySyncError(KEY_DELETE_SYNC_ERROR);
      throw new Error(KEY_DELETE_SYNC_ERROR);
    }
    setKeySyncError(null);
    void vault({ action: "delete", name: `provider.${provider}` }).catch(() => {});
  }

  async function saveCustomProvider(
    input: { name: string; baseUrl: string; apiKey: string; model: string },
    existingId?: string,
  ): Promise<CustomProvider> {
    if (!user) throw new Error("You are signed out. Sign in again, then save the provider.");
    const existing = existingId
      ? customProvidersFromOpened(sealedRef.current).find((c) => c.id === existingId)
      : undefined;
    if (existingId && !existing) throw new Error("That custom provider is no longer saved. Add it again.");
    const checked = validateCustomProviderInput(input, { keepKey: existing?.apiKey ?? "" });
    if (!checked.ok) throw new Error(checked.error);
    const value: CustomProviderValue = checked.value;
    const entryName = existing ? existing.id : newCustomEntryName();
    const sealedValue = serializeCustomProvider(value);
    // Same sealed box as every key: encrypted on this device AND in Firebase,
    // opens by itself after the same login on any device. No plain copy, and
    // deliberately no website-vault mirror — the custom endpoint + key stay
    // in the person's own sealed box only.
    const { firebaseSynced } = await saveSealedKey(user.uid, entryName, sealedValue);
    sealedRef.current = {
      ...sealedRef.current,
      [entryName]: { value: sealedValue, hint: value.apiKey.slice(-4), updatedAt: Date.now() },
    };
    delete tombstonesRef.current[entryName];
    applyKeys();
    if (!firebaseSynced) {
      setKeySyncError(KEY_SYNC_ERROR);
      throw new Error(KEY_SYNC_ERROR);
    }
    setKeySyncError(null);
    return { id: entryName, providerId: `custom:${entryName}`, ...value, updatedAt: Date.now() };
  }

  async function deleteCustomProvider(id: string) {
    if (!user) throw new Error("You are signed out. Sign in again, then remove the provider.");
    if (!isCustomEntryName(id)) throw new Error("That custom provider is no longer saved.");
    const { firebaseSynced } = await deleteSealedKey(user.uid, id);
    const nextSealed = { ...sealedRef.current };
    delete nextSealed[id];
    sealedRef.current = nextSealed;
    tombstonesRef.current = { ...tombstonesRef.current, [id]: Date.now() };
    applyKeys();
    if (!firebaseSynced) {
      setKeySyncError(KEY_DELETE_SYNC_ERROR);
      throw new Error(KEY_DELETE_SYNC_ERROR);
    }
    setKeySyncError(null);
  }

  function setProviderRef(provider: ProviderId, ref: string | null) {
    if ((providerRefsRef.current[provider] ?? undefined) === (ref ?? undefined) &&
        (apiKeys[provider] ?? null) === ref) return; // no change, no re-render loop
    providerRefsRef.current = { ...providerRefsRef.current, [provider]: ref };
    applyKeys();
  }

  async function saveE2bKey(key: string) {
    if (!user) throw new Error("You are signed out. Sign in again, then save the key.");
    if (!key.trim()) throw new Error("Paste your E2B key first.");
    const { firebaseSynced } = await saveSealedKey(user.uid, "e2b", key);
    sealedRef.current = {
      ...sealedRef.current,
      e2b: { value: key.trim(), hint: key.trim().slice(-4), updatedAt: Date.now() },
    };
    delete tombstonesRef.current.e2b;
    applyKeys();
    if (!firebaseSynced) {
      setKeySyncError(KEY_SYNC_ERROR);
      throw new Error(KEY_SYNC_ERROR);
    }
    setKeySyncError(null);
    void vault({ action: "set", name: "e2b", value: key }).catch(() => {});
  }

  async function deleteE2bKey() {
    if (!user) throw new Error("You are signed out. Sign in again, then remove the key.");
    const { firebaseSynced } = await deleteSealedKey(user.uid, "e2b");
    const nextSealed = { ...sealedRef.current };
    delete nextSealed.e2b;
    sealedRef.current = nextSealed;
    tombstonesRef.current = { ...tombstonesRef.current, e2b: Date.now() };
    applyKeys();
    if (!firebaseSynced) {
      setKeySyncError(KEY_DELETE_SYNC_ERROR);
      throw new Error(KEY_DELETE_SYNC_ERROR);
    }
    setKeySyncError(null);
    void vault({ action: "delete", name: "e2b" }).catch(() => {});
  }

  // Not a secret, and the only field the Firestore rules let the browser write on your user document.
  async function savePcSandboxId(sandboxId: string | null) {
    if (!user) return;
    setPcSandboxId(sandboxId);
    await setDoc(doc(db, "users", user.uid), { pcSandboxId: sandboxId }, { merge: true });
  }

  async function savePcCredential(siteKey: string, login: Partial<Record<"email" | "username" | "phone" | "password", string>>, once = false) {
    if (!user) throw new Error("You are signed out. Sign in again, then save the login.");
    // One canonical key however the site was named ("github.com" / "GitHub" -> "githubcom"),
    // A complete login replaces the old one; a one-step save (username card, then password
    // card) merges server-side so neither step wipes the other (mergeSavedLogin).
    const site = loginSiteKey(siteKey);
    if (!site) throw new Error("Which site is this login for?");
    const d = await vault({ action: "saveCredential", site, values: login, once });
    setPcCredentials((prev) => ({ ...prev, [site]: d as SavedLogin }));
  }

  // Always-on is automatic (Prince, 31 Dec: no button, no switch). Once
  // keys are loaded, seal the current provider key on the server by itself
  // so routines and long work finish with the app closed. Silent on free
  // plan/offline; re-runs by itself when the key or model changes.
  useEffect(() => {
    if (!user || loading) return;
    const t = setTimeout(() => { void ensureAlwaysOn(apiKeys, getModelPref()); }, 1500);
    return () => clearTimeout(t);
  }, [user, loading, apiKeys]);

  return (
    <KeysContext.Provider value={{
      apiKeys, customProviders, e2bKey, savedE2bKey, pcSandboxId, pcCredentials, loading, keysError,
      syncError: keySyncError ?? modelSyncError,
      saveProviderKey, saveCustomProvider, deleteCustomProvider, deleteProviderKey, setProviderRef, saveE2bKey, deleteE2bKey,
      savePcSandboxId, savePcCredential,
    }}>
      {children}
    </KeysContext.Provider>
  );
}

export function useKeys() {
  return useContext(KeysContext);
}
