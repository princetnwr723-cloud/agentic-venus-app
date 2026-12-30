// Model/provider preference sync — pure rules, shared by lib/model-pref.ts
// and the guard tests. The preference itself (provider + model id) is not a
// secret; it lives in Firebase at users/{uid}/tijori/appPrefs (owner-only
// rule, same area as the sealed keys) so a new chat on any device starts on
// the provider/model last chosen on any device. Newest choice wins.

/**
 * Validate a stored preference (device or Firebase copy). Old device copies
 * have no updatedAt — they count as time 0, so any synced choice beats them,
 * and they seed Firebase only when nothing is synced yet.
 * `validProviders` is the list of known provider ids.
 */
export function normalizeModelPref(raw, validProviders) {
  if (!raw || typeof raw !== "object") return null;
  const provider = typeof raw.provider === "string" ? raw.provider : "";
  const model = typeof raw.model === "string" ? raw.model.trim() : "";
  // Built-in providers, plus a person's own "Add custom" provider
  // ("custom:cx…", lib/custom-provider-core.mjs) — choosing it on one device
  // must be the model a new chat starts on everywhere.
  if (!validProviders.includes(provider) && !/^custom:cx[0-9a-f]{14}$/.test(provider)) return null;
  if (!model || model.length > 200) return null;
  const updatedAt =
    typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) && raw.updatedAt > 0
      ? raw.updatedAt
      : 0;
  return { provider, model, updatedAt };
}

/** The newer of two preferences (either may be null). Ties keep `a`. */
export function newerModelPref(a, b) {
  if (!a) return b ?? null;
  if (!b) return a;
  return b.updatedAt > a.updatedAt ? b : a;
}

export function sameModelPref(a, b) {
  if (!a || !b) return a === b;
  return a.provider === b.provider && a.model === b.model && a.updatedAt === b.updatedAt;
}
