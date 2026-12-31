"use client";
// Venus Harness in chat (Prince, 31 Dec): tap Harness in the chat box and
// the chat itself becomes the harness — type normally, send normally. When
// a task arrives the agent asks in English, in the chat, whether to work
// in a local folder or across the whole PC (dashed option buttons, the
// style Prince picked). Folder pick, trust, steps, approvals, diff and
// result all live in the chat; there is no panel and no separate task box.
// State lives in a per-chat store, so the hero composer -> thread composer
// remount on the first message never loses a pending question or a run.
// Harness off = normal agent, exactly as before.
import { memo, useEffect, useSyncExternalStore } from "react";
import {
  Check, ChevronRight, FolderGit2, Hammer, Loader2, MonitorSmartphone,
  RotateCcw, ShieldCheck, Square, X,
} from "lucide-react";
import { useKeys } from "@/lib/keys-context";
import type { ProviderId } from "@/lib/providers";
import { friendlyErrorText } from "@/lib/friendly-error";
import SuggestionOptions from "@/components/dashboard/SuggestionOptions";
import {
  harnessBridge, runVenusHarness,
  type HarnessApproval, type HarnessMode, type HarnessStep, type HarnessWorkspace,
} from "@/lib/venus-harness-client";

const MODES: Array<{ id: HarnessMode; label: string }> = [
  { id: "manual", label: "Manual" },
  { id: "accept-edits", label: "Accept edits" },
  { id: "plan", label: "Plan" },
  { id: "auto", label: "Auto" },
];

export const HARNESS_SCOPE_QUESTION =
  "Should I work in a local folder you choose, or across your whole PC?";

type Stage = "idle" | "asking" | "trust" | "running" | "done";
type HarnessState = {
  active: boolean;
  stage: Stage;
  workspace: HarnessWorkspace | null;
  scopeChosen: boolean;
  pendingTask: string | null;
  queue: string[];
  mode: HarnessMode;
  steps: HarnessStep[];
  approval: HarnessApproval | null;
  result: string;
  changed: string[];
  diff: string;
  note: string;
};
type HarnessConfig = {
  agentName: string;
  model?: string;
  provider?: string;
  apiKey: string;
  custom?: { name: string; baseUrl: string };
  history?: string;
  onMessage?: (chatId: string, role: "user" | "assistant", text: string) => void;
};

const freshState = (): HarnessState => ({
  active: false, stage: "idle", workspace: null, scopeChosen: false,
  pendingTask: null, queue: [], mode: "accept-edits", steps: [],
  approval: null, result: "", changed: [], diff: "", note: "",
});

const states = new Map<string, HarnessState>();
const configs = new Map<string, HarnessConfig>();
const listeners = new Map<string, Set<() => void>>();
const runtimes = new Map<string, {
  abort: AbortController | null;
  approvalResolve: ((ok: boolean) => void) | null;
  pendingHistory: string;
}>();

function stateOf(chatId: string): HarnessState {
  let s = states.get(chatId);
  if (!s) { s = freshState(); states.set(chatId, s); }
  return s;
}
function runtimeOf(chatId: string) {
  let r = runtimes.get(chatId);
  if (!r) { r = { abort: null, approvalResolve: null, pendingHistory: "" }; runtimes.set(chatId, r); }
  return r;
}
function patch(chatId: string, p: Partial<HarnessState>) {
  states.set(chatId, { ...stateOf(chatId), ...p });
  listeners.get(chatId)?.forEach((fn) => fn());
}
function subscribe(chatId: string, fn: () => void) {
  let set = listeners.get(chatId);
  if (!set) { set = new Set(); listeners.set(chatId, set); }
  set.add(fn);
  return () => { set.delete(fn); };
}
function say(chatId: string, role: "user" | "assistant", text: string) {
  configs.get(chatId)?.onMessage?.(chatId, role, text);
}

export function configureHarness(chatId: string, config: HarnessConfig) {
  configs.set(chatId, config);
}
export function useHarnessActive(chatId?: string): boolean {
  return useSyncExternalStore(
    (fn) => (chatId ? subscribe(chatId, fn) : () => {}),
    () => (chatId ? stateOf(chatId).active : false),
    () => false,
  );
}
function useHarnessState(chatId: string): HarnessState {
  return useSyncExternalStore(
    (fn) => subscribe(chatId, fn),
    () => stateOf(chatId),
    () => stateOf(chatId),
  );
}

async function refreshWorkspace(chatId: string) {
  const bridge = harnessBridge();
  if (!bridge) return;
  try {
    const info = await bridge.harnessInfo(chatId);
    if (info?.chosen) patch(chatId, { workspace: info });
  } catch { /* keep what we have */ }
}

export function toggleHarness(chatId: string) {
  const s = stateOf(chatId);
  if (s.active) {
    if (s.stage === "running") {
      patch(chatId, { note: "Harness is working — tap Stop first, then turn it off." });
      return;
    }
    patch(chatId, {
      active: false, stage: "idle", pendingTask: null, queue: [],
      scopeChosen: false, approval: null, note: "",
    });
    return;
  }
  // Every switch-on asks the scope question again on the first task, with
  // the last folder offered as a one-tap option (Prince, 31 Dec).
  patch(chatId, { active: true, stage: "idle", scopeChosen: false, note: "", result: "", diff: "" });
  void refreshWorkspace(chatId);
}

/** Normal chat send while Harness is on. Returns false when Harness is off. */
export function submitHarnessTask(chatId: string, rawTask: string): boolean {
  const s = stateOf(chatId);
  if (!s.active) return false;
  const task = rawTask.trim();
  if (!task) return true;
  say(chatId, "user", task);

  if (s.stage === "running" && /^(stop|ruko|ruk jao|band karo|bas karo)[.!]?$/i.test(task)) {
    void stopHarness(chatId);
    return true;
  }
  if (s.stage === "running" || s.stage === "asking" || s.stage === "trust") {
    patch(chatId, {
      queue: [...s.queue, task],
      note: s.stage === "running"
        ? "Queued — I'll do that next, right after this task."
        : "Queued — I'll do that after this one.",
    });
    return true;
  }
  runtimeOf(chatId).pendingHistory = configs.get(chatId)?.history ?? "";
  if (s.scopeChosen && s.workspace?.trusted) {
    void runTask(chatId, task);
  } else {
    patch(chatId, { pendingTask: task, stage: "asking", note: "", result: "", diff: "" });
    void refreshWorkspace(chatId).then(() => {
      if (stateOf(chatId).stage === "asking") say(chatId, "assistant", HARNESS_SCOPE_QUESTION);
    });
  }
  return true;
}

async function startPending(chatId: string) {
  const s = stateOf(chatId);
  const task = s.pendingTask;
  patch(chatId, { pendingTask: null, note: "" });
  if (task) { void runTask(chatId, task); return; }
  patch(chatId, { stage: "idle", note: "Ready — tell me the task in chat." });
  const next = stateOf(chatId).queue[0];
  if (next) {
    patch(chatId, { queue: stateOf(chatId).queue.slice(1) });
    void runTask(chatId, next);
  }
}

export async function chooseHarnessFolder(chatId: string) {
  const bridge = harnessBridge();
  if (!bridge) return;
  try {
    const info = await bridge.harnessChooseFolder(chatId);
    if (!info?.chosen) {
      patch(chatId, { note: "No folder chosen — pick one, or choose whole-PC work." });
      return;
    }
    if (info.trusted) {
      patch(chatId, { workspace: info, scopeChosen: true });
      say(chatId, "assistant", `Working in **${info.name ?? "your folder"}**. On it.`);
      await startPending(chatId);
    } else {
      patch(chatId, { workspace: info, stage: "trust", note: "" });
    }
  } catch (e) {
    patch(chatId, { note: friendlyErrorText(e, "The folder could not be opened.") });
  }
}

export async function choosePreviousHarnessFolder(chatId: string) {
  const s = stateOf(chatId);
  if (!s.workspace?.trusted) return;
  patch(chatId, { scopeChosen: true });
  say(chatId, "assistant", `Working in **${s.workspace.name ?? "your folder"}**. On it.`);
  await startPending(chatId);
}

export async function trustHarnessFolder(chatId: string) {
  const bridge = harnessBridge();
  const s = stateOf(chatId);
  if (!bridge || !s.workspace?.root) return;
  try {
    const info = await bridge.harnessTrust(chatId, s.workspace.root);
    patch(chatId, { workspace: info, scopeChosen: true });
    say(chatId, "assistant", `Trusted. Working in **${info.name ?? "your folder"}** — I stay inside it, secret files stay blocked, and risky steps ask first. On it.`);
    await startPending(chatId);
  } catch (e) {
    patch(chatId, { note: friendlyErrorText(e, "This folder could not be trusted.") });
  }
}

export async function chooseWholePc(chatId: string) {
  const bridge = harnessBridge();
  if (!bridge?.harnessUseWholePc) {
    patch(chatId, { note: "Whole-PC work needs the latest AgenticVenus PC app. Update the app, then choose it again." });
    return;
  }
  try {
    const info = await bridge.harnessUseWholePc(chatId);
    if (!info?.trusted) {
      patch(chatId, { note: info?.error || "Whole-PC work could not start." });
      return;
    }
    patch(chatId, { workspace: info, scopeChosen: true });
    say(chatId, "assistant", "Working across your **whole PC**, starting from your home folder. Secret files stay blocked, and risky steps still ask first. On it.");
    await startPending(chatId);
  } catch (e) {
    patch(chatId, { note: friendlyErrorText(e, "Whole-PC work could not start.") });
  }
}

export function cancelHarnessTask(chatId: string) {
  patch(chatId, { pendingTask: null, stage: "idle", note: "" });
  say(chatId, "assistant", "Okay — I won't start that task. Harness is still on; tell me what to do, or tap Harness to turn it off.");
  const next = stateOf(chatId).queue[0];
  if (next) {
    patch(chatId, { queue: stateOf(chatId).queue.slice(1), pendingTask: next, stage: "asking" });
    say(chatId, "assistant", HARNESS_SCOPE_QUESTION);
  }
}

export function changeHarnessScope(chatId: string) {
  const s = stateOf(chatId);
  if (s.stage === "running") return;
  patch(chatId, { scopeChosen: false, stage: "asking", pendingTask: null, note: "" });
  say(chatId, "assistant", HARNESS_SCOPE_QUESTION);
  void refreshWorkspace(chatId);
}

function askApproval(chatId: string, approval: HarnessApproval): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    runtimeOf(chatId).approvalResolve = resolve;
    patch(chatId, { approval });
  });
}
export function decideHarnessApproval(chatId: string, ok: boolean) {
  const r = runtimeOf(chatId);
  patch(chatId, { approval: null });
  r.approvalResolve?.(ok);
  r.approvalResolve = null;
}

async function runTask(chatId: string, task: string) {
  const config = configs.get(chatId);
  const s = stateOf(chatId);
  const bridge = harnessBridge();
  if (!bridge) {
    patch(chatId, { stage: "idle" });
    say(chatId, "assistant", "Venus Harness works on your own computer, so it runs in the AgenticVenus PC app. Open this chat there, tap Harness, and give me the task again.");
    return;
  }
  if (!config?.model || !config.provider) {
    patch(chatId, { stage: "idle" });
    say(chatId, "assistant", "Pick a model for this chat first — Venus Harness uses the chat's own model.");
    return;
  }
  if (!config.apiKey) {
    patch(chatId, { stage: "idle" });
    say(chatId, "assistant", "No API key is saved for this chat's model. Add your key in Settings, then tell me the task again.");
    return;
  }
  if (!s.workspace?.trusted) {
    patch(chatId, { pendingTask: task, stage: "asking", scopeChosen: false });
    say(chatId, "assistant", HARNESS_SCOPE_QUESTION);
    return;
  }
  const workspace = s.workspace;
  const controller = new AbortController();
  runtimeOf(chatId).abort = controller;
  patch(chatId, { stage: "running", steps: [], result: "", changed: [], diff: "", note: "", approval: null });
  try {
    const out = await runVenusHarness({
      chatId,
      task,
      history: runtimeOf(chatId).pendingHistory,
      provider: config.provider as ProviderId,
      model: config.model,
      apiKey: config.apiKey,
      custom: config.custom,
      workspace,
      mode: stateOf(chatId).mode,
      signal: controller.signal,
      onStep: (step) => {
        const cur = stateOf(chatId).steps;
        const i = cur.findIndex((x) => x.id === step.id);
        patch(chatId, {
          steps: i < 0 ? [...cur, step].slice(-80) : cur.map((x, j) => (j === i ? step : x)),
        });
      },
      askApproval: (a) => askApproval(chatId, a),
    });
    patch(chatId, { stage: "done", result: out.text, changed: out.changed, approval: null });
    say(chatId, "assistant",
      `${out.text}${out.changed.length ? `\n\nChanged: ${out.changed.join(", ")}` : ""}`);
    void refreshWorkspace(chatId);
  } catch (e) {
    const msg = friendlyErrorText(e, "Venus Harness could not finish. Your files were not changed by this failed step.");
    patch(chatId, { stage: "done", result: "", approval: null, note: msg });
    say(chatId, "assistant", msg);
  } finally {
    runtimeOf(chatId).abort = null;
    const next = stateOf(chatId).queue[0];
    if (next && stateOf(chatId).active) {
      patch(chatId, { queue: stateOf(chatId).queue.slice(1) });
      runtimeOf(chatId).pendingHistory = configs.get(chatId)?.history ?? "";
      void runTask(chatId, next);
    }
  }
}

export async function stopHarness(chatId: string) {
  runtimeOf(chatId).abort?.abort();
  decideHarnessApproval(chatId, false);
  try { await harnessBridge()?.harnessStop(chatId); } catch { /* already stopped */ }
  patch(chatId, { note: "Stopping…" });
}

async function showHarnessDiff(chatId: string) {
  const bridge = harnessBridge();
  if (!bridge) return;
  try {
    const r = await bridge.harnessTool(chatId, "git_diff", {}, { mode: "plan" });
    patch(chatId, { diff: String(r.diff || r.stat || "No Git diff yet.").slice(0, 30_000) });
  } catch (e) {
    patch(chatId, { note: friendlyErrorText(e, "The diff could not be read.") });
  }
}
async function restoreHarnessCheckpoint(chatId: string) {
  const bridge = harnessBridge();
  if (!bridge || stateOf(chatId).stage === "running") return;
  try {
    const r = await bridge.harnessTool(chatId, "checkpoint_restore", {}, { mode: "manual", approved: true });
    patch(chatId, {
      note: r.ok ? `Checkpoint restored: ${(r.restored ?? []).join(", ") || "nothing to restore"}.`
        : String(r.error ?? "No checkpoint yet."),
    });
    void refreshWorkspace(chatId);
  } catch (e) {
    patch(chatId, { note: friendlyErrorText(e, "The checkpoint could not be restored.") });
  }
}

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

type HarnessProps = {
  agentName: string;
  chatId: string;
  model?: string;
  provider?: string;
  history?: string;
  onMessage?: (chatId: string, role: "user" | "assistant", text: string) => void;
};

function useHarnessConfig(props: HarnessProps) {
  const { apiKeys, customProviders } = useKeys();
  const providerId = (props.provider || "") as ProviderId;
  const custom = customProviders.find((c) => c.providerId === providerId);
  useEffect(() => {
    configureHarness(props.chatId, {
      agentName: props.agentName,
      model: props.model,
      provider: props.provider,
      apiKey: providerId ? String(apiKeys[providerId] ?? "") : "",
      custom: custom ? { name: custom.name, baseUrl: custom.baseUrl } : undefined,
      history: props.history,
      onMessage: props.onMessage,
    });
  });
}

/** The chat-box button: tap to turn Harness on/off for this chat. */
export const VenusHarnessButton = memo(function VenusHarnessButton(props: HarnessProps) {
  useHarnessConfig(props);
  const active = useHarnessActive(props.chatId);
  return (
    <button
      type="button"
      onClick={() => toggleHarness(props.chatId)}
      aria-pressed={active}
      aria-label={active ? "Venus Harness is on — tap to turn it off" : "Venus Harness — work in a local folder or across your PC, from this chat"}
      title={active ? "Venus Harness on — chat normally, tap to turn off" : "Venus Harness — local folder / whole-PC work from this chat"}
      className={`press flex h-11 shrink-0 items-center gap-1.5 rounded-full px-3 transition-colors sm:h-9 ${
        active ? "bg-gold/15 text-gold" : "bg-panel2 text-muted hover:text-ink"
      }`}
    >
      <Hammer size={17} />
      <span className="hidden text-xs font-semibold lg:inline">Harness{active ? " on" : ""}</span>
    </button>
  );
});

/** The in-chat card: scope question, trust, steps, approval, result. */
export const VenusHarnessCard = memo(function VenusHarnessCard(props: HarnessProps) {
  useHarnessConfig(props);
  const s = useHarnessState(props.chatId);
  const chatId = props.chatId;
  if (!s.active) return null;
  const bridge = harnessBridge();
  const ws = s.workspace;
  const scopeLabel = !s.scopeChosen
    ? "scope not chosen yet"
    : ws?.scope === "pc" ? "whole PC" : ws?.name ?? "local folder";
  const prevFolder = ws?.chosen && ws.trusted && ws.scope !== "pc" ? ws : null;

  return (
    <div className="mb-2 overflow-hidden rounded-[22px] border border-line bg-panel shadow-[0_10px_40px_rgba(0,0,0,0.18)]" aria-label="Venus Harness">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 border-b border-line px-4 py-2.5">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-gold/15 text-gold"><Hammer size={15} /></span>
        <span className="text-[13px] font-bold text-ink">Venus Harness</span>
        <span className="min-w-0 truncate text-xs text-muted">
          {scopeLabel}{props.model ? ` · ${props.model}` : ""} · chat normally
        </span>
        <span className="min-w-2 flex-1" />
        <label className="sr-only" htmlFor={`harness-mode-${chatId}`}>Harness mode</label>
        <select
          id={`harness-mode-${chatId}`}
          value={s.mode}
          disabled={s.stage === "running"}
          onChange={(e) => patch(chatId, { mode: e.target.value as HarnessMode })}
          className="rounded-full border border-line bg-panel2 px-2.5 py-1.5 text-xs font-semibold text-ink focus:outline-none disabled:opacity-50"
        >
          {MODES.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
        </select>
        {s.scopeChosen && s.stage !== "running" && (
          <button type="button" onClick={() => changeHarnessScope(chatId)}
            className="press rounded-full border border-line px-2.5 py-1.5 text-xs font-semibold text-muted hover:text-ink">
            Change scope
          </button>
        )}
        {s.stage === "running" ? (
          <button type="button" onClick={() => void stopHarness(chatId)}
            className="press inline-flex items-center gap-1.5 rounded-full bg-[#2f6bff] px-3 py-1.5 text-xs font-bold text-white">
            <Square size={12} /> Stop
          </button>
        ) : (
          <button type="button" onClick={() => toggleHarness(chatId)} aria-label="Turn Venus Harness off"
            className="press rounded-full p-1.5 text-muted hover:bg-panel2 hover:text-ink">
            <X size={15} />
          </button>
        )}
      </div>

      <div className="max-h-[46dvh] overflow-y-auto px-4 py-3">
        {!bridge ? (
          <p className="flex items-start gap-2 text-sm leading-relaxed text-muted">
            <MonitorSmartphone size={17} className="mt-0.5 shrink-0 text-gold" />
            Venus Harness works on your own computer, so it runs in the AgenticVenus PC app.
            Open this chat there, tap Harness, and give me the task in chat.
          </p>
        ) : s.stage === "asking" ? (
          <>
            <p className="text-[15px] font-medium leading-relaxed text-ink">{HARNESS_SCOPE_QUESTION}</p>
            <SuggestionOptions options={[
              ...(prevFolder ? [{
                key: "prev",
                label: <>Use <span className="text-gold">{prevFolder.name}</span> again</>,
                onClick: () => void choosePreviousHarnessFolder(chatId),
              }] : []),
              {
                key: "folder",
                label: prevFolder ? "Choose a different local folder" : "Use a local folder",
                onClick: () => void chooseHarnessFolder(chatId),
              },
              {
                key: "pc",
                label: "Work across my whole PC",
                onClick: () => void chooseWholePc(chatId),
              },
              ...(s.pendingTask ? [{
                key: "cancel", label: "Cancel this task", quiet: true,
                onClick: () => cancelHarnessTask(chatId),
              }] : []),
            ]} />
            <p className="mt-2.5 text-xs leading-relaxed text-faint">
              A local folder keeps me inside it. Whole-PC work starts in your home folder.
              Either way, secret files stay blocked and risky steps ask first.
            </p>
          </>
        ) : s.stage === "trust" && ws ? (
          <>
            <p className="flex items-start gap-2 text-[15px] font-medium leading-relaxed text-ink">
              <FolderGit2 size={18} className="mt-0.5 shrink-0 text-gold" />
              Trust <span className="min-w-0 break-all">{ws.root}</span>?
            </p>
            <p className="mt-1.5 text-sm leading-relaxed text-muted">
              I&apos;ll read and edit files inside this folder, run approved commands, and use its
              AGENTS.md / CLAUDE.md, skills, memory and hooks. I stay inside it, and secret files stay blocked.
            </p>
            <SuggestionOptions options={[
              { key: "trust", label: "Trust this folder", onClick: () => void trustHarnessFolder(chatId) },
              { key: "other", label: "Choose a different folder", onClick: () => void chooseHarnessFolder(chatId) },
              { key: "pc", label: "Work across my whole PC instead", onClick: () => void chooseWholePc(chatId) },
              { key: "cancel", label: "Cancel this task", quiet: true, onClick: () => cancelHarnessTask(chatId) },
            ]} />
          </>
        ) : (
          <>
            {s.stage === "idle" && (
              <p className="flex items-start gap-2 text-sm leading-relaxed text-muted">
                <ShieldCheck size={16} className="mt-0.5 shrink-0 text-avatar-teal" />
                {s.scopeChosen
                  ? <>Ready in <b className="text-ink">{scopeLabel}</b>. Tell me the task in chat — fix, build, test, explain.</>
                  : "Tell me the task in chat. I'll ask whether to use a local folder or your whole PC."}
              </p>
            )}
            {s.steps.length > 0 && (
              <ol className="space-y-1.5" aria-live="polite">
                {s.steps.map((step) => (
                  <li key={step.id} className="flex items-start gap-2.5 rounded-xl bg-panel2/45 px-3 py-2 text-xs">
                    {step.status === "working" ? <Loader2 size={15} className="mt-0.5 shrink-0 animate-spin text-gold" />
                      : step.status === "done" ? <Check size={15} className="mt-0.5 shrink-0 text-avatar-teal" />
                      : step.status === "waiting" ? <ChevronRight size={15} className="mt-0.5 shrink-0 text-gold" />
                      : <X size={15} className="mt-0.5 shrink-0 text-red-300" />}
                    <span className="min-w-0">
                      <span className="block font-medium text-ink">{step.label}</span>
                      {step.detail && <span className="block truncate text-muted">{step.detail}</span>}
                    </span>
                  </li>
                ))}
              </ol>
            )}
            {s.approval && (
              <div className="mt-3 rounded-2xl border border-gold/50 bg-gold/10 p-4" role="alertdialog" aria-label="Needs your OK">
                <p className="text-sm font-bold text-ink">Needs your OK</p>
                {s.approval.reason && <p className="mt-1 text-xs text-muted">{s.approval.reason}</p>}
                <pre className="mt-3 max-h-52 overflow-auto whitespace-pre-wrap break-words rounded-xl bg-bg/70 p-3 text-xs leading-relaxed text-ink">{approvalText(s.approval)}</pre>
                <SuggestionOptions options={[
                  { key: "run", label: "Run it", onClick: () => decideHarnessApproval(chatId, true) },
                  { key: "review", label: "Review first", quiet: true, onClick: () => decideHarnessApproval(chatId, false) },
                ]} />
              </div>
            )}
            {s.stage === "done" && s.result && (
              <div className="mt-3">
                <p className="whitespace-pre-wrap text-sm leading-relaxed text-ink">{s.result}</p>
                {s.changed.length > 0 && <p className="mt-2 text-xs text-muted">Changed: {s.changed.join(", ")}</p>}
                <div className="mt-3 flex flex-wrap gap-2">
                  <button type="button" onClick={() => void showHarnessDiff(chatId)}
                    className="press rounded-full border border-line px-3.5 py-2 text-xs font-semibold text-ink">Show diff</button>
                  <button type="button" onClick={() => void restoreHarnessCheckpoint(chatId)}
                    className="press inline-flex items-center gap-1.5 rounded-full border border-line px-3.5 py-2 text-xs font-semibold text-ink">
                    <RotateCcw size={13} /> Restore checkpoint
                  </button>
                  <span className="self-center text-[11px] text-faint">Commit/push only with your OK</span>
                </div>
              </div>
            )}
            {s.diff && (
              <pre className="mt-3 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-2xl border border-line bg-bg/70 p-4 text-xs leading-relaxed text-ink">{s.diff}</pre>
            )}
          </>
        )}
        {s.queue.length > 0 && (
          <p className="mt-2.5 text-xs text-muted">{s.queue.length} task{s.queue.length > 1 ? "s" : ""} queued next.</p>
        )}
        {s.note && <p className="mt-2.5 rounded-xl bg-panel2/60 px-3.5 py-2.5 text-xs leading-relaxed text-muted">{s.note}</p>}
      </div>
    </div>
  );
});

export default memo(VenusHarnessButton);
