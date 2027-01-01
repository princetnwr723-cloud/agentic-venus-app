"use client";
// Workflow builder, AppuBot style (Prince 1 Jan photos): dotted canvas,
// "Choose a starting point" template cards with coloured step boxes joined
// by lines, Blank, Add step toolbar, zoom, Run workflow. A workflow is a
// list of steps; running/saving turns it into a real routine on the
// coworker (always-on server runs it), so it is not a picture.
import { memo, useEffect, useState } from "react";
import { LayoutGrid, Maximize2, Minus, Play, Plus, Trash2 } from "lucide-react";
import { createRoutine } from "@/lib/routines";
import { friendlyErrorText } from "@/lib/friendly-error";
import { toast } from "@/lib/toast";

export type WfStep = { id: string; title: string; detail: string; color: string };
export type WfTemplate = { id: string; name: string; sub: string; cron: string; steps: Array<[string, string]> };
export const WF_TEMPLATES: WfTemplate[] = [
  { id: "morning-news", name: "Morning news", sub: "Five lines of news on your topics, every morning at 8:00.", cron: "0 8 * * *",
    steps: [["Every morning 8:00", "Start at 8:00"], ["Find the news", "Search today's news on my topics"], ["Five lines", "Send me five short lines in chat"]] },
  { id: "week-review", name: "Week in review", sub: "Sums up your week on Fridays at 16:00. You approve it before it goes out.", cron: "0 16 * * 5",
    steps: [["Fridays 16:00", "Start Friday 16:00"], ["Gather my week", "Read my chats, mail and calendar"], ["Write the summary", "Draft the week in review"], ["My approval", "Ask me before sending anything"]] },
  { id: "price-drop", name: "Price drop alert", sub: "Checks a price every morning and tells you when it drops.", cron: "0 9 * * *",
    steps: [["Every morning", "Start at 9:00"], ["Check the price", "Open the product page and read the price"], ["Compare", "Compare with yesterday"], ["Tell me", "Message me only if it dropped"]] },
];
const COLORS = ["#e8c39a", "#a9dcc0", "#f2b8a0", "#a9c8ec", "#d3b8ec", "#f2e2a0"];
const STORE = "venus-workflows-v1";
type SavedWf = { id: string; name: string; steps: WfStep[]; cron: string };
const nid = () => Math.random().toString(36).slice(2, 9);
export const stepsOf = (t: WfTemplate): WfStep[] =>
  t.steps.map(([title, detail], i) => ({ id: nid(), title, detail, color: COLORS[i % COLORS.length] }));
export const workflowInstructions = (name: string, steps: WfStep[]) =>
  `Workflow: ${name}\nFollow these steps in order:\n${steps.map((s, i) => `${i + 1}. ${s.title} — ${s.detail}`).join("\n")}`;

function MiniFlow({ colors }: { colors: string[] }) {
  return (
    <svg viewBox="0 0 220 64" className="h-16 w-full" aria-hidden="true">
      {colors.map((c, i) => {
        const x = 8 + i * (204 / colors.length);
        const w = 204 / colors.length - 14;
        return (
          <g key={i}>
            {i > 0 && <path d={`M ${x - 14} 32 q 7 ${i % 2 ? -10 : 10} 14 0`} fill="none" stroke="#b9c0cc" strokeWidth="1.6" />}
            <rect x={x} y={i % 2 ? 14 : 20} width={w} height="30" rx="5" fill={c} />
          </g>
        );
      })}
    </svg>
  );
}
const dots = {
  backgroundImage: "radial-gradient(circle, rgba(150,160,175,.35) 1px, transparent 1px)",
  backgroundSize: "16px 16px",
} as const;

export default memo(function WorkflowBuilder({ uid, chatId, chatName, onSaved }: {
  uid?: string; chatId?: string; chatName?: string; onSaved?: () => void;
}) {
  const [saved, setSaved] = useState<SavedWf[]>([]);
  const [current, setCurrent] = useState<SavedWf | null>(null);
  const [zoom, setZoom] = useState(100);
  const [busy, setBusy] = useState(false);
  useEffect(() => { try { setSaved(JSON.parse(localStorage.getItem(STORE) || "[]")); } catch { /* fresh */ } }, []);
  const persist = (list: SavedWf[]) => { setSaved(list); try { localStorage.setItem(STORE, JSON.stringify(list)); } catch { /* full */ } };
  const open = (wf: SavedWf) => setCurrent(wf);
  const fromTemplate = (t: WfTemplate) => open({ id: nid(), name: t.name, cron: t.cron, steps: stepsOf(t) });
  const blank = () => open({ id: nid(), name: "New workflow", cron: "0 9 * * *",
    steps: [{ id: nid(), title: "First step", detail: "What should happen first?", color: COLORS[0] }] });
  const patch = (p: Partial<SavedWf>) => setCurrent((c) => (c ? { ...c, ...p } : c));
  const patchStep = (id: string, p: Partial<WfStep>) =>
    setCurrent((c) => (c ? { ...c, steps: c.steps.map((s) => (s.id === id ? { ...s, ...p } : s)) } : c));
  const addStep = () => setCurrent((c) => (c ? { ...c, steps: [...c.steps,
    { id: nid(), title: `Step ${c.steps.length + 1}`, detail: "", color: COLORS[c.steps.length % COLORS.length] }] } : c));

  const run = async () => {
    if (!current) return;
    persist([current, ...saved.filter((w) => w.id !== current.id)]);
    if (!uid || !chatId) { toast("Saved. Create a coworker in chat first — a workflow runs inside one."); return; }
    setBusy(true);
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
      await createRoutine(uid, {
        chatId, name: current.name.slice(0, 60), instructions: workflowInstructions(current.name, current.steps),
        everyMinutes: 1440, startAt: Date.now(),
        schedule: { kind: "cron", expr: current.cron, tz },
        mode: "agent", allowWrites: false, notify: "smart", toChat: true, maxRunsPerDay: 3,
      });
      toast(`“${current.name}” is on. ${chatName || "Your coworker"} runs it on schedule, even with the app closed.`);
      onSaved?.();
    } catch (e) { toast(friendlyErrorText(e, "Could not start that workflow. Try again.")); }
    finally { setBusy(false); }
  };

  return (
    <section className="mb-8 overflow-hidden rounded-[28px] border border-line bg-panel" aria-label="Workflow builder">
      <div className="flex items-center gap-3 px-4 pt-3 sm:px-5">
        <span className="flex items-center gap-1.5 rounded-full bg-panel2 px-3 py-1.5 text-[13px] font-medium text-ink">
          <LayoutGrid size={14} /> All workflows {saved.length + (current ? 1 : 0)}
        </span>
        <span className="hidden truncate text-[13px] text-muted sm:block">{current ? current.name : "New workflow"}</span>
        <button type="button" onClick={run} disabled={!current || busy}
          className="press ml-auto flex items-center gap-1.5 rounded-full bg-ink px-4 py-2 text-[13.5px] font-semibold text-bg disabled:opacity-40">
          <Play size={14} /> {busy ? "Starting…" : "Run workflow"}
        </button>
      </div>

      {!current ? (
        <div className="px-4 pb-6 pt-8 sm:px-8" style={dots}>
          <h2 className="text-center text-[26px] font-semibold tracking-tight text-ink">Choose a starting point</h2>
          <div className="mx-auto mt-7 grid max-w-[880px] gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {WF_TEMPLATES.map((t) => (
              <button key={t.id} type="button" onClick={() => fromTemplate(t)}
                className="press overflow-hidden rounded-2xl border border-line bg-panel text-left shadow-sm hover:border-[#3fc9ae]/60">
                <span className="block px-3 pt-3" style={dots}><MiniFlow colors={t.steps.map((_, i) => COLORS[i % COLORS.length])} /></span>
                <span className="block px-4 pb-4 pt-2">
                  <span className="block text-[14.5px] font-semibold text-ink">{t.name}</span>
                  <span className="mt-1 block text-[13px] leading-snug text-muted">{t.sub}</span>
                </span>
              </button>
            ))}
            <button type="button" onClick={blank}
              className="press overflow-hidden rounded-2xl border border-line bg-panel text-left shadow-sm hover:border-[#3fc9ae]/60">
              <span className="flex h-[88px] items-center justify-center" style={dots}>
                <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-panel2 text-muted"><Plus size={16} /></span>
              </span>
              <span className="block px-4 pb-4 pt-2 text-[14.5px] font-semibold text-ink">Blank</span>
            </button>
          </div>
          {saved.length > 0 && (
            <div className="mx-auto mt-6 flex max-w-[880px] flex-wrap gap-2">
              {saved.map((w) => (
                <button key={w.id} type="button" onClick={() => open(w)}
                  className="press rounded-full bg-panel2 px-3.5 py-1.5 text-[13px] font-medium text-ink">{w.name} · {w.steps.length} steps</button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="px-4 pb-5 pt-6 sm:px-8" style={dots}>
          <input value={current.name} onChange={(e) => patch({ name: e.target.value })} aria-label="Workflow name"
            className="mx-auto block w-full max-w-[520px] bg-transparent text-center text-[24px] font-semibold tracking-tight text-ink outline-none" />
          <div className="mt-7 flex flex-wrap items-stretch justify-center gap-0" style={{ transform: `scale(${zoom / 100})`, transformOrigin: "top center" }}>
            {current.steps.map((s, i) => (
              <div key={s.id} className="flex items-center">
                {i > 0 && (
                  <svg width="34" height="24" viewBox="0 0 34 24" aria-hidden="true" className="shrink-0">
                    <path d={`M1 12 q 16 ${i % 2 ? -12 : 12} 32 0`} fill="none" stroke="#9aa6b5" strokeWidth="1.8" />
                  </svg>
                )}
                <div className="w-[190px] rounded-2xl border border-line bg-panel p-3 shadow-sm">
                  <div className="mb-2 h-2.5 rounded-full" style={{ background: s.color }} />
                  <input value={s.title} onChange={(e) => patchStep(s.id, { title: e.target.value })} aria-label={`Step ${i + 1} title`}
                    className="w-full bg-transparent text-[14px] font-semibold text-ink outline-none" />
                  <textarea value={s.detail} onChange={(e) => patchStep(s.id, { detail: e.target.value })} rows={2}
                    placeholder="What happens here?" aria-label={`Step ${i + 1} detail`}
                    className="mt-1 w-full resize-none bg-transparent text-[13px] leading-snug text-muted outline-none placeholder:text-faint" />
                  <button type="button" aria-label={`Remove step ${i + 1}`}
                    onClick={() => patch({ steps: current.steps.filter((x) => x.id !== s.id) })}
                    className="press mt-1 flex items-center gap-1 text-[12px] text-muted hover:text-ink"><Trash2 size={12} /> Remove</button>
                </div>
              </div>
            ))}
          </div>
          <p className="mt-6 text-center text-[13px] text-muted">
            Runs on schedule with the app closed. Anything it sends needs your OK first.
          </p>
        </div>
      )}

      <div className="flex items-center gap-3 px-4 pb-4 sm:px-5">
        <span className="flex items-center gap-1 rounded-full bg-panel2 px-2 py-1 text-[13px] text-muted">
          <button type="button" aria-label="Zoom out" onClick={() => setZoom((z) => Math.max(60, z - 10))} className="press p-1"><Minus size={14} /></button>
          <span className="min-w-[42px] text-center font-medium text-ink">{zoom}%</span>
          <button type="button" aria-label="Zoom in" onClick={() => setZoom((z) => Math.min(140, z + 10))} className="press p-1"><Plus size={14} /></button>
          <button type="button" aria-label="Reset zoom" onClick={() => setZoom(100)} className="press p-1"><Maximize2 size={13} /></button>
        </span>
        {current && (
          <button type="button" onClick={() => setCurrent(null)} className="press text-[13px] font-medium text-muted hover:text-ink">
            Back to starting points
          </button>
        )}
        <button type="button" onClick={current ? addStep : blank}
          className="press ml-auto flex items-center gap-1.5 rounded-full bg-ink px-4 py-2 text-[13.5px] font-semibold text-bg">
          <Plus size={15} /> Add step
        </button>
      </div>
    </section>
  );
});
