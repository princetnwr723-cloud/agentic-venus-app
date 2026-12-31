"use client";
// Always-on status (Prince, 31 Dec: "Koi button mat dena always on rahega
// agent"). There is NO switch and NO on/off button anywhere — the agent is
// always-on by itself once an API key is saved. This card only shows the
// honest state and any background work running right now.
import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Moon, Square } from "lucide-react";
import { isLiveJob, JOB_STATUS_LABEL } from "@/lib/always-on-jobs-core";
import {
  alwaysOnState, stopBackgroundJob, type AlwaysOnState,
} from "@/lib/always-on-client";

export default function AlwaysOnCard() {
  const [state, setState] = useState<AlwaysOnState | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { setState(await alwaysOnState()); }
    catch { setState({ enabled: false, provider: "", model: "", jobs: [] }); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const live = (state?.jobs ?? []).filter((j) => isLiveJob(j.status));

  return (
    <div className="rounded-2xl border border-line bg-panel px-4 py-3">
      <div className="flex items-center gap-2.5">
        <span className="flex h-8 w-8 items-center justify-center rounded-full bg-panel2 text-gold">
          <Moon size={15} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-semibold text-ink">Always-on agent</p>
          <p className="text-[12px] leading-relaxed text-muted">
            {state?.enabled
              ? "On by itself — routines and long work finish even with the app closed. The result comes to your chat with a notification."
              : "Save an API key and a paid plan or trial, and background work runs by itself — app closed or open."}
          </p>
        </div>
        {state?.enabled && (
          <span className="flex shrink-0 items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-500">
            <CheckCircle2 size={12} /> On
          </span>
        )}
      </div>
      {live.length > 0 && (
        <div className="mt-2.5 space-y-1.5">
          {live.slice(0, 4).map((j) => (
            <div key={j.id} className="flex items-center gap-2 rounded-xl border border-line bg-bg px-3 py-2 text-[12px]">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-ink">{j.title}</span>
                <span className="block text-[11px] text-faint">
                  {JOB_STATUS_LABEL[j.status] ?? j.status}{j.step > 0 ? ` · step ${j.step}` : ""}
                </span>
              </span>
              <button type="button" disabled={busy} aria-label={`Stop ${j.title}`}
                onClick={async () => {
                  setBusy(true);
                  try { await stopBackgroundJob(j.id); await load(); }
                  catch { /* card refreshes on next open */ }
                  finally { setBusy(false); }
                }}
                className="flex shrink-0 items-center gap-1 rounded-lg border border-line px-2.5 py-1 text-xs text-ink disabled:opacity-50">
                <Square size={11} /> Stop
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
