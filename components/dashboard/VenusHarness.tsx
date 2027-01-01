"use client";
// Venus Harness in chat (Prince, 31 Dec): tap Harness in the chat box and
// the chat itself becomes the harness — type normally, send normally. When
// a task arrives the agent asks in English, in the chat, whether to work
// in a local folder or across the whole PC (dashed option buttons, the
// style Prince picked). Folder pick, trust, steps, approvals, diff and
// result all live in the chat; there is no panel and no separate task box.
// Prince, 31 Dec evening: no Plan/Auto/Manual buttons and no box above the
// chat box either. The agent plans first, asks to approve the plan in the
// chat, then works — asking again on important steps — while the normal
// runbar (status line + ticks + Needs your OK) shows the work in the thread.
// State lives in a per-chat store, so the hero composer -> thread composer
// remount on the first message never loses a pending question or a run.
// Harness off = normal agent, exactly as before.
import { memo, useEffect, useSyncExternalStore } from "react";
import { FolderGit2, Hammer, MonitorSmartphone, RotateCcw } from "lucide-react";
import { NeedsOkCard, StatusLine, TickSteps } from "@/components/dashboard/RunBar";
import { useKeys } from "@/lib/keys-context";
import type { ProviderId } from "@/lib/providers";
import { friendlyErrorText } from "@/lib/friendly-error";
import SuggestionOptions from "@/components/dashboard/SuggestionOptions";
import {
  harnessBridge, runVenusHarness,
  type HarnessApproval, type HarnessStep, type HarnessWorkspace,
} from "@/lib/venus-harness-client";
import { isFullPcAccessEnabled } from "@/lib/beast-mode";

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
  pendingTask: null, queue: [], steps: [],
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
export function useHarnessRunning(chatId?: string): boolean {
  return useSyncExternalStore(
    (fn) => (chatId ? subscribe(chatId, fn) : () => {}),
    () => (chatId ? stateOf(chatId).stage === "running" : false),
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
    if (info?.chosen) {
      // Prince (31 Dec night): a folder/scope chosen once is remembered.
      // Switching Harness back on must not ask for the folder again.
      patch(chatId, {
        workspace: info,
        ...(info.trusted ? { scopeChosen: true } : {}),
      });
    }
  } catch { /* keep what we have */ }
}

export function toggleHarness(chatId: string) {
  const s = stateOf(chatId);
  if (s.active) {
    if (s.stage === "running") {
      patch(chatId, { note: "Harness is working — tap Stop first, then turn it off." });
      return;
    }
    // Turning off keeps the chosen folder/scope remembered for next time.
    patch(chatId, {
      active: false, stage: "idle", pendingTask: null, queue: [],
      approval: null, note: "",
    });
    return;
  }
  // Prince (31 Dec night): switching back on goes straight back to the
  // remembered folder (or whole PC) — no folder question again. The scope
  // question is only for a chat that never chose. Say "whole PC" or
  // "local folder" in chat any time to switch.
  patch(chatId, {
    active: true, stage: "idle", result: "", diff: "",
    note: isFullPcAccessEnabled()
      ? "Full PC Access ON — tasks run across your whole PC, no folder question. Audit + checkpoint on, Stop any time."
      : "",
    scopeChosen: Boolean(s.workspace?.trusted),
  });
  void refreshWorkspace(chatId);
}

/** Normal chat send while Harness is on. Returns false when Harness is off. */
export function submitHarnessTask(chatId: string, rawTask: string): boolean {
  const s = stateOf(chatId);
  if (!s.active) return false;
  const task = rawTask.trim();
  if (!task) return true;
  say(chatId, "user", task);
  // Prince (31 Dec night): folder -> whole PC (or back) just by saying it
  // in chat — "abb poore PC par kaam karo", "use my whole PC", "wapas
  // folder me kaam karo". No buttons, no question again.
  // Prince (1 Jan): "check my complete pc and give me report" scope
  // switch samajh liya gaya tha, asal task chala hi nahi. Scope badalna
  // sirf tab, jab message sirf scope ki baat ho — koi asal kaam na ho.
  const realTask = /\b(check|report|give|list|show|build|create|fix|make|find|search|delete|install|open|tell|batao|dekho|dikhao)\b/i.test(task);
  if (s.stage !== "running" && !realTask && /\b(whole|complete|full|entire|poore|pura|pure)\s*(pc|computer|laptop)\b/i.test(task)
      && /\b(work|use|switch|change|kaam|karo|karna|chalo|jao|par|pe|me|mein)\b/i.test(task)
      && task.length < 90) {
    void chooseWholePc(chatId);
    return true;
  }
  if (s.stage !== "running" && !realTask && /\b(local folder|my folder|mere folder|folder me|folder mein|folder par|back to (the )?folder|wapas folder)\b/i.test(task)
      && /\b(work|use|switch|change|kaam|karo|karna|chalo|jao|back|wapas)\b/i.test(task)
      && task.length < 90) {
    if (s.workspace?.trusted && s.workspace.scope !== "pc") void choosePreviousHarnessFolder(chatId);
    else void refreshWorkspace(chatId).then(() => {
      const w = stateOf(chatId).workspace;
      if (w?.trusted && w.scope !== "pc") void choosePreviousHarnessFolder(chatId);
      else void chooseHarnessFolder(chatId);
    });
    return true;
  }
  if (s.stage !== "running" && /^(change scope|change folder|use (a )?(different|another) folder)[.!]?$/i.test(task)) {
    changeHarnessScope(chatId);
    return true;
  }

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
  // Full PC Access ON (Settings, default OFF): no folder/scope question —
  // the whole PC is the workspace automatically (Prince, 1 Jan).
  if (isFullPcAccessEnabled() && !(s.workspace?.trusted && s.workspace.scope === "pc")) {
    patch(chatId, {
      pendingTask: task, result: "", diff: "",
      note: "Full PC Access ON — working across your whole PC. Audit + checkpoint on, Stop any time.",
    });
    void chooseWholePc(chatId);
    return true;
  }
  if (s.scopeChosen && s.workspace?.trusted) {
    void runTask(chatId, task);
  } else {
    // Remembered folder/scope (even from before an app restart) wins:
    // check first, ask only when this chat truly never chose.
    patch(chatId, { pendingTask: task, note: "", result: "", diff: "" });
    void refreshWorkspace(chatId).then(() => {
      const cur = stateOf(chatId);
      if (!cur.active || cur.pendingTask !== task) return;
      if (cur.workspace?.trusted) {
        patch(chatId, { scopeChosen: true, pendingTask: null });
        void runTask(chatId, task);
      } else {
        patch(chatId, { stage: "asking" });
        say(chatId, "assistant", HARNESS_SCOPE_QUESTION);
      }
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
    say(chatId, "assistant", isFullPcAccessEnabled()
      ? "**Full PC Access ON** — working across your whole PC, no folder question. Beast goal loop armed: parallel subagents, tool search, verification, audit log and checkpoint on. Secret files and catastrophic commands stay blocked, no step-by-step approval cards, and Stop works any time. On it."
      : "Working across your **whole PC**, starting from your home folder. Secret files stay blocked, and risky steps still ask first. On it.");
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
  if (approval.tool === "plan_approval") {
    // the plan itself is a normal agent message; the OK card follows it
    say(chatId, "assistant", `Here's my plan:\n\n${String(approval.args.plan ?? "")}`);
  }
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
  if (!config.apiKey && config.provider !== "opencodefree") {
    patch(chatId, { stage: "idle" });
    say(chatId, "assistant", "No API key is saved for this chat's model. Add your key in Settings, then tell me the task again.");
    return;
  }
  if (!s.workspace?.trusted) {
    if (isFullPcAccessEnabled()) {
      patch(chatId, { pendingTask: task, note: "Full PC Access ON — working across your whole PC." });
      void chooseWholePc(chatId);
      return;
    }
    patch(chatId, { pendingTask: task, stage: "asking", scopeChosen: false });
    say(chatId, "assistant", HARNESS_SCOPE_QUESTION);
    return;
  }
  const workspace = s.workspace;
  const controller = new AbortController();
  runtimeOf(chatId).abort = controller;
  // Runbar turant dikhe (Prince, 1 Jan): pehla step yahi se, taaki
  // model ke pehle jawab tak khaali Thinking atka na lage.
  patch(chatId, {
    stage: "running",
    steps: [{ id: "h-start", label: "Checking the work", status: "working", at: Date.now() }],
    result: "", changed: [], diff: "", approval: null,
    note: isFullPcAccessEnabled()
      ? "Full PC Access ON · Beast goal loop · audit + checkpoint on"
      : "",
  });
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
      signal: controller.signal,
      onStep: (step) => {
        const cur = stateOf(chatId).steps;
        const i = cur.findIndex((x) => x.id === step.id);
        patch(chatId, {
          steps: i < 0 ? [...cur, step].slice(-80) : cur.map((x, j) => (j === i ? step : x)),
        });
      },
      askApproval: (a) => askApproval(chatId, a),
      onPlan: (plan) => say(chatId, "assistant", `${plan}\n\nOn it — I'll only ask before important steps.`),
    });
    patch(chatId, { stage: "done", result: out.text, changed: out.changed, approval: null });
    say(chatId, "assistant",
      `${out.text}${out.changed.length ? `\n\nChanged: ${out.changed.join(", ")}` : ""}`);
    void refreshWorkspace(chatId);
  } catch (e) {
    const msg = friendlyErrorText(e, "Venus Harness could not finish. Your files were not changed by this failed step.");
    patch(chatId, { stage: "done", result: "", approval: null, note: "" }); // say() below is the one copy — note duplicated it (Prince photo, 31 Dec night)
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
    const r = await bridge.harnessTool(chatId, "checkpoint_restore", {}, { mode: "smart", approved: true });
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
  if (a.tool === "plan_approval") return String(a.args.plan ?? "");
  if (a.tool === "run_command") return String(a.args.command ?? "");
  if (a.tool === "git_commit") return `Commit: ${String(a.args.message ?? "")}`;
  if (a.tool === "git_push") return `Push${a.args.branch ? ` branch ${String(a.args.branch)}` : ""} to origin`;
  if (a.tool === "git_worktree") return `Create isolated worktree “${String(a.args.name ?? "")}”`;
  if (a.tool === "edit_file") return `${String(a.args.path ?? "")}\n\n- ${String(a.args.oldText ?? "").slice(0, 700)}\n+ ${String(a.args.newText ?? "").slice(0, 700)}`;
  if (a.tool === "write_file") return `${String(a.args.path ?? "")}\n\n${String(a.args.content ?? "").slice(0, 1200)}`;
  if (a.tool === "apply_patch") return JSON.stringify(a.args.operations ?? [], null, 2).slice(0, 1800);
  return `${a.tool} ${JSON.stringify(a.args).slice(0, 1200)}`;
}

function approvalTitle(a: HarnessApproval): string {
  if (a.tool === "plan_approval") return "Start with this plan?";
  if (a.tool === "run_command") return "Run this command?";
  if (a.tool === "git_commit") return "Commit these changes?";
  if (a.tool === "git_push") return "Push this branch?";
  if (a.tool === "git_worktree") return "Create an isolated worktree?";
  if (a.tool === "delete_file") return `Delete ${String(a.args.path ?? "this file")}?`;
  if (a.tool === "checkpoint_restore") return "Restore the checkpoint?";
  return "Do this step?";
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

/** In the chat thread, like the normal agent (Prince, 31 Dec): no box, no
 * mode buttons. Scope/trust are dashed options under the agent's question,
 * work shows on the normal runbar, approvals are the Needs your OK card. */
export const VenusHarnessCard = memo(function VenusHarnessCard(props: HarnessProps) {
  useHarnessConfig(props);
  const s = useHarnessState(props.chatId);
  const chatId = props.chatId;
  if (!s.active) return null;
  const bridge = harnessBridge();
  const ws = s.workspace;
  const prevFolder = ws?.chosen && ws.trusted && ws.scope !== "pc" ? ws : null;
  const doneSteps = s.steps.filter((x) => x.status === "done").map((x) => x.label);
  const currentStep = [...s.steps].reverse().find((x) => x.status === "working" || x.status === "waiting");

  if (!bridge) {
    return s.stage === "asking" || s.pendingTask ? (
      <p className="flex items-start gap-2 pt-3 text-sm leading-relaxed text-muted">
        <MonitorSmartphone size={17} className="mt-0.5 shrink-0 text-gold" />
        Venus Harness works on your own computer, so it runs in the AgenticVenus PC app.
        Open this chat there, tap Harness, and give me the task in chat.
      </p>
    ) : null;
  }

  return (
    <div aria-label="Venus Harness">
      {s.stage === "asking" && (
        <>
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
            Either way, secret files stay blocked. I work in a goal loop — parallel subagents, tool search, verification, audit log and checkpoint on — and only ask before very important steps like pushing or publishing. Turn Full PC Access ON in Settings → Computer use to skip this question.
          </p>
        </>
      )}

      {s.stage === "trust" && ws && (
        <>
          <p className="flex items-start gap-2 pt-3 text-[15px] font-medium leading-relaxed text-ink">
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
      )}

      {s.stage === "running" && (
        <div className="space-y-2.5 pt-4" aria-live="polite">
          {doneSteps.length > 0 && <TickSteps steps={doneSteps.slice(-4)} />}
          {!s.approval && <StatusLine label={currentStep?.label ?? "Goal loop working"} />}
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => void stopHarness(chatId)}
              className="press rounded-full border border-line px-3.5 py-2 text-xs font-semibold text-ink">
              Stop
            </button>
            <span className="text-[11px] text-faint">
              {isFullPcAccessEnabled() ? "Full PC Access ON · " : ""}Audit log + checkpoint on · {isFullPcAccessEnabled() ? "no step-by-step approval" : "approval only for very important steps"}
            </span>
          </div>
        </div>
      )}

      {s.approval && (
        <NeedsOkCard
          key={`${s.approval.tool}-${approvalText(s.approval).slice(0, 80)}`}
          title={approvalTitle(s.approval)}
          sub="Important step — nothing runs until you tap."
          detail={approvalText(s.approval)}
          onApprove={() => decideHarnessApproval(chatId, true)}
          onDecline={() => decideHarnessApproval(chatId, false)}
        />
      )}

      {s.stage === "done" && (
        <p className="mt-3 text-[11px] leading-relaxed text-faint">
          {isFullPcAccessEnabled() ? "Full PC Access ON · " : ""}Every step is in the audit log (Settings → Computer use)
          {s.changed.length > 0 ? " · checkpoint taken before changes — restore below if needed" : " · checkpoint armed for changes"}.
        </p>
      )}
      {s.stage === "done" && (s.changed.length > 0 || s.diff) && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => void showHarnessDiff(chatId)}
            className="press rounded-full border border-line px-3.5 py-2 text-xs font-semibold text-ink">Show diff</button>
          <button type="button" onClick={() => void restoreHarnessCheckpoint(chatId)}
            className="press inline-flex items-center gap-1.5 rounded-full border border-line px-3.5 py-2 text-xs font-semibold text-ink">
            <RotateCcw size={13} /> Restore checkpoint
          </button>
          <span className="text-[11px] text-faint">Commit/push only with your OK</span>
        </div>
      )}
      {s.diff && (
        <pre className="mt-3 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-2xl border border-line bg-bg/70 p-4 text-xs leading-relaxed text-ink">{s.diff}</pre>
      )}
      {s.queue.length > 0 && (
        <p className="mt-2.5 text-xs text-muted">{s.queue.length} task{s.queue.length > 1 ? "s" : ""} queued next.</p>
      )}
      {s.note && <p className="mt-2.5 text-sm leading-relaxed text-muted">{s.note}</p>}
    </div>
  );
});

export default memo(VenusHarnessButton);
