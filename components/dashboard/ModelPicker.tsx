"use client";

import { memo, useCallback, useDeferredValue, useEffect, useMemo, useState } from "react";
import { Check, ChevronDown, Search } from "lucide-react";
import { PROVIDERS, providerMeta, type ProviderId } from "@/lib/providers";
import FountBadge from "@/components/fount/FountBadge";
import GlassSheet from "@/components/ui/GlassSheet";
import { POWER_LEVELS, powerInfo, type PowerLevel } from "@/lib/power";
import { isRealProviderKey, listModelsDirect, parseServerModelIds } from "@/lib/model-catalog-client";
import { useKeys } from "@/lib/keys-context";
import { isCustomProviderId } from "@/lib/custom-provider-core.mjs";
import { hasOpencodeEngine, opencodeBridge } from "@/lib/opencode-free";

// Session-lifetime cache so switching between chats on the same
// provider/key doesn't re-fetch every time.
const modelCache = new Map<string, string[]>();

/** "models/gemini-3.5-flash-lite" -> "gemini-3.5-flash-lite", and a short readable label for the pill */
function shortModel(id: string): string {
  const base = String(id || "").replace(/^models\//, "").replace(/^[^/]+\//, "");
  return base.length > 26 ? base.slice(0, 25) + "…" : base || "Model";
}

/**
 * The model chooser.
 *  - variant="inline" (default): the two small drop-downs, used on the Venus Pro start page.
 *  - variant="pill": a pill like Claude's ("Sonnet 5.5 · Medium") that opens a sheet with the providers and a searchable list of models.
 */
function ModelPicker({
  provider,
  model,
  apiKeys,
  onChange,
  variant = "inline",
  power,
  onPowerChange,
}: {
  provider: ProviderId;
  model: string;
  apiKeys: Partial<Record<ProviderId, string>>;
  onChange: (provider: ProviderId, model: string) => void;
  variant?: "inline" | "pill";
  /** Power adjuster (pill only). Shown when both are given. */
  power?: PowerLevel;
  onPowerChange?: (level: PowerLevel) => void;
}) {
  const { customProviders } = useKeys();
  // Free models need no key, so the provider is always switchable here like
  // a normal model (Prince, 1 Jan) — in the PC app the engine installs
  // itself; elsewhere picking one gives the honest PC-app message.
  const available = useMemo(() => PROVIDERS.filter((p) => apiKeys[p.id] || p.id === "opencodefree"), [apiKeys]);
  const customOf = (id: ProviderId) => customProviders.find((c) => c.providerId === id);
  const [models, setModels] = useState<string[]>(providerMeta(provider).models);
  const [loading, setLoading] = useState(false);
  const [customDraft, setCustomDraft] = useState("");
  const [keyError, setKeyError] = useState("");
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  // the provider shown inside the sheet (the chat only changes when a model is picked)
  const [sheetProvider, setSheetProvider] = useState<ProviderId>(provider);

  const activeProvider = variant === "pill" && open ? sheetProvider : provider;
  const key = apiKeys[activeProvider];

  useEffect(() => { setSheetProvider(provider); }, [provider]);

  useEffect(() => {
    setKeyError("");
    // Custom provider: exactly the one model the person saved with it. No
    // model-list call (their endpoint may not offer one) and no error note.
    const custom = customOf(activeProvider);
    if (custom) {
      setModels([custom.model]);
      setLoading(false);
      return;
    }
    if (isCustomProviderId(activeProvider)) {
      setModels([]);
      setKeyError("This custom provider is no longer saved. Add it again in Settings → API providers, or pick another model.");
      return;
    }
    if (activeProvider === "opencodefree") {
      // Live free list from the engine when it is installed; bundled list
      // until then. No key, no model-list call.
      setModels(providerMeta(activeProvider).models);
      if (hasOpencodeEngine()) {
        void opencodeBridge()?.opencodeStatus?.().then((st) => {
          const live = st?.freeModels?.length ? st.freeModels : st?.models;
          if (live?.length) setModels(live);
        }).catch(() => {});
      }
      return;
    }
    if (!key) {
      setModels(providerMeta(activeProvider).models);
      return;
    }
    const cacheKey = `${activeProvider}:${key}`;
    const cached = modelCache.get(cacheKey);
    if (cached) {
      setModels(cached);
      return;
    }

    let cancelled = false;
    setLoading(true);
    // Bundled app: no Next server inside, so /api/models returns the fallback
    // page (200, no list) — that is why only the old fallback models showed.
    // The user's real key is on this device, so list straight from the
    // provider. A vault: placeholder (website profile) keeps the server path,
    // where the placeholder is resolved server-side. Either way the response
    // shape is validated; a failure keeps the fallback list with a short
    // friendly note (never technical error text).
    const load = async (): Promise<string[] | null> => {
      if (isRealProviderKey(key)) {
        const direct = await listModelsDirect(activeProvider, key);
        if (direct && direct.length > 0) return direct.map((m) => m.id);
        if (direct) throw new Error("model-list-failed"); // answered, but no usable models
        return null; // provider has no listing endpoint: fallback list, no note
      }
      const res = await fetch("/api/models", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: activeProvider, apiKey: key }),
      });
      const data: unknown = await res.json().catch(() => ({}));
      const serverError =
        data && typeof data === "object" && typeof (data as { error?: unknown }).error === "string"
          ? String((data as { error: string }).error)
          : "";
      if (!res.ok || serverError) {
        throw new Error(/decrypt|server key/i.test(serverError) ? "saved-key-unreadable" : "model-list-failed");
      }
      const ids = parseServerModelIds(data);
      if (ids) return ids;
      // { models: null } = server has no listing for this provider (fallback,
      // no note). Anything else (e.g. {} from a fallback page) is a failure.
      if (data && typeof data === "object" && (data as { models?: unknown }).models === null) return null;
      throw new Error("model-list-failed");
    };
    load()
      .then((list) => {
        if (cancelled) return;
        if (list && list.length > 0) {
          modelCache.set(cacheKey, list);
          setModels(list);
        } else {
          setModels(providerMeta(activeProvider).models);
        }
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        // Do not cache a failure, and say plainly why the list is short.
        setKeyError(
          e instanceof Error && e.message === "saved-key-unreadable"
            ? "Saved key could not be read. Re-enter it in API keys to see all models."
            : "Could not load the full model list. Showing the usual models — check the key in API keys."
        );
        setModels(providerMeta(activeProvider).models);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeProvider, key, customProviders]);

  const deferredQ = useDeferredValue(q);
  const filtered = useMemo(() => {
    const n = deferredQ.trim().toLowerCase();
    return n ? models.filter((m) => m.toLowerCase().includes(n)) : models;
  }, [models, deferredQ]);

  // Stable handlers so the memoised chips/rows below skip re-rendering
  // while the search box is typed in (only rows whose props change paint).
  const pickProvider = useCallback((p: ProviderId) => {
    setSheetProvider(p);
    setQ("");
  }, []);
  const pickModel = useCallback((p: ProviderId, m: string) => {
    onChange(p, m);
    setOpen(false);
    setQ("");
  }, [onChange]);

  if (available.length === 0 && customProviders.length === 0) return null;

  const isCustomModel = !loading && !isCustomProviderId(provider) && !models.includes(model) && activeProvider === provider;
  const activeCustom = customOf(provider);
  const sheetCustom = customOf(sheetProvider);

  function commitCustom() {
    if (customDraft.trim()) {
      onChange(activeProvider, customDraft.trim());
      if (variant === "pill") setOpen(false);
    }
  }

  // ------------------------------------------------------------------ pill (Claude style)
  if (variant === "pill") {
    return (
      <>
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-haspopup="dialog"
          aria-label={`Model: ${activeCustom ? activeCustom.name : model}. Tap to change`}
          title={activeCustom ? `${activeCustom.name} · ${model}` : `${providerMeta(provider).label} · ${model}`}
          className="press flex h-10 min-w-0 max-w-full items-center gap-1.5 rounded-full bg-panel2 px-3 text-[13px] text-ink transition-colors hover:bg-line/70 sm:h-9"
        >
          <span className="truncate font-medium">{activeCustom ? activeCustom.name : shortModel(model)}</span>
          {power && onPowerChange && <span className="shrink-0 text-muted">{powerInfo(power, provider, model).title}</span>}
          <ChevronDown size={14} className="shrink-0 text-muted" />
        </button>

        <GlassSheet open={open} onClose={() => setOpen(false)} title="Choose a model">
          {power && onPowerChange && (
            <div className="mb-4 rounded-2xl border border-line bg-panel/70 p-3.5">
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-[13.5px] font-medium text-ink">Power</span>
                <span className="min-w-0 truncate text-[12px] text-muted" aria-live="polite">
                  Now performs like {powerInfo(power, provider, model).likeModel}
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={POWER_LEVELS.length - 1}
                step={1}
                value={POWER_LEVELS.indexOf(power)}
                onChange={(e) => onPowerChange(POWER_LEVELS[Number(e.target.value)])}
                aria-label="Power level"
                aria-valuetext={powerInfo(power, provider, model).title}
                className="mt-3 h-6 w-full cursor-pointer accent-gold"
              />
              <div className="mt-1 flex justify-between text-[12px]">
                {POWER_LEVELS.map((l) => (
                  <button
                    key={l}
                    type="button"
                    onClick={() => onPowerChange(l)}
                    className={`press ${l === power ? "font-medium text-gold" : "text-muted"}`}
                  >
                    {powerInfo(l, provider, model).title}
                  </button>
                ))}
              </div>
              <p className="mt-2 text-[12px] text-muted">{powerInfo(power, provider, model).blurb}</p>
            </div>
          )}
          <div className="mb-3 flex gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {available.map((p) => (
              <ProviderChip key={p.id} id={p.id} label={p.label.replace(/\s*\(.*\)$/, "")} pressed={sheetProvider === p.id} onPick={pickProvider} />
            ))}
            {customProviders.map((c) => (
              <ProviderChip key={c.id} id={c.providerId as ProviderId} label={c.name} pressed={sheetProvider === c.providerId} onPick={pickProvider} />
            ))}
          </div>

          <div className="mb-2 flex items-center gap-2 rounded-2xl border border-line bg-bg/60 px-3 py-2.5">
            <Search size={15} className="shrink-0 text-faint" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={loading ? "Loading your models…" : `Search ${models.length} models`}
              aria-label="Search models"
              className="w-full bg-transparent text-[15px] text-ink placeholder:text-faint focus:outline-none md:text-sm"
            />
          </div>

          <div className="overflow-hidden rounded-2xl border border-line bg-panel/70">
            {loading && <p className="px-4 py-6 text-center text-sm text-muted">Loading your models…</p>}
            {!loading && filtered.length === 0 && <p className="px-4 py-6 text-center text-sm text-faint">No model matches “{deferredQ}”.</p>}
            {!loading &&
              filtered.slice(0, 60).map((m, i) => (
                <ModelRow
                  key={m}
                  providerId={sheetProvider}
                  modelId={m}
                  label={sheetCustom ? sheetCustom.name : m}
                  sublabel={sheetCustom ? m : undefined}
                  on={m === model && sheetProvider === provider}
                  first={i === 0}
                  onPick={pickModel}
                />
              ))}
          </div>

          {sheetCustom ? (
            <p className="mt-3 text-[12px] text-muted">Your own provider. Change its URL, key or model in Settings → API providers.</p>
          ) : (
          <div className="mt-3 flex items-center gap-2">
            <input
              value={customDraft}
              onChange={(e) => setCustomDraft(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && commitCustom()}
              placeholder="Or type an exact model id"
              aria-label="Custom model id"
              className="min-w-0 flex-1 rounded-2xl border border-line bg-bg/60 px-3.5 py-2.5 text-[15px] text-ink placeholder:text-faint focus:border-gold/60 focus:outline-none md:text-sm"
            />
            <button
              type="button"
              onClick={commitCustom}
              disabled={!customDraft.trim()}
              className="press shrink-0 rounded-2xl bg-white px-4 py-2.5 text-sm font-medium text-bg disabled:opacity-40"
            >
              Use
            </button>
          </div>
          )}

          <div className="mt-3 flex items-center gap-2">
            <FountBadge model={model} />
            {keyError && <p className="text-[11px] text-red-300">{keyError}</p>}
          </div>
        </GlassSheet>
      </>
    );
  }

  // ------------------------------------------------------------------ inline (original two drop-downs)
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <select
        value={provider}
        onChange={(e) => {
          const nextProvider = e.target.value as ProviderId;
          const custom = customOf(nextProvider);
          if (custom) { onChange(nextProvider, custom.model); return; }
          const nextKey = apiKeys[nextProvider];
          const cached = nextKey ? modelCache.get(`${nextProvider}:${nextKey}`) : undefined;
          onChange(nextProvider, cached?.[0] ?? providerMeta(nextProvider).models[0]);
        }}
        className="rounded-md border border-line bg-panel2 px-2 py-1 text-xs text-ink"
      >
        {available.map((p) => (
          <option key={p.id} value={p.id}>
            {p.label}
          </option>
        ))}
        {customProviders.map((c) => (
          <option key={c.id} value={c.providerId}>
            {c.name}
          </option>
        ))}
      </select>

      <select
        value={loading ? "" : isCustomModel ? "__custom" : model}
        onChange={(e) => {
          if (e.target.value === "__custom") {
            setCustomDraft("");
          } else {
            onChange(provider, e.target.value);
          }
        }}
        disabled={loading}
        className="rounded-md border border-line bg-panel2 px-2 py-1 text-xs text-ink disabled:opacity-50"
      >
        {loading ? (
          <option value="">Loading your models…</option>
        ) : (
          <>
            {models.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
            {!isCustomProviderId(provider) && <option value="__custom">Custom model…</option>}
          </>
        )}
      </select>

      {isCustomModel && (
        <input
          value={customDraft}
          onChange={(e) => setCustomDraft(e.target.value)}
          onBlur={commitCustom}
          onKeyDown={(e) => e.key === "Enter" && commitCustom()}
          placeholder="exact model id, then press Enter"
          className="w-44 rounded-md border border-line bg-panel2 px-2 py-1 text-xs text-ink placeholder:text-faint"
        />
      )}

      <FountBadge model={model} />

      {keyError && <p className="w-full text-[11px] text-red-300">{keyError}</p>}
    </div>
  );
}

/** One provider chip in the sheet; memoised so search typing does not repaint every chip. */
const ProviderChip = memo(function ProviderChip({ id, label, pressed, onPick }: {
  id: ProviderId;
  label: string;
  pressed: boolean;
  onPick: (p: ProviderId) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onPick(id)}
      aria-pressed={pressed}
      className={`press shrink-0 rounded-full border px-3.5 py-1.5 text-[13px] transition-colors ${
        pressed ? "border-gold/60 bg-gold/15 text-gold" : "border-line bg-panel text-muted"
      }`}
    >
      {label}
    </button>
  );
});

/** One model row in the sheet; memoised so search typing only repaints rows that change. */
const ModelRow = memo(function ModelRow({ providerId, modelId, label, sublabel, on, first, onPick }: {
  providerId: ProviderId;
  modelId: string;
  label: string;
  sublabel?: string;
  on: boolean;
  first: boolean;
  onPick: (p: ProviderId, m: string) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onPick(providerId, modelId)}
      className={`press flex w-full items-center gap-3 px-3.5 py-2.5 text-left text-[13.5px] transition-colors hover:bg-panel2/70 ${!first ? "border-t border-line/70" : ""} ${on ? "bg-panel2/80 text-ink" : "text-ink"}`}
    >
      <span className="min-w-0 flex-1">
        <span className="block truncate">{label}</span>
        {sublabel && <span className="block truncate text-[12px] text-muted">{sublabel}</span>}
      </span>
      {on && <Check size={16} className="shrink-0 text-gold" />}
    </button>
  );
});

// Memo: draft keystrokes in the page must not re-render the picker pill.
export default memo(ModelPicker);
