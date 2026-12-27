"use client";
// Always-on opt-in card (Settings + first routine). The key leaves the device
// ONLY when the owner taps the switch-on button here; switching off deletes
// the sealed server copy and stops running background work.
import { useCallback, useEffect, useMemo, useState } from "react";
import { CheckCircle2, LoaderCircle, Moon, Square } from "lucide-react";
import { useKeys } from "@/lib/keys-context";
import { PROVIDERS, providerMeta, type ProviderId } from "@/lib/providers";
import { getModelPref } from "@/lib/model-pref";
import { ALWAYS_ON_COPY, isLiveJob, JOB_STATUS_LABEL } from "@/lib/always-on-jobs-core";
import {
  alwaysOnState, disableAlwaysOn, enableAlwaysOn, stopBackgroundJob,
  type AlwaysOnState,
} from "@/lib/always-on-client";
import { friendlyErrorText } from "@/lib/friendly-error";

const PLAN_PROVIDERS: ProviderId[] = ["chatgpt", "claudeplan", "chatgptplan"];

export default function AlwaysOnCard({ compact = false }: { compact?: boolean }) {
  const { apiKeys } = useKeys();
  const [state, setState] = useState<AlwaysOnState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");

  const usable = useMemo(
    () => PROVIDERS.filter((p) => !PLAN_PROVIDERS.includes(p.id)
      && apiKeys[p.id] && !String(apiKeys[p.id]).startsWith("vault:")),
    [apiKeys],
  );
  const pref = typeof window !== "undefined" ? getModelPref() : null;
  const [provider, setProvider] = useState<string>("");
  const [model, setModel] = useState<string>("");
  useEffect(() => {
    if (!provider && usable.length) {
      const first = usable.find((p) => p.id === pref?.provider) ?? usable[0];
      setProvider(first.id);
      if (pref?.provider === first.id && pref.model) setModel(pref.model);
    }
  }, [usable, provider, pref?.provider, pref?.model]);

  const load = useCallback(async () => {
    try { setState(await alwaysOnState()); }
    catch { setState({ enabled: false, provider: "", model: "", jobs: [] }); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const act = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true); setError(""); setNote("");
    try { await fn(); setNote(done); await load(); }
    catch (e) { setError(friendlyErrorText(e, "That did not go through. Try again.")); }
    finally { setBusy(false); }
  };

  if (!state) return (
    <div className="flex items-center gap-2 rounded-2xl border border-line bg-panel px-4 py-3 text-sm text-muted">
      <LoaderCircle size={15} className="animate-spin" /> Checking always-on…
    </div>
  );

  return (
    <div className="rounded-3xl border border-line bg-panel p-5 shadow-panel">
      <div className="flex items-center gap-2.5">
        <span className="flex h-9 w-9 items-center justify-center rounded-full bg-panel2 text-gold">
          <Moon size={17} />
        </span>
        <div className="min-w-0">
          <h3 className="text-[15px] font-semibold text-ink">{ALWAYS_ON_COPY.title}</h3>
          <p className="text-[13px] text-muted">{ALWAYS_ON_COPY.headline}</p>
        </div>
        {state.enabled && (
          <span className="ml-auto flex shrink-0 items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-500">
            <CheckCircle2 size={12} /> On
          </span>
        )}
      </div>

      {!compact && (
        <ul className="mt-3 space-y-1.5 text-[13px] leading-relaxed text-muted">
          {ALWAYS_ON_COPY.bullets.map((b) => <li key={b} className="flex gap-2"><span aria-hidden="true">•</span>{b}</li>)}
        </ul>
      )}

      {state.enabled ? (
        <>
          <p className="mt-3 text-[13px] text-muted">
            {ALWAYS_ON_COPY.onNote} Running with your {providerMeta(state.provider as ProviderId)?.label ?? state.provider} key
            {state.model ? <> · <span className="text-ink">{state.model}</span></> : null}.
          </p>
          {state.jobs.length > 0 && (
            <div className="mt-3 space-y-2">
              {state.jobs.slice(0, 6).map((j) => (
                <div key={j.id} className="flex items-center gap-2 rounded-xl border border-line bg-bg px-3 py-2 text-[13px]">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-ink">{j.title}</span>
                    <span className="block text-[11px] text-faint">
                      {JOB_STATUS_LABEL[j.status] ?? j.status}{isLiveJob(j.status) && j.step > 0 ? ` · step ${j.step}` : ""}
                    </span>
                  </span>
                  {isLiveJob(j.status) && (
                    <button type="button" disabled={busy} aria-label={`Stop ${j.title}`}
                      onClick={() => act(() => stopBackgroundJob(j.id), "Stopping that work.")}
                      className="flex shrink-0 items-center gap-1 rounded-lg border border-line px-2.5 py-1 text-xs text-ink disabled:opacity-50">
                      <Square size={11} /> Stop
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
          <button type="button" disabled={busy}
            onClick={() => act(() => disableAlwaysOn(), "Always-on is off. Your saved key was deleted from the server.")}
            className="mt-4 rounded-xl border border-red-400/50 px-4 py-2.5 text-sm font-medium text-red-400 disabled:opacity-50">
            {ALWAYS_ON_COPY.disable}
          </button>
        </>
      ) : usable.length === 0 ? (
        <p className="mt-3 text-[13px] leading-relaxed text-muted">
          Save an API key first (Settings → API keys — OpenAI, Anthropic, Gemini and others work;
          a ChatGPT/Claude plan sign-in cannot run in the background), then come back here.
        </p>
      ) : (
        <>
          <div className="mt-4 grid gap-2 sm:grid-cols-2">
            <label className="text-[12px] text-faint">
              Provider
              <select value={provider} onChange={(e) => setProvider(e.target.value)}
                className="mt-1 w-full rounded-xl border border-line bg-bg px-3 py-2.5 text-sm text-ink focus:border-gold focus:outline-none">
                {usable.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
              </select>
            </label>
            <label className="text-[12px] text-faint">
              Model
              <input value={model} onChange={(e) => setModel(e.target.value)}
                placeholder="e.g. gpt-5, claude-sonnet-4-5"
                className="mt-1 w-full rounded-xl border border-line bg-bg px-3 py-2.5 text-sm text-ink placeholder:text-faint focus:border-gold focus:outline-none" />
            </label>
          </div>
          <button type="button" disabled={busy || !provider || !model.trim()}
            onClick={() => act(
              () => enableAlwaysOn(provider, model.trim(), String(apiKeys[provider as ProviderId] ?? "")),
              "Always-on is on. Close the app whenever you like — work finishes and the result arrives with a notification.",
            )}
            className="mt-4 rounded-xl bg-accent px-4 py-2.5 text-sm font-medium text-white disabled:opacity-50">
            {busy ? "Switching on…" : ALWAYS_ON_COPY.enable}
          </button>
        </>
      )}
      {note && <p className="mt-3 text-[13px] text-emerald-500">{note}</p>}
      {error && <p className="mt-3 text-[13px] text-red-400">{error}</p>}
    </div>
  );
}
