"use client";
// Venus Harness button + panel (Prince, 31 Dec). The local harness runs ONLY
// when this button is chosen in the chat box; otherwise the normal agent
// works exactly as before. It uses the chat's own model/provider and key.
import { memo, useCallback, useEffect, useRef, useState } from "react";
import {
  Check, ChevronRight, FolderGit2, FolderOpen, Hammer, Loader2, Play,
  RotateCcw, ShieldCheck, Square, X,
} from "lucide-react";
import { useKeys } from "@/lib/keys-context";
import type { ProviderId } from "@/lib/providers";
import { friendlyErrorText } from "@/lib/friendly-error";
import {
  harnessBridge, runVenusHarness,
  type HarnessApproval, type HarnessMode, type HarnessStep, type HarnessWorkspace,
} from "@/lib/venus-harness-client";

const MODES: Array<{ id: HarnessMode; label: string; hint: string }> = [
  { id: "manual", label: "Manual", hint: "Ask before edits and commands" },
  { id: "accept-edits", label: "Accept edits", hint: "Edits flow, commands ask" },
  { id: "plan", label: "Plan", hint: "Read-only plan first" },
  { id: "auto", label: "Auto", hint: "Safe work flows, risky work asks" },
];

function approvalText(a: HarnessApproval): string {
  if (a.tool === "run_command") return String(a.args.command ?? "");
  if (a.tool === "git_commit") return `Commit: ${String(a.args.message ?? "")}`;
  if (a.tool === "git_push") return `Push${a.args.branch ? ` branch ${String(a.args.branch)}` : ""} to origin`;
  if (a.tool === "git_worktree") return `Create isolated worktree “${String(a.args.name ?? "")}”`;
  if (a.tool === "edit_file") return `${String(a.args.path ?? "")}\n\n- ${String(a.args.oldText ?? "").slice(0, 700)}\n+ ${String(a.args.newText ?? "").slice(0, 700)}`;
  if (a.tool === "write_file") return `${String(a.args.path ?? "")}\n\n${String(a.args.content ?? "").slice(0, 1200)}`;
  if (a.tool === "apply_patch") return JSON.stringify(a.args.operations ?? [], null, 2).slice(0, 1800);
  return `${a.tool} ${JSON.stringify(a.args).slice(0, 1200)}`;
}

function VenusHarness({ agentName, chatId, getDraft, model, provider, onSummary }: {
  agentName: string;
  chatId: string;
  getDraft: () => string;
  model?: string;
  provider?: string;
  onSummary?: (text: string) => void;
}) {
  const { apiKeys, customProviders } = useKeys();
  const [open, setOpen] = useState(false);
  const [workspace, setWorkspace] = useState<HarnessWorkspace | null>(null);
  const [task, setTask] = useState("");
  const [mode, setMode] = useState<HarnessMode>("accept-edits");
  const [steps, setSteps] = useState<HarnessStep[]>([]);
  const [running, setRunning] = useState(false);
  const [note, setNote] = useState("");
  const [result, setResult] = useState("");
  const [changed, setChanged] = useState<string[]>([]);
  const [diff, setDiff] = useState("");
  const [approval, setApproval] = useState<HarnessApproval | null>(null);
  const approvalResolve = useRef<((ok: boolean) => void) | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const bridge = harnessBridge();
  const providerId = (provider || "") as ProviderId;
  const apiKey = providerId ? String(apiKeys[providerId] ?? "") : "";
  const custom = customProviders.find((c) => c.providerId === providerId);

  const refresh = useCallback(async () => {
    const b = harnessBridge();
    if (!b) return;
    try { setWorkspace(await b.harnessInfo(chatId)); } catch {}
  }, [chatId]);

  useEffect(() => { if (open) void refresh(); }, [open, refresh]);

  const openPanel = () => {
    setTask((prev) => prev || getDraft().trim());
    setNote(bridge ? "" : "Venus Harness works on a local folder, so it runs in the AgenticVenus PC app. Open this chat on your computer, choose Harness, and pick your project folder.");
    setOpen(true);
  };

  const chooseFolder = async () => {
    if (!bridge) return;
    setNote("");
    try {
      const info = await bridge.harnessChooseFolder(chatId);
      setWorkspace(info);
      if (info?.error) setNote(info.error);
    } catch (e) {
      setNote(friendlyErrorText(e, "The folder could not be opened."));
    }
  };

  const trustFolder = async () => {
    if (!bridge || !workspace?.root) return;
    try {
      const info = await bridge.harnessTrust(chatId, workspace.root);
      setWorkspace(info);
      setNote("Folder trusted. Venus Harness can now work inside this folder only.");
    } catch (e) {
      setNote(friendlyErrorText(e, "This folder could not be trusted."));
    }
  };

  const askApproval = useCallback((a: HarnessApproval) => new Promise<boolean>((resolve) => {
    approvalResolve.current = resolve;
    setApproval(a);
  }), []);
  const decideApproval = (ok: boolean) => {
    setApproval(null);
    approvalResolve.current?.(ok);
    approvalResolve.current = null;
  };

  const run = async () => {
    if (!bridge || !workspace?.trusted || !task.trim() || running) return;
    if (!model || !providerId) { setNote("Pick a model for this chat first. Venus Harness uses the chat model."); return; }
    if (!apiKey) { setNote("No API key is saved for this chat's model. Add your key in Settings, then run Venus Harness again."); return; }
    setRunning(true);
    setSteps([]);
    setResult("");
    setChanged([]);
    setDiff("");
    setNote("");
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const out = await runVenusHarness({
        chatId,
        task: task.trim(),
        provider: providerId,
        model,
        apiKey,
        custom: custom ? { name: custom.name, baseUrl: custom.baseUrl } : undefined,
        workspace,
        mode,
        signal: controller.signal,
        onStep: (step) => setSteps((prev) => {
          const i = prev.findIndex((s) => s.id === step.id);
          if (i < 0) return [...prev, step].slice(-80);
          const next = [...prev];
          next[i] = step;
          return next;
        }),
        askApproval,
      });
      setResult(out.text);
      setChanged(out.changed);
      onSummary?.(`Venus Harness finished in ${workspace.name ?? "the chosen folder"}${out.changed.length ? ` — changed ${out.changed.join(", ")}` : ""}. ${out.text}`);
      await refresh();
    } catch (e) {
      const msg = friendlyErrorText(e, "Venus Harness could not finish. Your folder was not changed by this failed step.");
      setNote(msg);
      onSummary?.(`Venus Harness stopped in ${workspace.name ?? "the chosen folder"}. ${msg}`);
    } finally {
      setRunning(false);
      abortRef.current = null;
      setApproval(null);
    }
  };

  const stop = async () => {
    abortRef.current?.abort();
    decideApproval(false);
    try { await bridge?.harnessStop(chatId); } catch {}
    setRunning(false);
  };

  const showDiff = async () => {
    if (!bridge) return;
    try {
      const r = await bridge.harnessTool(chatId, "git_diff", {}, { mode: "plan" });
      setDiff(String(r.diff || r.stat || "No Git diff yet.").slice(0, 30_000));
    } catch (e) {
      setNote(friendlyErrorText(e, "The diff could not be read."));
    }
  };

  const restore = async () => {
    if (!bridge || running) return;
    try {
      const r = await bridge.harnessTool(chatId, "checkpoint_restore", {}, { mode: "manual", approved: true });
      setNote(r.ok ? `Checkpoint restored: ${(r.restored ?? []).join(", ") || "nothing to restore"}.` : String(r.error ?? "No checkpoint yet."));
      await refresh();
    } catch (e) {
      setNote(friendlyErrorText(e, "The checkpoint could not be restored."));
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={openPanel}
        aria-label="Venus Harness — work in a local folder with this chat's model"
        title="Venus Harness — local folder coding with this chat's model"
        className="press flex h-11 shrink-0 items-center gap-1.5 rounded-full bg-panel2 px-3 text-muted transition-colors hover:text-ink sm:h-9"
      >
        <Hammer size={17} />
        <span className="hidden text-xs font-semibold lg:inline">Harness</span>
      </button>

      {open && (
        <div className="fixed inset-0 z-[70] flex items-end justify-center bg-black/60 p-0 sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label="Venus Harness">
          <div className="flex max-h-[94dvh] w-full max-w-[760px] flex-col overflow-hidden rounded-t-[28px] border border-line bg-panel shadow-2xl sm:rounded-[28px]">
            <div className="flex items-start gap-3 border-b border-line px-5 py-4">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-gold/15 text-gold"><Hammer size={20} /></span>
              <div className="min-w-0 flex-1">
                <h2 className="text-base font-semibold text-ink">Venus Harness</h2>
                <p className="mt-0.5 text-xs leading-relaxed text-muted">
                  {agentName} works in your local folder with this chat&apos;s model{model ? ` (${model})` : ""}. Normal chat stays normal until you choose Harness here.
                </p>
              </div>
              <button type="button" onClick={() => setOpen(false)} aria-label="Close Venus Harness" className="rounded-full p-2 text-muted hover:bg-panel2 hover:text-ink"><X size={18} /></button>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
              {!bridge ? (
                <div className="rounded-2xl border border-line bg-panel2/60 p-4 text-sm leading-relaxed text-muted">{note}</div>
              ) : (
                <>
                  <div className="rounded-2xl border border-line bg-panel2/50 p-4">
                    <div className="flex flex-wrap items-center gap-3">
                      <FolderGit2 size={20} className="text-gold" />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold text-ink">{workspace?.chosen ? workspace.name : "No folder chosen"}</p>
                        <p className="truncate text-xs text-muted">
                          {workspace?.chosen
                            ? `${workspace.root} · ${workspace.fileCount ?? 0} files${workspace.git?.repository ? ` · Git ${workspace.git.branch || "detached"}` : " · no Git"}`
                            : "Pick your project folder. Harness stays inside it."}
                        </p>
                      </div>
                      <button type="button" onClick={chooseFolder} disabled={running} className="press inline-flex items-center gap-2 rounded-full border border-line px-3.5 py-2 text-xs font-semibold text-ink hover:bg-panel2 disabled:opacity-50">
                        <FolderOpen size={15} /> Choose folder
                      </button>
                    </div>
                    {workspace?.chosen && !workspace.trusted && (
                      <div className="mt-3 rounded-xl border border-gold/40 bg-gold/10 p-3">
                        <p className="flex items-start gap-2 text-xs leading-relaxed text-ink">
                          <ShieldCheck size={16} className="mt-0.5 shrink-0 text-gold" />
                          Trust this folder? Venus Harness will read and edit files inside it, run approved commands, and use its AGENTS.md / CLAUDE.md, skills, memory and hooks. Secret files stay blocked.
                        </p>
                        <button type="button" onClick={trustFolder} className="press mt-3 inline-flex items-center gap-2 rounded-full bg-gold px-4 py-2 text-xs font-bold text-bg">
                          <Check size={15} /> Trust folder
                        </button>
                      </div>
                    )}
                    {workspace?.trusted && (
                      <p className="mt-3 flex items-center gap-1.5 text-xs font-medium text-avatar-teal">
                        <ShieldCheck size={14} /> Trusted folder
                        {workspace.skills?.length ? <span className="text-muted">· {workspace.skills.length} skills</span> : null}
                        {workspace.agents?.length ? <span className="text-muted">· {workspace.agents.length} agents</span> : null}
                        {workspace.rules?.["AGENTS.md"] || workspace.rules?.["CLAUDE.md"] ? <span className="text-muted">· project rules loaded</span> : null}
                      </p>
                    )}
                  </div>

                  <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4" role="radiogroup" aria-label="Harness mode">
                    {MODES.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        role="radio"
                        aria-checked={mode === m.id}
                        disabled={running}
                        onClick={() => setMode(m.id)}
                        className={`press rounded-2xl border px-3 py-2.5 text-left disabled:opacity-50 ${mode === m.id ? "border-gold/60 bg-gold/10" : "border-line bg-panel2/40"}`}
                      >
                        <span className="block text-xs font-bold text-ink">{m.label}</span>
                        <span className="mt-0.5 block text-[11px] leading-snug text-muted">{m.hint}</span>
                      </button>
                    ))}
                  </div>

                  <label className="mt-4 block text-xs font-semibold text-ink" htmlFor="venus-harness-task">Task</label>
                  <textarea
                    id="venus-harness-task"
                    value={task}
                    onChange={(e) => setTask(e.target.value)}
                    disabled={running}
                    rows={4}
                    placeholder="Fix the login bug, run tests, and show me the diff…"
                    className="mt-1.5 w-full resize-y rounded-2xl border border-line bg-bg/60 px-4 py-3 text-sm leading-relaxed text-ink placeholder:text-faint focus:border-gold/50 focus:outline-none disabled:opacity-60"
                  />

                  {approval && (
                    <div className="mt-4 rounded-2xl border border-gold/50 bg-gold/10 p-4" role="alertdialog" aria-label="Needs your OK">
                      <p className="text-sm font-bold text-ink">Needs your OK</p>
                      {approval.reason && <p className="mt-1 text-xs text-muted">{approval.reason}</p>}
                      <pre className="mt-3 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-xl bg-bg/70 p-3 text-xs leading-relaxed text-ink">{approvalText(approval)}</pre>
                      <div className="mt-3 flex gap-2">
                        <button type="button" onClick={() => decideApproval(true)} className="press inline-flex items-center gap-2 rounded-full bg-gold px-4 py-2 text-xs font-bold text-bg"><Check size={15} /> Run it</button>
                        <button type="button" onClick={() => decideApproval(false)} className="press rounded-full border border-line px-4 py-2 text-xs font-semibold text-ink">Review first</button>
                      </div>
                    </div>
                  )}

                  {steps.length > 0 && (
                    <ol className="mt-4 space-y-1.5" aria-live="polite">
                      {steps.map((s) => (
                        <li key={s.id} className="flex items-start gap-2.5 rounded-xl bg-panel2/45 px-3 py-2 text-xs">
                          {s.status === "working" ? <Loader2 size={15} className="mt-0.5 shrink-0 animate-spin text-gold" />
                            : s.status === "done" ? <Check size={15} className="mt-0.5 shrink-0 text-avatar-teal" />
                            : s.status === "waiting" ? <ChevronRight size={15} className="mt-0.5 shrink-0 text-gold" />
                            : <X size={15} className="mt-0.5 shrink-0 text-red-300" />}
                          <span className="min-w-0">
                            <span className="block font-medium text-ink">{s.label}</span>
                            {s.detail && <span className="block truncate text-muted">{s.detail}</span>}
                          </span>
                        </li>
                      ))}
                    </ol>
                  )}

                  {result && (
                    <div className="mt-4 rounded-2xl border border-line bg-panel2/50 p-4">
                      <p className="text-xs font-bold uppercase tracking-wide text-muted">Result</p>
                      <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-ink">{result}</p>
                      {changed.length > 0 && <p className="mt-3 text-xs text-muted">Changed: {changed.join(", ")}</p>}
                    </div>
                  )}
                  {diff && <pre className="mt-4 max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-2xl border border-line bg-bg/70 p-4 text-xs leading-relaxed text-ink">{diff}</pre>}
                  {note && <p className="mt-4 rounded-xl bg-panel2/60 px-3.5 py-2.5 text-xs leading-relaxed text-muted">{note}</p>}
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 border-t border-line px-5 py-3.5">
              {running ? (
                <button type="button" onClick={stop} className="press inline-flex items-center gap-2 rounded-full bg-[#2f6bff] px-4 py-2.5 text-sm font-bold text-white">
                  <Square size={15} /> Stop
                </button>
              ) : (
                <button
                  type="button"
                  onClick={run}
                  disabled={!bridge || !workspace?.trusted || !task.trim()}
                  className="press inline-flex items-center gap-2 rounded-full bg-gold px-4 py-2.5 text-sm font-bold text-bg disabled:opacity-45"
                >
                  <Play size={16} /> Run Harness
                </button>
              )}
              <button type="button" onClick={showDiff} disabled={!workspace?.trusted || running} className="press rounded-full border border-line px-3.5 py-2.5 text-xs font-semibold text-ink disabled:opacity-45">Show diff</button>
              <button type="button" onClick={restore} disabled={!workspace?.trusted || running} className="press inline-flex items-center gap-1.5 rounded-full border border-line px-3.5 py-2.5 text-xs font-semibold text-ink disabled:opacity-45">
                <RotateCcw size={14} /> Restore checkpoint
              </button>
              <span className="ml-auto hidden text-[11px] text-faint sm:block">Commit/push only with your OK</span>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

export default memo(VenusHarness);
