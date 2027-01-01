"use client";
// Venus Harness model loop (Prince, 31 Dec). This runs ONLY when the person
// chooses Harness in the chat box. It uses exactly the chat's provider/model
// and the person's own key. Local file/terminal/Git actions go through the
// desktop bridge; the main process enforces folder, secret and permission
// rules. Normal chat never enters this loop.
import { directChat, type DirectCustom, type DirectMsg } from "@/lib/direct-chat";
import type { ProviderId } from "@/lib/providers";

// Internal only (Prince, 31 Dec): the person never chooses a mode. The
// agent plans first, asks to approve the plan, then works in "smart" —
// ordinary edits and safe commands run, important steps ask first.
// "plan" is the read-only planning pass; the rest stay for bridge compat.
export type HarnessMode = "smart" | "manual" | "accept-edits" | "plan" | "auto";
export type HarnessStep = {
  id: string;
  label: string;
  detail?: string;
  status: "working" | "done" | "error" | "waiting";
  at: number;
};
export type HarnessApproval = {
  tool: string;
  args: Record<string, unknown>;
  reason: string;
};
export type HarnessScope = "folder" | "pc";
export type HarnessWorkspace = {
  ok: boolean;
  chosen?: boolean;
  trusted?: boolean;
  scope?: HarnessScope;
  root?: string;
  name?: string;
  fileCount?: number;
  topFiles?: string[];
  rules?: Record<string, string>;
  scripts?: Record<string, string>;
  git?: { repository: boolean; branch?: string; status?: string };
  skills?: Array<{ name: string; path: string }>;
  agents?: Array<{ name: string; path: string }>;
  memory?: string[];
  error?: string;
};
export type HarnessBridge = {
  harnessChooseFolder: (chatId: string) => Promise<HarnessWorkspace>;
  harnessUseWholePc?: (chatId: string) => Promise<HarnessWorkspace>;
  harnessTrust: (chatId: string, root: string) => Promise<HarnessWorkspace>;
  harnessInfo: (chatId: string) => Promise<HarnessWorkspace>;
  harnessTool: (chatId: string, tool: string, args: Record<string, unknown>, opts: { approved?: boolean; mode: HarnessMode }) => Promise<Record<string, any>>;
  harnessStop: (chatId: string) => Promise<{ ok: boolean; stopped?: boolean }>;
};

export function harnessBridge(): HarnessBridge | null {
  if (typeof window === "undefined") return null;
  const bridge = (window as unknown as { venusDesktop?: Partial<HarnessBridge> }).venusDesktop;
  if (!bridge?.harnessChooseFolder || !bridge.harnessTool) return null;
  return bridge as HarnessBridge;
}

const TOOL_GUIDE = `
TOOLS — reply with exactly ONE JSON object, no markdown, no extra text:
{"type":"tool","tool":"search_text","args":{"query":"login","pattern":"src/**/*.ts"},"reason":"Find the login code"}
or finish:
{"type":"final","text":"What changed, tests run, and anything left for the user."}

Available tools:
- system_info {}             // whole-PC/system report in ONE call: OS, CPU, memory, disk, uptime
- workspace_info {}
- list_files {pattern?, limit?}
- search_text {query, pattern?, caseSensitive?}
- read_file {path, startLine?, endLine?}
- write_file {path, content}
- edit_file {path, oldText, newText, replaceAll?}  // oldText must match exactly and uniquely
- apply_patch {operations:[{type:"create"|"update",path,content}|{type:"edit",path,oldText,newText}|{type:"delete",path}]}
- delete_file {path}
- run_command {command, timeoutMs?}
- git_status {}
- git_diff {path?}
- git_commit {message}       // only when the user asked for a commit; approval is required
- git_push {branch?}         // only when the user asked to push; approval is required
- git_worktree {name}        // parallel isolated copy + branch; approval is required
- memory_list {}, memory_read {name}, memory_write {name, content}
- skill_list {}, skill_read {name}
- agent_list {}, agent_read {name}
- delegate {task, role?}     // one read-only subagent; returns a summary
- delegate_many {tasks:[{task, role?}]} // up to 3 read-only subagents in parallel
- checkpoint_restore {}      // undo files changed by this harness run

Rules:
- For a system / PC / computer check or report, call system_info FIRST and finish with a clear report from that one result. Never list or search the whole home folder for a system report.
- Inspect before editing. Search first, read only the needed files/ranges.
- Follow AGENTS.md / CLAUDE.md and project skills when relevant.
- Make the smallest correct change. Preserve existing design and behaviour.
- After editing, run the relevant test/build/lint command. If it fails, read the error, fix the cause, and run it again.
- Never read or print secrets. Protected files are blocked by the harness.
- Never commit or push unless the user explicitly asked.
- Do not claim success before a tool result proves it.
- In the planning pass, only inspect and finish with a concrete plan.
- Then carry the plan out at once — do not wait for plan approval (Prince, 31 Dec night). Permission is asked ONLY for very important steps (push, publish/deploy, wiping a folder tree, admin rights, payment-like actions). Installing packages, edits, single-file deletes and normal commands run without asking — never wait for permission on ordinary steps.
`;

function parseModelJson(raw: string): Record<string, any> | null {
  const text = String(raw ?? "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try { return JSON.parse(text); } catch {}
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try { return JSON.parse(text.slice(start, end + 1)); } catch {}
  }
  return null;
}

function compact(value: unknown, max = 14_000): string {
  let text: string;
  try { text = typeof value === "string" ? value : JSON.stringify(value, null, 2); }
  catch { text = String(value); }
  if (text.length <= max) return text;
  return `${text.slice(0, Math.floor(max * 0.72))}\n…trimmed…\n${text.slice(-Math.floor(max * 0.28))}`;
}

function stepLabel(tool: string, args: Record<string, unknown>): string {
  const path = typeof args.path === "string" ? args.path : "";
  const command = typeof args.command === "string" ? args.command : "";
  switch (tool) {
    case "system_info": return "Checking your system";
    case "workspace_info": return "Exploring workspace";
    case "list_files": return "Listing files";
    case "search_text": return `Searching for “${String(args.query ?? "")}”`;
    case "read_file": return `Reading ${path}`;
    case "write_file": return `Writing ${path}`;
    case "edit_file": return `Editing ${path}`;
    case "apply_patch": return "Applying patch";
    case "delete_file": return `Deleting ${path}`;
    case "run_command": return `Running ${command}`;
    case "git_status": return "Checking Git status";
    case "git_diff": return "Reviewing diff";
    case "git_commit": return "Creating commit";
    case "git_push": return "Pushing branch";
    case "git_worktree": return "Creating worktree";
    case "delegate": return "Subagent exploring";
    case "delegate_many": return "Subagents exploring in parallel";
    case "memory_write": return "Saving project memory";
    case "skill_read": return `Reading skill ${String(args.name ?? "")}`;
    case "agent_read": return `Reading agent ${String(args.name ?? "")}`;
    case "checkpoint_restore": return "Restoring checkpoint";
    default: return tool.replace(/_/g, " ");
  }
}

/**
 * Simple read-only task (Prince, 1 Jan): "check my complete system" jaisa
 * chhota command pehle planning pass (12 step, read-only, run_command
 * band) phir dobara work loop se guzarta tha — double model call, reply
 * minutes late ya atka hua. Aise task seedha work loop me jayenge.
 * Coding/build/edit wale bade task par plan pehle waisa hi rahega.
 */
export function isSimpleHarnessTask(task: string): boolean {
  const t = String(task ?? "").trim().toLowerCase();
  if (!t || t.length > 180) return false;
  if (/\b(build|create|make|edit|fix|change|update|delete|remove|install|write|refactor|implement|add|website|web ?site|app|code|script|file|folder|commit|push|deploy|publish|download|upload|banao|bana do|theek karo|badlo|hatao|likho)\b/.test(t))
    return false;
  return /\b(check|report|list|show|tell|what|how|status|system|pc|computer|laptop|disk|memory|ram|cpu|storage|uptime|version|batao|bata|dekho|dikhao|kitna|kitni|kya|kaise)\b/.test(t);
}

export type RunHarnessInput = {
  chatId: string;
  task: string;
  /** Recent chat, so follow-ups ("now fix that too") work like normal chat. */
  history?: string;
  provider: ProviderId;
  model: string;
  apiKey: string;
  custom?: DirectCustom;
  workspace: HarnessWorkspace;
  signal?: AbortSignal;
  onStep: (step: HarnessStep) => void;
  askApproval: (approval: HarnessApproval) => Promise<boolean>;
  /** The plan is shown in chat, then work starts — no approval wait. */
  onPlan?: (plan: string) => void;
};

export async function runVenusHarness(input: RunHarnessInput): Promise<{ text: string; changed: string[] }> {
  const bridge = harnessBridge();
  if (!bridge) throw new Error("Venus Harness runs in the AgenticVenus PC app. Open this chat on your computer to use a local folder.");
  if (!input.apiKey && input.provider !== "opencodefree") throw new Error("No API key is saved for this chat's model. Add your key in Settings, then run Venus Harness again.");

  const changed = new Set<string>();
  const completedSteps: string[] = [];
  let stepSeq = 0;
  const emit = (label: string, status: HarnessStep["status"], detail?: string) => {
    const step = { id: `h-${++stepSeq}`, label, detail, status, at: Date.now() };
    input.onStep(step);
    return step.id;
  };
  const finishStep = (id: string, label: string, ok: boolean, detail?: string) => {
    if (ok && !completedSteps.includes(label)) completedSteps.push(label);
    input.onStep({ id, label, detail, status: ok ? "done" : "error", at: Date.now() });
  };
  const progressNote = () =>
    `Progress saved in the folder. Done so far: ${completedSteps.slice(-12).join("; ") || "planning"}.` +
    (changed.size ? ` Changed: ${[...changed].join(", ")}.` : "");

  const runLoop = async (
    task: string,
    opts: { readOnly: boolean; maxSteps: number; role?: string },
  ): Promise<string> => {
    // Rules ride in EVERY model call of a long task. Uncapped rule files
    // (24k chars each) made each call heavy and helped trigger the busy
    // 503s Prince saw on every long task (31 Dec night) — cap the total.
    let rulesBudget = 16_000;
    const rules = Object.entries(input.workspace.rules ?? {})
      .map(([name, text]) => {
        const slice = text.slice(0, Math.min(8_000, Math.max(0, rulesBudget)));
        rulesBudget -= slice.length;
        return slice ? `--- ${name} ---\n${slice}` : "";
      })
      .filter(Boolean)
      .join("\n\n");
    const system = [
      input.workspace.scope === "pc"
        ? "You are Venus Harness, AgenticVenus's local agent. The user chose whole-PC work in chat: you start in their home folder and may use absolute paths elsewhere on this PC when the task needs it, like Claude Code and Codex, with AgenticVenus chat, approvals, memory, skills, subagents, hooks and checkpoints around you. Stay out of system folders unless the task clearly needs them, and never touch secret files."
        : "You are Venus Harness, AgenticVenus's local coding agent. You work inside the user's chosen folder on their PC, like Claude Code and Codex, with AgenticVenus chat, approvals, memory, skills, subagents, hooks, checkpoints and worktrees around you.",
      `Workspace: ${input.workspace.scope === "pc" ? "Whole PC (starting in the home folder)" : input.workspace.name ?? "folder"} (${input.workspace.fileCount ?? 0} visible files). Git: ${input.workspace.git?.repository ? `branch ${input.workspace.git.branch || "detached"}` : "not a Git repository"}.`,
      `${opts.readOnly ? "Read-only pass: inspect only, change nothing." : "Carry out the plan now; only important steps ask first."} Model: exactly the chat model (${input.model}).`,
      input.workspace.skills?.length ? `Project skills: ${input.workspace.skills.map((s) => s.name).join(", ")}` : "",
      input.workspace.agents?.length ? `Project agents: ${input.workspace.agents.map((a) => a.name).join(", ")}` : "",
      input.workspace.scripts && Object.keys(input.workspace.scripts).length
        ? `Package scripts: ${Object.entries(input.workspace.scripts).map(([k, v]) => `${k}: ${v}`).join("; ")}`
        : "",
      rules,
      TOOL_GUIDE,
      opts.role ? `Your subagent role: ${opts.role}` : "",
    ].filter(Boolean).join("\n\n");

    const messages: DirectMsg[] = [
      { role: "system", content: system },
      ...(input.history && !opts.readOnly
        ? [{ role: "user" as const, content: `Recent chat for context (the new task follows after this):\n${input.history.slice(-6000)}` }]
        : []),
      { role: "user", content: task },
    ];

    let jsonRepairs = 0;
    for (let i = 0; i < opts.maxSteps; i++) {
      if (input.signal?.aborted) throw new Error("Venus Harness stopped.");
      // Long task, exact chat model (Prince, 31 Dec night): a busy spell
      // (Gemini lite 503 "high demand" is the usual one) must NOT kill the
      // task. Retry the SAME model with backoff for a few minutes, shrink
      // the payload on each retry, and show it on the runbar as waiting —
      // never as a dead error. No silent model swap, ever.
      let retryStepId = "";
      const shrinkForAttempt = (attempt: number): DirectMsg[] => {
        if (attempt === 0) return messages;
        const cap = attempt === 1 ? 6_000 : attempt === 2 ? 3_000 : 1_500;
        const shrunk = messages.map((m) =>
          m.role === "system" || m.content.length <= cap ? m : { ...m, content: compact(m.content, cap) });
        if (attempt < 3) return shrunk;
        const head = shrunk.slice(0, 2);
        const tail = shrunk.slice(-12);
        return [...head,
          { role: "user" as const, content: `(${progressNote()} Earlier tool exchanges were compacted to lighten the request. Inspect again if unsure, then continue the task.)` },
          ...tail];
      };
      let raw: string;
      let modelOk = false;
      try {
        raw = await directChat({
          provider: input.provider,
          apiKey: input.apiKey,
          model: input.model,
          custom: input.custom,
          exactModel: true,
          signal: input.signal,
          messages,
          attempts: 9,
          retryDelayMs: 2_000,
          // Prince (1 Jan): ek hung call 180s tak Thinking dikhata tha,
          // reply aata hi nahi tha. 75s me call fail/retry hoga, runbar
          // par wajah dikhegi — minutes ka andhera wait nahi.
          timeoutMs: 75_000,
          jsonMode: true,
          messagesForAttempt: shrinkForAttempt,
          onRetry: ({ attempt }) => {
            const label = "Model busy — retrying, your work is saved";
            if (!retryStepId) retryStepId = emit(label, "working", `Retry ${attempt}`);
            else input.onStep({ id: retryStepId, label, detail: `Retry ${attempt}`, status: "working", at: Date.now() });
          },
        });
        modelOk = true;
      } finally {
        if (retryStepId) finishStep(retryStepId, modelOk ? "Model recovered — continuing" : "Model still busy — work saved", modelOk);
      }
      const parsed = parseModelJson(raw);
      if (!parsed) {
        // Reply guarantee (Prince, 1 Jan): model JSON ki jagah seedha
        // jawab de raha ho to use phenko mat. Do repair ke baad wahi
        // jawab final reply banega — Thinking atka nahi rahega.
        jsonRepairs++;
        if (jsonRepairs > 2 && raw.trim().length > 20 && !raw.trim().startsWith("{"))
          return raw.trim().slice(0, 12_000);
        messages.push({ role: "assistant", content: raw.slice(0, 4000) });
        messages.push({ role: "user", content: "Reply again with exactly one JSON object: a tool call or a final answer. No markdown." });
        continue;
      }
      if (parsed.type === "final") return String(parsed.text ?? "Done.").trim() || "Done.";
      if (parsed.type !== "tool" || typeof parsed.tool !== "string") {
        messages.push({ role: "assistant", content: compact(parsed, 4000) });
        messages.push({ role: "user", content: "That was not a valid tool call. Reply with exactly one JSON tool object or a final object." });
        continue;
      }

      const tool = parsed.tool;
      const args = parsed.args && typeof parsed.args === "object" ? parsed.args as Record<string, unknown> : {};
      const reason = String(parsed.reason ?? "");
      const label = stepLabel(tool, args);
      const stepId = emit(label, "working", reason || undefined);

      let result: Record<string, any>;
      try {
        if (tool === "delegate" || tool === "delegate_many") {
          if (opts.readOnly) {
            result = { ok: false, error: "Subagents cannot delegate further." };
          } else {
            const tasks = tool === "delegate"
              ? [{ task: String(args.task ?? ""), role: String(args.role ?? "explorer") }]
              : (Array.isArray(args.tasks) ? args.tasks.slice(0, 3) : []).map((t: any) => ({
                  task: String(t?.task ?? ""), role: String(t?.role ?? "explorer"),
                }));
            // Stagger subagent starts: three model calls in the same
            // instant is exactly how a lite model answers 503 to all.
            const summaries = await Promise.all(tasks.map(async (t, idx) => {
              if (idx) await new Promise((r) => setTimeout(r, idx * 900));
              return {
                role: t.role,
                summary: await runLoop(t.task, { readOnly: true, maxSteps: 14, role: t.role }),
              };
            }));
            result = { ok: true, summaries };
          }
        } else {
          const mode: HarnessMode = opts.readOnly ? "plan" : "smart";
          result = await bridge.harnessTool(input.chatId, tool, args, { mode });
          if (result?.needsApproval) {
            input.onStep({ id: stepId, label, detail: "Needs your OK", status: "waiting", at: Date.now() });
            const approved = await input.askApproval({ tool, args, reason });
            if (!approved) {
              result = { ok: false, denied: true, error: "The user did not approve this step. Choose a safer path or finish explaining what is blocked." };
            } else {
              result = await bridge.harnessTool(input.chatId, tool, args, { mode, approved: true });
            }
          }
        }
      } catch (e) {
        result = { ok: false, error: e instanceof Error ? e.message : "That step failed." };
      }

      if (result?.changed && typeof result.path === "string") changed.add(result.path);
      if (Array.isArray(result?.changed)) for (const p of result.changed) if (typeof p === "string") changed.add(p);
      finishStep(stepId, label, Boolean(result?.ok), result?.ok ? undefined : String(result?.error ?? result?.stderr ?? "Step failed").slice(0, 300));

      messages.push({ role: "assistant", content: compact(parsed, 4000) });
      messages.push({
        role: "user",
        content: `Tool result for ${tool}:\n${compact(result, 8000)}\n\nContinue. Reply with exactly one JSON tool object or a final object.`,
      });
      // Context compaction: keep system + task + the newest tool exchanges.
      if (messages.length > 30) {
        const head = messages.slice(0, input.history && !opts.readOnly ? 3 : 2);
        const tail = messages.slice(-18);
        messages.splice(0, messages.length, ...head,
          { role: "user", content: `(${progressNote()} Earlier harness steps were compacted. Continue from the recent tool results; inspect again if unsure.)` },
          ...tail);
      }
    }
    return "Venus Harness reached its step limit for this run. The work so far is in the folder; give the next instruction to continue.";
  };

  // Prince (1 Jan): chhota read-only command ("check my complete
  // system") planning pass skip karke seedha kaam karega — reply turant.
  // Bade coding task par plan pehle waisa hi rahega (neeche).
  if (isSimpleHarnessTask(input.task)) {
    const checkStep = emit("Checking the work", "working");
    try {
      const text = await runLoop(
        `${input.task}\n\nDo this directly and finish with a clear, complete reply. For a system/PC report call system_info once and report from it — do not list or search the whole home folder. Ordinary steps run without asking; only very important steps ask first.`,
        { readOnly: false, maxSteps: 24 },
      );
      finishStep(checkStep, "Checked the work", true);
      return { text, changed: [...changed] };
    } catch (e) {
      finishStep(checkStep, "Checking the work", false);
      const status = (e as { status?: number })?.status;
      const busy = status === 429 || (typeof status === "number" && status >= 500)
        || /having trouble|limiting requests|No internet connection/.test(e instanceof Error ? e.message : "");
      if (busy && !input.signal?.aborted)
        throw new Error("The model stayed busy even after repeated retries, so I paused here. Say continue and I will run the same check again.");
      throw e;
    }
  }

  // Prince, 31 Dec: no Plan/Auto/Manual choice for the person. The agent
  // first plans (read-only) and shows the plan in chat. Prince, 31 Dec
  // night: no approval wait on every task — work starts at once and only
  // important steps (delete/install/network/commit/push/payment) ask.
  const planStep = emit("Planning the work", "working");
  let plan: string;
  try {
    plan = await runLoop(
      `Plan this task before doing anything. Inspect the workspace with read-only tools only (at most 6 inspection calls) — change nothing, run no commands that change anything. Then finish with a short, concrete plan in plain English: numbered steps, the files you will touch, how you will test, and anything very important you will ask about before doing it (push, publish/deploy, wiping a folder tree). Keep it under 12 lines.\n\nTask: ${input.task}`,
      { readOnly: true, maxSteps: 12 },
    );
  } catch (e) {
    finishStep(planStep, "Planning the work", false);
    const status = (e as { status?: number })?.status;
    const busy = status === 429 || (typeof status === "number" && status >= 500)
      || /having trouble|limiting requests|No internet connection/.test(e instanceof Error ? e.message : "");
    if (busy && !input.signal?.aborted)
      throw new Error("The model stayed busy even after repeated retries, so I paused before changing anything. Say continue and I will start the same task again.");
    throw e;
  }
  finishStep(planStep, "Planned the work", true);
  if (input.signal?.aborted) throw new Error("Venus Harness stopped.");
  input.onPlan?.(plan);
  let text: string;
  try {
    text = await runLoop(
    `Your plan:\n${plan}\n\nNow carry it out for this task: ${input.task}\nFollow the plan, inspect before editing, test after editing, and finish with what changed and what you verified. Ordinary edits, installs and normal commands run without asking; only very important steps ask first.`,
      { readOnly: false, maxSteps: 60 },
    );
  } catch (e) {
    const status = (e as { status?: number })?.status;
    const busy = status === 429 || (typeof status === "number" && status >= 500)
      || /having trouble|limiting requests|No internet connection/.test(e instanceof Error ? e.message : "");
    if (!busy || input.signal?.aborted) throw e;
    // Even after minutes of retries: pause with progress, never a dead
    // error twice. The folder keeps the work; "continue" picks it up.
    throw new Error(
      `The model stayed busy even after repeated retries, so I paused here instead of losing the work. ${progressNote()} Say "continue" and I'll pick up from the folder exactly as it is.`,
    );
  }
  return { text, changed: [...changed] };
}
