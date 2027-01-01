"use client";
// In-app agent browser runner (26 Dec Part 2, Prince: sab kuch app me chalega).
// The phone/PC app has no /api server and no /api/runner, so the agent loop
// runs HERE: the model is called directly with the USER's own key (direct-chat
// path), and every computer action goes to the postman /cloud route (owner
// E2B key stays in Supabase secrets). Simple chat and Composio tools never
// wake the cloud PC — this runner only starts when the model/user routing
// already decided the task needs a browser/click/file work.
//
// Rules baked in: English step lines, no technical error text, never fake
// success, send/delete/pay steps stop for approval, the agent NEVER pays —
// at a payment step it stops and hands over an "Open & pay" link with the
// selections already made on the page. Loop guards stop page-jumping, black
// screens and repeated identical steps; max steps + timeout end calmly.

export type RunnerAction =
  | { action: "open"; url: string; say?: string }
  | { action: "click"; x: number; y: number; label?: string; say?: string }
  | { action: "type"; text: string; enter?: boolean; say?: string }
  | { action: "key"; keys: string; say?: string }
  | { action: "scroll"; direction: "up" | "down"; say?: string }
  | { action: "wait"; say?: string }
  | { action: "ask"; question: string; say?: string }
  | { action: "approve"; summary: string; then: RunnerAction; say?: string }
  | { action: "pay_handoff"; summary: string; say?: string }
  | { action: "done"; summary: string; say?: string }
  | { action: "fail"; summary: string; say?: string };

export const RUNNER_MAX_STEPS = 40;
export const RUNNER_TIMEOUT_MS = 10 * 60_000;

/** Words that mean money leaves the account: the agent must never click these. */
export const PAY_WORDS = /\b(pay|payment|checkout|buy now|place order|confirm order|complete purchase|proceed to pay|pay now|book now|confirm booking|subscribe|upgrade now)\b/i;
/** Words that need the owner's approval before the click (send/delete/post). */
export const APPROVAL_WORDS = /\b(send|delete|remove|post|publish|submit|confirm|save changes|discard|unsubscribe|cancel (order|booking|subscription|plan))\b/i;

export function actionNeedsApproval(a: RunnerAction): string | null {
  if (a.action === "approve") return a.summary;
  if (a.action === "click" && a.label && APPROVAL_WORDS.test(a.label) && !PAY_WORDS.test(a.label))
    return `Click “${a.label}”`;
  if (a.action === "key" && /^(Return|Enter)$/i.test(a.keys) && a.say && APPROVAL_WORDS.test(a.say))
    return a.say;
  return null;
}
export const isPayAction = (a: RunnerAction): boolean =>
  a.action === "pay_handoff" || (a.action === "click" && Boolean(a.label && PAY_WORDS.test(a.label)));

/** Parse the model's one JSON action. Tolerant of code fences / extra words. */
export function parseRunnerAction(raw: string): RunnerAction | null {
  const text = String(raw ?? "");
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let j: Record<string, unknown>;
  try { j = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>; } catch { return null; }
  const say = typeof j.say === "string" ? j.say.slice(0, 200) : undefined;
  const num = (v: unknown, max: number) => Math.max(0, Math.min(max, Math.round(Number(v) || 0)));
  switch (String(j.action ?? "")) {
    case "open": {
      const url = String(j.url ?? "").trim();
      if (!url) return null;
      return { action: "open", url: /^https?:\/\//i.test(url) ? url : `https://${url}`, say };
    }
    case "click": return { action: "click", x: num(j.x, 1280), y: num(j.y, 800), label: typeof j.label === "string" ? j.label.slice(0, 80) : undefined, say };
    case "type": return { action: "type", text: String(j.text ?? "").slice(0, 2000), enter: Boolean(j.enter), say };
    case "key": {
      const keys = String(j.keys ?? "").slice(0, 60);
      return /^[A-Za-z0-9_+ -]+$/.test(keys) ? { action: "key", keys, say } : null;
    }
    case "scroll": return { action: "scroll", direction: j.direction === "up" ? "up" : "down", say };
    case "wait": return { action: "wait", say };
    case "ask": return { action: "ask", question: String(j.question ?? "I need one detail from you to continue.").slice(0, 500), say };
    case "approve": {
      const then = parseRunnerAction(JSON.stringify(j.then ?? {}));
      if (!then || then.action === "approve") return null;
      return { action: "approve", summary: String(j.summary ?? "Do this step").slice(0, 500), then, say };
    }
    case "pay_handoff": return { action: "pay_handoff", summary: String(j.summary ?? "Everything is ready.").slice(0, 1000), say };
    case "done": return { action: "done", summary: String(j.summary ?? "Done.").slice(0, 4000), say };
    case "fail": return { action: "fail", summary: String(j.summary ?? "I could not finish this.").slice(0, 1000), say };
    default: return null;
  }
}

/** Stable identity of an action for the repeat guard (coords rounded to a grid). */
export function actionKey(a: RunnerAction): string {
  switch (a.action) {
    case "click": return `click:${Math.round(a.x / 24)}:${Math.round(a.y / 24)}:${(a.label ?? "").toLowerCase()}`;
    case "type": return `type:${a.text.slice(0, 60)}:${a.enter ? 1 : 0}`;
    case "open": return `open:${a.url}`;
    case "key": return `key:${a.keys}`;
    case "scroll": return `scroll:${a.direction}`;
    default: return a.action;
  }
}

/** Cheap screenshot fingerprint (sampled) — identical screens = no progress. */
export function screenHash(b64: string): string {
  const s = String(b64 ?? "");
  let h = s.length;
  for (let i = 0; i < s.length; i += 4096) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return `${s.length}:${h.toString(36)}`;
}
/** A near-empty PNG is a black/blank screen, not a real page. */
export const looksBlackScreen = (bytes: number): boolean => bytes > 0 && bytes < 6_000;

export type RunnerPage = {
  url: string; title: string; text: string;
  elements: Array<{ tag: string; type: string; label: string; x: number; y: number }>;
};

export function runnerSystemPrompt(task: string): string {
  return [
    "You are an agent driving a real Chrome browser on a cloud computer (1280x800 screen) for the owner.",
    `TASK: ${task}`,
    "Each turn you get a screenshot and, when available, the page text with clickable elements and their screen coordinates.",
    "Reply with ONE JSON object only, no other text. Actions:",
    '{"action":"open","url":"https://…","say":"short English step line"}',
    '{"action":"click","x":640,"y":400,"label":"exact button text","say":"…"}',
    '{"action":"type","text":"…","enter":false,"say":"…"}  (types into the focused box; click the box first)',
    '{"action":"key","keys":"Return|Tab|Escape|ctrl+a","say":"…"}',
    '{"action":"scroll","direction":"down","say":"…"}',
    '{"action":"wait","say":"Waiting for the page…"}',
    '{"action":"ask","question":"one question for the owner"}  (login code, missing detail)',
    '{"action":"approve","summary":"Send the email to …","then":{ …the action… }}  (REQUIRED before send/delete/post/submit)',
    '{"action":"pay_handoff","summary":"what is selected, total price, what the owner must do"}  (REQUIRED at any payment/booking step: you NEVER pay, book or place an order yourself)',
    '{"action":"done","summary":"final result with concrete facts, names, numbers and links"}',
    '{"action":"fail","summary":"what blocked you and what you tried"}',
    "Rules: one action per turn. Use element coordinates from the page list when given. Never invent prices, names or results — only report what the screen shows. Never enter card/payment details. If a login is needed and you have no saved login, use ask. If the same screen repeats, try a different route instead of repeating the same click.",
  ].join("\n");
}

export function pagePrompt(page: RunnerPage | null, step: number, note: string): string {
  const lines = [`Step ${step}. ${note}`];
  if (page) {
    lines.push(`Page: ${page.title || "(no title)"} — ${page.url}`);
    if (page.elements.length)
      lines.push("Clickable elements (x,y on the 1280x800 screen; add the browser toolbar offset you see in the screenshot):\n" +
        page.elements.slice(0, 40).map((e) => `- [${e.tag}${e.type ? ":" + e.type : ""}] "${e.label}" at ${e.x},${e.y}`).join("\n"));
    if (page.text) lines.push(`Page text:\n${page.text.slice(0, 3500)}`);
  } else {
    lines.push("Page text is not available this turn; use the screenshot.");
  }
  lines.push("Reply with one JSON action only.");
  return lines.join("\n\n");
}

export type RunnerDeps = {
  /** Model call on the user's own key; image = screenshot base64 (png). */
  model: (system: string, prompt: string, imageB64: string | null) => Promise<string>;
  /** One postman /cloud call; returns parsed JSON, throws plain English. */
  cloud: (body: Record<string, unknown>) => Promise<Record<string, any>>;
  onStep: (line: string) => void;
  /** Approval card; resolves true only when the owner approves. */
  approve: (summary: string) => Promise<boolean>;
  /** Ask-the-owner card; resolves with their answer ("" = stopped). */
  ask: (question: string) => Promise<string>;
  cancelled: () => boolean;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

export type RunnerOutcome = {
  status: "done" | "stopped" | "failed" | "pay_handoff";
  summary: string;
  payUrl?: string;
  steps: number;
};

const stepLine = (a: RunnerAction): string => {
  if (a.say) return a.say;
  switch (a.action) {
    case "open": return `Opening ${a.url.replace(/^https?:\/\//, "").slice(0, 80)}…`;
    case "click": return a.label ? `Clicking “${a.label}”…` : "Clicking on the page…";
    case "type": return "Typing into the page…";
    case "key": return `Pressing ${a.keys}…`;
    case "scroll": return a.direction === "up" ? "Scrolling up…" : "Scrolling down…";
    case "wait": return "Waiting for the page…";
    default: return "Working…";
  }
};

/**
 * The loop. Wakes the cloud PC, then: screenshot + page read -> model action
 * -> approval/pay gates -> execute -> repeat. Every failure is a calm English
 * summary, never a technical error and never a fake success.
 */
export async function runBrowserTask(task: string, deps: RunnerDeps): Promise<RunnerOutcome> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = deps.now ?? Date.now;
  const t0 = now();
  const system = runnerSystemPrompt(task);
  let note = "The computer just woke up. Open the right site first.";
  let lastKey = "";
  let repeatCount = 0;
  let lastHash = "";
  let sameScreen = 0;
  let blackCount = 0;
  let badReplies = 0;
  let currentUrl = "";

  deps.onStep("Waking your cloud computer…");
  try {
    const wake = await deps.cloud({ action: "wake" });
    if (wake?.error) throw new Error(String(wake.error));
  } catch (e) {
    return { status: "failed", summary: e instanceof Error && e.message.length <= 160 ? e.message : "The cloud computer could not start. Please try again in a moment.", steps: 0 };
  }
  deps.onStep("Computer is on — you can watch it work in the panel.");

  for (let step = 1; step <= RUNNER_MAX_STEPS; step++) {
    if (deps.cancelled()) return { status: "stopped", summary: "Stopped before finishing.", steps: step };
    if (now() - t0 > RUNNER_TIMEOUT_MS)
      return { status: "failed", summary: "This is taking longer than 10 minutes, so I stopped here. The computer stays as it is — say “continue” and I will pick up from this screen.", steps: step };

    // Read the screen (screenshot for the model + the live panel, page text
    // when Chrome's DevTools answers). A failed read is retried once, then
    // the model works from whatever we have — never a hard crash.
    let image: string | null = null;
    let page: RunnerPage | null = null;
    // Ek hi observe call (screenshot JPEG + page parallel, Prince 1 Jan fast);
    // purana postman observe na jaane to purane 2-call raste par gir jao.
    let observed: Record<string, any> | null = null;
    try { observed = await deps.cloud({ action: "observe" }); } catch { observed = null; }
    if (!observed || (!observed.data && !observed.page)) {
      try {
        const s = await deps.cloud({ action: "screenshot" });
        if (s?.data) observed = { data: s.data, bytes: s.bytes, page: null };
      } catch { /* page text may still work */ }
      try {
        const p = await deps.cloud({ action: "page" });
        if (p?.ok) observed = { ...(observed ?? {}), page: p };
      } catch { /* vision-only turn */ }
    }
    if (observed?.data) {
      image = String(observed.data);
      if (looksBlackScreen(Number(observed.bytes) || image.length)) {
        blackCount++;
        await deps.cloud({ action: "view", op: "wake" }).catch(() => {});
        if (blackCount >= 3)
          return { status: "failed", summary: "The computer screen stayed black, so I stopped instead of clicking blindly. Wake the computer from the panel and say “continue”.", steps: step };
        note = "The screen looked black; I woke the display. Look again before acting.";
        await sleep(800);
        continue;
      }
      blackCount = 0;
      const h = screenHash(image);
      sameScreen = h === lastHash ? sameScreen + 1 : 0;
      lastHash = h;
    }
    const p = observed?.page;
    if (p?.ok) {
      page = { url: String(p.url ?? ""), title: String(p.title ?? ""), text: String(p.text ?? ""), elements: Array.isArray(p.elements) ? p.elements : [] };
      if (page.url) currentUrl = page.url;
    }
    if (sameScreen >= 3)
      note = "The screen has not changed for 3 steps. Do something different: scroll, open another page, or finish with what you have. Do not repeat the same click.";

    let raw = "";
    try {
      raw = await deps.model(system, pagePrompt(page, step, note), image);
    } catch (e) {
      return { status: "failed", summary: e instanceof Error && e.message.length <= 200 ? e.message : "The AI model could not answer. Please try again.", steps: step };
    }
    const action = parseRunnerAction(raw);
    if (!action) {
      badReplies++;
      if (badReplies >= 3)
        return { status: "failed", summary: "The model did not give a clear next step, so I stopped here instead of guessing. Say “continue” to try again.", steps: step };
      note = "Your last reply was not one JSON action. Reply with exactly one JSON object.";
      continue;
    }
    badReplies = 0;

    // Repeat guard: same action 3 times in a row = stuck loop.
    const key = actionKey(action);
    repeatCount = key === lastKey ? repeatCount + 1 : 0;
    lastKey = key;
    if (repeatCount >= 2 && action.action !== "wait") {
      note = "You already tried that exact step twice and the page did not change. Choose a different step now.";
      repeatCount = 0;
      lastKey = "";
      continue;
    }

    // Payment gate: never click pay/book/order. Hand over with selections made.
    if (isPayAction(action)) {
      const summary = action.action === "pay_handoff" ? action.summary : `Everything is selected and ready. The next step is payment (“${action.action === "click" ? action.label : ""}”), which only you can do.`;
      deps.onStep("Ready for payment — handing over to you. I never pay myself.");
      return { status: "pay_handoff", summary, payUrl: currentUrl || undefined, steps: step };
    }
    // Approval gate: send/delete/post/submit stops and asks first.
    const needs = actionNeedsApproval(action);
    let toRun: RunnerAction = action;
    if (needs) {
      deps.onStep(`Waiting for your approval: ${needs}`);
      const okay = await deps.approve(needs);
      if (!okay || deps.cancelled())
        return { status: "stopped", summary: `You declined this step (${needs}), so I stopped. Nothing was sent or changed.`, steps: step };
      deps.onStep("Approved — doing it now.");
      if (action.action === "approve") toRun = action.then;
      if (isPayAction(toRun))
        return { status: "pay_handoff", summary: "Everything is selected and ready. Payment is yours to finish — I never pay myself.", payUrl: currentUrl || undefined, steps: step };
    }
    if (toRun.action === "done") return { status: "done", summary: toRun.summary, steps: step };
    if (toRun.action === "fail") return { status: "failed", summary: toRun.summary, steps: step };
    if (toRun.action === "ask") {
      deps.onStep("I need one detail from you.");
      const answer = await deps.ask(toRun.question);
      if (!answer || deps.cancelled()) return { status: "stopped", summary: "Stopped while waiting for your answer.", steps: step };
      note = `The owner answered: ${answer.slice(0, 500)}`;
      continue;
    }

    deps.onStep(stepLine(toRun));
    try {
      switch (toRun.action) {
        case "open": {
          const r = await deps.cloud({ action: "open", url: toRun.url });
          if (r?.error) throw new Error(String(r.error));
          currentUrl = toRun.url;
          await sleep(1200);
          note = `Opened ${toRun.url}.`;
          break;
        }
        case "click":
          await deps.cloud({ action: "click", x: toRun.x, y: toRun.y });
          await sleep(600);
          note = `Clicked ${toRun.label ? `“${toRun.label}”` : "on the page"}.`;
          break;
        case "type":
          await deps.cloud({ action: "type", text: toRun.text, enter: Boolean(toRun.enter) });
          await sleep(toRun.enter ? 900 : 300);
          note = "Typed into the page.";
          break;
        case "key":
          await deps.cloud({ action: "key", keys: toRun.keys });
          await sleep(500);
          note = `Pressed ${toRun.keys}.`;
          break;
        case "scroll":
          await deps.cloud({ action: "scroll", direction: toRun.direction });
          await sleep(400);
          note = "Scrolled.";
          break;
        case "wait":
          await sleep(1500);
          note = "Waited for the page.";
          break;
        default:
          note = "Continuing.";
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : "";
      if (/not set up|paid plan|hours for this period/i.test(msg))
        return { status: "failed", summary: msg.slice(0, 200), steps: step };
      note = "That step did not go through. Look at the screen and try another way.";
      await sleep(1000);
    }
  }
  return { status: "failed", summary: `I reached the ${RUNNER_MAX_STEPS}-step limit for one task and stopped here. Say “continue” and I will carry on from this screen.`, steps: RUNNER_MAX_STEPS };
}

/** Final chat message for a runner outcome (Open & pay handoff included). */
export function runnerFinalText(out: RunnerOutcome): string {
  if (out.status === "pay_handoff") {
    const link = out.payUrl && /^https?:\/\//.test(out.payUrl) ? `\n\n[Open & pay](${out.payUrl})` : "";
    return `🛒 ${out.summary}\n\nYour selections are ready on the page. Open it, check everything, and pay yourself — I never pay.${link}`;
  }
  if (out.status === "done") return `✅ ${out.summary}`;
  if (out.status === "stopped") return `■ ${out.summary}`;
  return `⚠️ ${out.summary}`;
}
