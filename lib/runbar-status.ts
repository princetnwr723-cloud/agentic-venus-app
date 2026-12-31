// Pure mapping from the agent's work label / tool name to the approved
// runbar status (Prince, 30 Dec 2026: video jaisa status line — agent jo
// kar raha hai wahi animation + naam, poore step tick, approval par
// "Needs your OK" card). No React here so it is unit-tested.

export type RunKind =
  | "Thinking" | "Exploring" | "Searching" | "Reading" | "Drafting"
  | "Building" | "Checking" | "Browsing" | "Coding" | "Planning"
  | "Sending" | "Listening" | "Uploading" | "Fixing" | "Done";

export const RUN_KINDS: RunKind[] = [
  "Thinking", "Exploring", "Searching", "Reading", "Drafting", "Building",
  "Checking", "Browsing", "Coding", "Planning", "Sending", "Listening",
  "Uploading", "Fixing", "Done",
];

/** "gmail.search" -> "Gmail search", "composio.run" -> "Connected apps". */
export function prettyTool(name: string): string {
  const n = String(name ?? "").trim();
  if (!n) return "";
  if (/^composio\./i.test(n)) return "Connected apps";
  const parts = n.split(/[._-]+/).filter(Boolean);
  if (!parts.length) return n;
  const head = parts[0].charAt(0).toUpperCase() + parts[0].slice(1);
  return [head, ...parts.slice(1)].join(" ");
}

const has = (t: string, re: RegExp) => re.test(t);

/** Which animation a work label / tool name shows. Order matters: the most
 *  specific verb wins ("Sending the meeting bot" is Sending, not Listening). */
export function runKindFor(label: string): RunKind {
  const t = String(label ?? "").toLowerCase();
  if (!t.trim()) return "Thinking";
  // a tool line: "🔧 Running gmail.send…" — judge by the tool itself
  const tool = /running\s+([a-z0-9_.-]+)/i.exec(String(label ?? ""))?.[1]?.toLowerCase() ?? "";
  const s = tool || t;
  if (has(s, /\b(send|sending|sent|post|posting|publish|email\.send|gmail\.send|schedule|queue)\b/) || /\.send\b/.test(s)) return "Sending";
  if (has(s, /\b(upload|uploading|attach)\b/)) return "Uploading";
  if (has(s, /\b(fix|fixing|repair|debug|heal|retry|recover)\b/)) return "Fixing";
  if (has(s, /\b(listen|listening|voice|mic|meeting|call|transcri)/)) return "Listening";
  if (has(s, /\b(search|searching|find|finding|look up|lookup|query)\b/) || /\.search\b/.test(s)) return "Searching";
  if (has(s, /\b(brows|browser|computer|screen|click|clicking|website|web page|navigate|open(ing)? (the )?(page|site|tab))\b/)) return "Browsing";
  if (has(s, /\b(test|tests|lint|typecheck)\b/) && has(s, /\b(run|running|check|checking)\b/)) return "Checking";
  if (has(s, /\b(code|coding|script|repo|github|commit|push|terminal|command|editing|applying patch|writing .*\.(ts|tsx|js|jsx|css|html|json|md))\b/)) return "Coding";
  if (has(s, /\b(build|building|creat|making|generat|render|design|assembl)/)) return "Building";
  if (has(s, /\b(plan|planning|checklist|steps|strategy|strateg)/) || s.startsWith("plan.")) return "Planning";
  if (/checking tools|tools and memory/.test(s)) return "Exploring"; // video ka pehla status
  if (has(s, /\b(check|checking|verif|review|audit|inspect|validat)/)) return "Checking";
  if (has(s, /\b(read|reading|fetch|load|loading|open|opening|get|list|inbox|email|mail|sheet|doc|file|drive|calendar)\b/)) return "Reading";
  if (has(s, /\b(writ|draft|compos|answer|reply|report|summar|prepar)/)) return "Drafting";
  if (has(s, /\b(explor|memory|tools|connect|look|scan|gather|collect|research)/)) return "Exploring";
  if (has(s, /\b(understand|thinking|decid|reason)/)) return "Thinking";
  if (has(s, /\b(done|finish|complete|ready)\b/)) return "Done";
  return "Thinking";
}

/** The one status line: animation kind + a short human detail when the
 *  label says more than the kind itself ("Searching · Gmail"). */
export function runStatus(label: string): { kind: RunKind; text: string } {
  const kind = runKindFor(label);
  const tool = /running\s+([a-z0-9_.-]+)/i.exec(String(label ?? ""))?.[1] ?? "";
  if (tool) {
    const pretty = prettyTool(tool);
    const head = pretty.split(" ")[0];
    return { kind, text: head && head.toLowerCase() !== kind.toLowerCase() ? `${kind} · ${head}` : kind };
  }
  return { kind, text: kind };
}

const SKIP_STEP = /^(checking tools|understanding|understood:|writing the answer|reading the tool result|finishing the remaining|working\b|thinking\b)/i;

/** Completed steps as tick lines: concrete work only, cleaned, deduped,
 *  newest last, at most four (video: "✓ Product page updated"). */
export function tickSteps(steps: string[] | undefined, currentLabel: string): string[] {
  const out: string[] = [];
  for (const raw of steps ?? []) {
    let s = String(raw ?? "").replace(/^[▶️🔧✓✔\s]+/u, "").replace(/…+$/, "").trim();
    if (!s || s === currentLabel || SKIP_STEP.test(s)) continue;
    const tool = /^running\s+([a-z0-9_.-]+)$/i.exec(s)?.[1];
    if (tool) s = prettyTool(tool);
    s = s.charAt(0).toUpperCase() + s.slice(1);
    if (s.length > 90) s = `${s.slice(0, 87)}…`;
    if (!out.includes(s)) out.push(s);
  }
  return out.slice(-4);
}

/** Primary button on the Needs-your-OK card, named for the action itself
 *  (video: "Send it" / "Schedule it", never a bare "Approve" when the
 *  action is known). */
export function approvalPrimary(summary: string): string {
  const t = String(summary ?? "").toLowerCase();
  if (/\b(schedule|scheduled|queue|later|tomorrow|thursday|monday|tuesday|wednesday|friday|saturday|sunday)\b/.test(t) && /\b(email|mail|post|send|message)\b/.test(t)) return "Schedule it";
  if (/\b(delete|remove|trash|erase)\b/.test(t)) return "Delete it";
  if (/\b(send|email|mail|message|reply|post|publish|share)\b/.test(t)) return "Send it";
  if (/\b(pay|payment|buy|order|checkout)\b/.test(t)) return "Open & pay";
  if (/\b(upload|attach)\b/.test(t)) return "Upload it";
  if (/\b(create|make|build|add)\b/.test(t)) return "Do it";
  return "Approve";
}
