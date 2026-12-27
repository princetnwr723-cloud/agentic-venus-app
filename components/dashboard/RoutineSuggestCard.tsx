"use client";

// After a tool connects, the agent asks once: check 2 times a day, or 3?
// One tap creates the routine — the user sets up nothing. No always-on
// server: exact alarm -> notification -> app opens -> check runs here.
import { useEffect, useState } from "react";
import { BellRing, CheckCircle2, LoaderCircle } from "lucide-react";
import { auth } from "@/lib/firebase";
import { createRoutine, deleteRoutine, listRoutinesForChat, updateRoutine } from "@/lib/routines";
import {
  ROUTINE_TOKEN_NOTE, hasSuggestedRoutine, optionsForOpenHours, routineNameFor, routineSuggestionForApp,
  type RoutineOption,
} from "@/lib/routine-suggest-core";
import { friendlyErrorText } from "@/lib/friendly-error";

export default function RoutineSuggestCard({ app, chatId }: { app: string; chatId: string }) {
  const s = routineSuggestionForApp(app);
  const [state, setState] = useState<"checking" | "ask" | "done" | "hidden">("checking");
  const [busy, setBusy] = useState(0);
  const [err, setErr] = useState("");
  const [routineId, setRoutineId] = useState("");
  const [chosen, setChosen] = useState<RoutineOption | null>(null);
  const dismissKey = `routine-suggest-dismissed:${chatId}:${app}`;
  const [options, setOptions] = useState(s?.options ?? []);
  useEffect(() => {
    if (!s) return;
    try {
      const hours = JSON.parse(localStorage.getItem("venus-open-hours") || "[]") as number[];
      setOptions(optionsForOpenHours(Array.isArray(hours) ? hours : []));
    } catch { /* fixed times stay */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [app]);

  useEffect(() => {
    if (!s) { setState("hidden"); return; }
    try { if (localStorage.getItem(dismissKey)) { setState("hidden"); return; } } catch { /* private mode */ }
    const uid = auth.currentUser?.uid;
    if (!uid) { setState("ask"); return; }
    let alive = true;
    listRoutinesForChat(uid, chatId)
      .then((rs) => { if (alive) setState(hasSuggestedRoutine(rs.map((r) => r.name), s.app) ? "hidden" : "ask"); })
      .catch(() => { if (alive) setState("ask"); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [app, chatId]);

  if (!s || state === "checking" || state === "hidden") return null;

  async function choose(o: RoutineOption) {
    const uid = auth.currentUser?.uid;
    if (!uid) { setErr("Sign in first, then I can set this up."); return; }
    setBusy(o.timesPerDay); setErr("");
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
      if (routineId) {
        await updateRoutine(uid, routineId, { schedule: { kind: "cron", expr: o.cron, tz } });
      } else {
        const r = await createRoutine(uid, {
          chatId, name: routineNameFor(s!), instructions: s!.instructions,
          everyMinutes: 720, startAt: Date.now(),
          schedule: { kind: "cron", expr: o.cron, tz },
          mode: "agent", allowWrites: false, notify: "smart", toChat: true, maxRunsPerDay: 3,
        });
        setRoutineId(r.id);
      }
      setChosen(o); setState("done");
    } catch (e) { setErr(friendlyErrorText(e, "Could not set that up. Try again.")); }
    setBusy(0);
  }

  async function turnOff() {
    const uid = auth.currentUser?.uid;
    if (uid && routineId) { try { await deleteRoutine(uid, routineId); } catch { /* already gone */ } }
    try { localStorage.setItem(dismissKey, "1"); } catch { /* ignore */ }
    setState("hidden");
  }

  return (
    <div className="mt-3 rounded-xl border border-line bg-panel2/60 p-3">
      {state === "done" && chosen ? (
        <>
          <p className="flex items-center gap-1.5 text-sm font-medium text-ink">
            <CheckCircle2 size={15} className="text-avatar-teal" /> Done — I have got this. I will check {chosen.timesPerDay} times a day ({chosen.label}).
          </p>
          <p className="mt-1 text-[11px] leading-relaxed text-muted">
            I will nudge you at each time — open the app and your summary is right here.
            Change or stop it any time, right here or in Routines.
          </p>
          <div className="mt-2.5 flex flex-wrap gap-2">
            {options.filter((o) => o.timesPerDay !== chosen.timesPerDay).map((o) => (
              <button key={o.timesPerDay} type="button" disabled={busy > 0} onClick={() => void choose(o)}
                className="rounded-md border border-line px-3 py-1.5 text-xs font-medium text-ink hover:bg-panel disabled:opacity-60">
                {busy === o.timesPerDay ? "Changing…" : `Switch to ${o.timesPerDay} times (${o.label})`}
              </button>
            ))}
            <button type="button" onClick={() => void turnOff()}
              className="rounded-md border border-line px-3 py-1.5 text-xs font-medium text-muted hover:bg-panel">
              Turn off
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="flex items-center gap-1.5 text-sm font-medium text-ink">
            <BellRing size={15} className="text-avatar-teal" /> {s.question}
          </p>
          <div className="mt-2.5 flex flex-wrap gap-2">
            {options.map((o) => (
              <button key={o.timesPerDay} type="button" disabled={busy > 0} onClick={() => void choose(o)}
                className="inline-flex items-center gap-1.5 rounded-md bg-white px-3.5 py-2 text-xs font-medium text-bg hover:opacity-90 disabled:opacity-60">
                {busy === o.timesPerDay && <LoaderCircle size={12} className="animate-spin" />}
                {o.timesPerDay} times a day · {o.label}
              </button>
            ))}
            <button type="button" disabled={busy > 0} onClick={() => { try { localStorage.setItem(dismissKey, "1"); } catch { /* ignore */ } setState("hidden"); }}
              className="rounded-md border border-line px-3 py-2 text-xs font-medium text-muted hover:bg-panel disabled:opacity-60">
              No thanks
            </button>
          </div>
          <p className="mt-2 text-[11px] leading-relaxed text-muted">{ROUTINE_TOKEN_NOTE}</p>
        </>
      )}
      {err && <p className="mt-1.5 text-[11px] text-red-400">{err}</p>}
    </div>
  );
}
