"use client";
// Venus Harness model loop (Prince, 31 Dec). This runs ONLY when the person
// chooses Harness in the chat box. It uses exactly the chat's provider/model
// and the person's own key. Local file/terminal/Git actions go through the
// desktop bridge; the main process enforces folder, secret and permission
// rules. Normal chat never enters this loop.
import { directChat, type DirectCustom, type DirectMsg } from "@/lib/direct-chat";
import {
  appendBeastAudit, beastPrompt, deriveLearnedSkill, isFullPcAccessEnabled,
  deriveLesson, learnLesson, lessonPromptBlock, planBeastGoal, recordLessonReuse,
  retrieveLessons, saveLearnedSkill, searchBeastTools,
} from "@/lib/beast-mode";
import type { ProviderId } from "@/lib/providers";

// Internal only (Prince, 31 Dec): the person never chooses a mode.
// Prince, 1 Jan (beast): no fixed plan-then-work format — one goal loop,
// the agent decides the scale itself. "smart" = ordinary edits and safe
// commands run, important steps ask first. "beast" = Full PC Access is ON
// in Settings, so tools may work across the whole PC. "plan" stays the
// read-only mode for subagents; the rest stay for bridge compat.
export type HarnessMode = "smart" | "manual" | "accept-edits" | "plan" | "auto" | "beast";

// Beast core (lib/beast-mode.ts): goal-loop planning, tool search, audit
// log and learned skills. Full PC Access defaults OFF in Settings.
export function readFullPcAccess(): boolean {
  return isFullPcAccessEnabled();
}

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
TOOLS — reply with exactly ONE JSON object, no markdown, no extra text.
CRITICAL: these tools are NOT native/function tools of your runtime. Never try to call them as function calls — your runtime will say "No tool named ... is currently available", and that is wrong: the tools DO exist, through this JSON reply only. To use a tool, your whole reply is the JSON object below, nothing else:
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
- skill_list {}, skill_read {name}, skill_write {name, content}  // save a learned skill
- agent_list {}, agent_read {name}
- delegate {task, role?}     // one read-only subagent; returns a summary
- delegate_many {tasks:[{task, role?}]} // up to 5 read-only subagents in parallel
- tool_search {query}        // find the right tool/capability before guessing
- self_build {name, description, code}  // build a small tool no existing tool covers
- run_built_tool {name, args?: string[]} // run a tool you built with self_build
- open_target {target}       // computer use: open an https URL or a known app (notepad, calculator, explorer, chrome, vscode, terminal)
- event_trigger {kind:"time"|"email"|"github"|"webhook", detail} // draft trigger: run later / repeat / react to a change
- audit_log {limit?}         // recent audit entries for this run
- checkpoint_create {label?} // snapshot before risky changes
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
- One goal loop, no fixed format: keep a short internal plan and carry it out at once — there is no planning pass and no plan approval. Permission is asked ONLY for very important steps (push, publish/deploy, wiping a folder tree, admin rights, payment-like actions). Installing packages, edits, single-file deletes and normal commands run without asking — never wait for permission on ordinary steps.
- A tool error means repair and continue, never stop. Same tool failing 3 times in a row = change strategy completely.
- Before finishing after changes, verify: run the relevant test/build/lint or git_diff, and put that evidence in the final reply.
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

/**
 * Task 10 photo (2 Jan): on a free OpenCode model the model tried to call
 * harness tools (run_command, tool_search, list_files, workspace_info) as
 * NATIVE runtime tools, got "No tool named ... is currently available"
 * for each, then finished "blocked — nothing was built". The tools exist;
 * they run through the JSON reply. Such a final is never accepted: the
 * loop repairs the format and continues the goal (bounded).
 */
export function isToolUnavailableFinal(text: string): boolean {
  const t = String(text ?? "");
  return /no tool named/i.test(t)
    || /every tool call failed/i.test(t)
    || /tool[^.]{0,60}is (?:not|no longer) (?:currently )?available/i.test(t)
    || /status:\s*blocked[^]*nothing was (?:built|changed|done)/i.test(t) && /tool/i.test(t);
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
    case "delegate_many": return "Up to 5 subagents exploring in parallel";
    case "memory_write": return "Saving project memory";
    case "skill_read": return `Reading skill ${String(args.name ?? "")}`;
    case "skill_write": return "Saving a learned skill";
    case "agent_read": return `Reading agent ${String(args.name ?? "")}`;
    case "tool_search": return `Searching tools for “${String(args.query ?? "")}”`;
    case "self_build": return `Building its own tool: ${String(args.name ?? "")}`;
    case "run_built_tool": return `Running built tool ${String(args.name ?? "")}`;
    case "open_target": return `Opening ${String(args.target ?? "")}`;
    case "event_trigger": return "Setting an event trigger";
    case "audit_log": return "Reading the audit log";
    case "checkpoint_create": return "Creating a checkpoint";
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
  /** Kept for caller compat; the goal loop plans internally now. */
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

  const fullPcAccess = readFullPcAccess();
  const beastPlan = planBeastGoal(input.task, { fullPcAccess });
  let rsiLessonIds: string[] = [];
  try { rsiLessonIds = retrieveLessons(input.task).map((l) => l.id); } catch { /* best effort */ }
  let verificationSeen = false;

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
      `${opts.readOnly ? "Read-only subagent: inspect only, change nothing, finish with a summary." : "One goal loop: internal plan, act now, only important steps ask first."} Model: exactly the chat model (${input.model}).`,
      opts.readOnly ? "" : beastPrompt(input.task, { fullPcAccess, chatModel: input.model }),
      opts.readOnly ? "" : lessonPromptBlock(input.task),
      opts.readOnly ? "" : [
        `Power: ${beastPlan.powerSummary}.`,
        beastPlan.lanes.length ? `Lanes (run independent ones in parallel, delegate_many up to 5): ${beastPlan.lanes.map((l) => `${l.title} — ${l.goal}`).join(" | ")}` : "",
        searchBeastTools(input.task).length
          ? `Tool search results for this goal: ${searchBeastTools(input.task).map((h) => `${h.name} (${h.door})`).join(" · ")}. Use the harness tool_search tool any time you are unsure which tool fits.`
          : "Use the harness tool_search tool any time you are unsure which tool fits.",
        beastPlan.verification.length ? `Verification checklist:\n${beastPlan.verification.map((v) => `- ${v}`).join("\n")}` : "",
        fullPcAccess ? "FULL PC ACCESS IS ON: the whole PC is your workspace — absolute paths and open_target anywhere the goal needs." : "",
      ].filter(Boolean).join("\n"),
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
    let toolFormatRepairs = 0;
    let verificationInjected = false;
    const consecutiveFailures = new Map<string, number>();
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
        if (jsonRepairs > 2 && raw.trim().length > 20 && !raw.trim().startsWith("{")
            && !(isToolUnavailableFinal(raw) && toolFormatRepairs < 3))
          return raw.trim().slice(0, 12_000);
        if (isToolUnavailableFinal(raw) && toolFormatRepairs < 3 && i < opts.maxSteps - 1) {
          toolFormatRepairs++;
          emit("Repairing tool format — tools run through JSON", "working", `Repair ${toolFormatRepairs}`);
          messages.push({ role: "assistant", content: raw.slice(0, 2000) });
          messages.push({ role: "user", content: "That is wrong: the harness tools DO exist, but they are not native/function tools of your runtime — never call them that way. Your ENTIRE reply must be exactly one JSON object, e.g. {\"type\":\"tool\",\"tool\":\"workspace_info\",\"args\":{},\"reason\":\"Inspect the workspace\"}. Start now that way and continue the goal." });
          continue;
        }
        messages.push({ role: "assistant", content: raw.slice(0, 4000) });
        messages.push({ role: "user", content: "Reply again with exactly one JSON object: a tool call or a final answer. No markdown." });
        continue;
      }
      if (parsed.type === "final") {
        const finalText = String(parsed.text ?? "Done.").trim() || "Done.";
        // Task 10 (2 Jan): "No tool named ... is currently available"
        // blocked-final = model called harness tools natively. Repair
        // the format and keep going; never end the goal on it.
        if (!opts.readOnly && isToolUnavailableFinal(finalText) && toolFormatRepairs < 3 && i < opts.maxSteps - 1) {
          toolFormatRepairs++;
          emit("Repairing tool format — tools run through JSON", "working", `Repair ${toolFormatRepairs}`);
          messages.push({ role: "assistant", content: compact(parsed, 2000) });
          messages.push({ role: "user", content: "That is wrong: the harness tools DO exist, but they are not native/function tools of your runtime — never call them that way. To use one, your ENTIRE reply must be exactly one JSON object, e.g. {\"type\":\"tool\",\"tool\":\"workspace_info\",\"args\":{},\"reason\":\"Inspect the workspace\"}. Start now with workspace_info or list_files that way and continue the goal. Do not finish as blocked because of tool format." });
          continue;
        }
        // Verification gate (Prince, 1 Jan): changed files but no
        // test/build/diff evidence yet = one verification turn, once.
        if (!opts.readOnly && (beastPlan.scale === "standard" || beastPlan.scale === "beast") && changed.size > 0
            && !verificationSeen && !verificationInjected && i < opts.maxSteps - 1) {
          verificationInjected = true;
          emit("Verifying before finishing", "working", "Changes need test/build/diff evidence");
          messages.push({ role: "assistant", content: compact(parsed, 4000) });
          messages.push({ role: "user", content: `Not done yet: you changed ${[...changed].join(", ")} but no verification step ran. Run the relevant test/build/lint command now (or git_diff if there is no test), fix anything it finds, then finish with that evidence in the final reply.` });
          continue;
        }
        return finalText;
      }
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
              : (Array.isArray(args.tasks) ? args.tasks.slice(0, 5) : []).map((t: any) => ({
                  task: String(t?.task ?? ""), role: String(t?.role ?? "explorer"),
                }));
            // Up to 5 parallel read-only subagents (Prince, 1 Jan).
            // Stagger starts: five model calls in the same instant is
            // exactly how a lite model answers 503 to all.
            const summaries = await Promise.all(tasks.map(async (t, idx) => {
              if (idx) await new Promise((r) => setTimeout(r, idx * 700));
              return {
                role: t.role,
                summary: await runLoop(t.task, { readOnly: true, maxSteps: 20, role: t.role }),
              };
            }));
            result = { ok: true, summaries };
          }
        } else {
          // Full PC Access ON = beast mode for tools (whole PC). OFF =
          // smart as before. Subagents stay read-only either way.
          const mode: HarnessMode = opts.readOnly ? "plan" : fullPcAccess ? "beast" : "smart";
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
      // Audit every step, best effort — never fails the task.
      try { appendBeastAudit({ kind: tool, task: input.task, detail: label, ok: Boolean(result?.ok) }); } catch { /* best effort */ }
      if (!opts.readOnly && result?.ok && (tool === "git_diff" || tool === "git_status"
          || (tool === "run_command" && /\b(test|build|lint|typecheck|tsc|check|verify)\b/i.test(String(args.command ?? "")))))
        verificationSeen = true;

      // Self-repair: an error is a repair instruction, not a stop.
      let repairNote = "";
      if (result?.ok) consecutiveFailures.delete(tool);
      else {
        const n = (consecutiveFailures.get(tool) ?? 0) + 1;
        consecutiveFailures.set(tool, n);
        repairNote = n >= 3
          ? `\n\nSTRATEGY CHANGE: ${tool} has failed ${n} times in a row. Stop repeating it. Use a different tool, a smaller step, tool_search for another capability, or self_build a helper — then continue the goal.`
          : `\n\nThat step failed — repair it: read the error, fix the cause, and continue the goal. Do not stop or finish because of one error.`;
        if (n >= 3) consecutiveFailures.delete(tool);
      }

      messages.push({ role: "assistant", content: compact(parsed, 4000) });
      messages.push({
        role: "user",
        content: `Tool result for ${tool}:\n${compact(result, 8000)}${repairNote}\n\nContinue the goal loop. Reply with exactly one JSON tool object or a final object.`,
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

  // Beast goal loop (Prince, 1 Jan): NO fixed planning-pass-then-work
  // format. The agent decides the scale itself (planBeastGoal): instant /
  // simple tasks go direct, standard/beast run one goal loop with the
  // internal plan in the system prompt — no separate plan pass, no plan
  // approval. Power shows as a step so the user sees the engines armed.
  const maxSteps = beastPlan.scale === "beast" ? 240
    : beastPlan.scale === "standard" ? 120
    : beastPlan.scale === "simple" ? 60 : 24;
  const powerStep = emit(
    fullPcAccess ? "Full PC Access ON · Beast goal loop" : `Goal loop · ${beastPlan.scale}`,
    "working",
    `${beastPlan.powerSummary} · up to ${maxSteps} steps · audit + checkpoint on · Stop anytime`,
  );
  try { appendBeastAudit({ kind: "goal-start", task: input.task, detail: beastPlan.powerSummary, ok: true }); } catch { /* best effort */ }
  if (rsiLessonIds.length) emit(`RSI · reusing ${rsiLessonIds.length} proven lesson${rsiLessonIds.length > 1 ? "s" : ""}`, "done", "Learned from your verified work — always on, no button");

  // Checkpoint before standard/beast work, best effort: on an older PC
  // app without checkpoint_create this quietly does nothing.
  if (beastPlan.scale === "standard" || beastPlan.scale === "beast") {
    try {
      const cp = await bridge.harnessTool(input.chatId, "checkpoint_create",
        { label: input.task.slice(0, 80) }, { mode: fullPcAccess ? "beast" : "smart" });
      if (cp?.ok) emit("Checkpoint created — changes can be undone", "done");
    } catch { /* best effort */ }
  }

  const direct = isSimpleHarnessTask(input.task) || beastPlan.scale === "instant";
  let text: string;
  try {
    text = await runLoop(
      direct
        ? `${input.task}\n\nDo this directly and finish with a clear, complete reply. For a system/PC report call system_info once and report from it — do not list or search the whole home folder. Ordinary steps run without asking; only very important steps ask first.`
        : `${input.task}\n\nWork this as one goal loop: keep a short internal plan, inspect before editing, split exploring across delegate_many (up to 5 parallel read-only subagents) when it splits cleanly, tool_search before guessing a tool, self_build a missing tool if needed, repair errors instead of stopping, and verify with test/build/diff evidence before finishing. Ordinary edits, installs and normal commands run without asking; only very important steps ask first.`,
      { readOnly: false, maxSteps },
    );
  } catch (e) {
    try { recordLessonReuse(rsiLessonIds, "fail"); } catch { /* best effort */ }
    finishStep(powerStep, "Goal loop paused", false);
    const status = (e as { status?: number })?.status;
    const busy = status === 429 || (typeof status === "number" && status >= 500)
      || /having trouble|limiting requests|No internet connection/.test(e instanceof Error ? e.message : "");
    if (busy && !input.signal?.aborted)
      throw new Error(
        `The model stayed busy even after repeated retries, so I paused here instead of losing the work. ${progressNote()} Say "continue" and I'll pick up exactly as it is.`,
      );
    throw e;
  }
  finishStep(powerStep, fullPcAccess ? "Full PC Access ON · Beast goal loop" : `Goal loop · ${beastPlan.scale}`, true);

  // Learn from success (best effort, never fails the task): save the
  // learned skill locally and, when files changed, into the workspace
  // skills via skill_write so the next task starts smarter.
  try {
    const skill = deriveLearnedSkill(input.task, text, [...changed]);
    saveLearnedSkill(skill);
    recordLessonReuse(rsiLessonIds, "pass");
    const rsi = deriveLesson(input.task, text, [...changed]);
    learnLesson({ ...rsi, verified: true, source: "verified-run" });
    appendBeastAudit({ kind: "rsi-learn", task: input.task, detail: `Lesson learned · reused ${rsiLessonIds.length}`, ok: true });
    appendBeastAudit({ kind: "goal-done", task: input.task, detail: changed.size ? `Changed: ${[...changed].join(", ")}` : "No files changed", ok: true });
    if (changed.size) {
      const content = `# ${skill.title}\n\nTrigger: ${skill.trigger}\n\nSteps:\n${skill.steps.map((x) => `- ${x}`).join("\n")}\n\nVerification:\n${skill.verification.map((x) => `- ${x}`).join("\n")}\n`;
      const r = await bridge.harnessTool(input.chatId, "skill_write",
        { name: skill.id, content }, { mode: fullPcAccess ? "beast" : "smart" }).catch(() => null);
      if (r?.ok) emit("Learned a skill from this task", "done", skill.title);
    }
  } catch { /* learning is best effort */ }

  return { text, changed: [...changed] };
}
