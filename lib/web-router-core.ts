// One web door, several engines behind it (Prince, 31 Dec 2026).
//
// The model never sees Blood Browser's own tool list. It keeps the same
// small doors it already knows — web.search / web.read for public pages,
// browser.run for login/click/payment work, Composio for connected apps,
// Venus Harness for the local PC — and this router decides which engine
// actually runs behind the door. That is what stops 2,500 connected tools
// plus a new browser from confusing the agent.
//
// Pure logic only: no imports, no I/O. Tested in
// scripts/tests/blood-browser-31dec.test.mjs.

export type WebEngine = "blood" | "cloud" | "composio" | "harness" | "none";

export type RouteDecision = {
  engine: WebEngine;
  /** The one door the model should use for this engine. */
  door: string;
  why: string;
};

const has = (t: string, re: RegExp) => re.test(t);

// Connected-app work: the owner's own mailbox/calendar/docs/CRM/social.
// Checked before public research so "check my email" never opens a browser.
const CONNECTED =
  /\b(my|meri|mera|inbox|email|e-?mail|gmail|outlook|calendar|meeting invite|sheet|spreadsheet|doc|drive|notion|slack|hubspot|crm|salesforce|whatsapp message|telegram message)\b/i;
const CONNECTED_ACTION =
  /\b(check|read|search|find|list|send|reply|draft|create|update|schedule|book a meeting|invite|post|message|dekho|check karo|bhejo)\b/i;

// Work that needs a real, signed-in, clickable browser. Blood Browser is a
// public-page reader; it must never be sent to login/checkout/payment work.
const CLOUD_ONLY =
  /\b(log ?in|sign ?in|password|otp|captcha|checkout|pay|payment|buy|purchase|place (the )?order|book (it|this|the|a|my|kar|karo|kar do)|reserve|fill (the |this )?form|submit|upload|download (the|this|a) file|my account|order status|track (my|the) order|add to cart|order kar|kharid|payment kar)\b/i;

// Local PC / project work belongs to Venus Harness, and only when the user
// chose Harness in the chat box (Prince's rule, 31 Dec).
const LOCAL =
  /\b(local folder|my folder|this folder|project folder|repo|codebase|login bug|fix (the|this) bug|run (the )?tests?|build (the|this) (app|project)|mere folder|folder me|pc par|whole pc)\b/i;

// Public research: facts, prices, comparisons, lists, page reading.
const PUBLIC_RESEARCH =
  /\b(research|compare|comparison|price|prices|rating|ratings|review|reviews|news|latest|find|search|list|top \d+|best|cheapest|hotel|hotels|product|products|website|web ?site|page|article|docs|documentation|leads?|competitors?|market|dhundo|khojo|batao|compare karo)\b/i;

const SIMPLE = /^(hi|hello|hey|thanks|thank you|ok|okay|bye|good (morning|night|evening))[\s!.]*$/i;

/**
 * Which engine should run this task? Order matters: local and connected
 * work first, then anything needing a signed-in browser, then public
 * research through the fast reader.
 */
export function routeWebTask(task: string, opts: { harnessChosen?: boolean } = {}): RouteDecision {
  const t = String(task ?? "").trim();
  if (!t || SIMPLE.test(t)) return { engine: "none", door: "chat", why: "simple chat needs no tool" };

  if (opts.harnessChosen || LOCAL.test(t)) {
    return { engine: "harness", door: "venus-harness", why: "local folder / PC work runs in Venus Harness, chosen in the chat box" };
  }
  if (CONNECTED.test(t) && CONNECTED_ACTION.test(t) && !PUBLIC_RESEARCH.test(t.replace(/\b(email|calendar|sheet|doc)\b/gi, ""))) {
    return { engine: "composio", door: "composio.search → composio.run", why: "the owner's connected app does this; never open its website" };
  }
  // "Compare hotels" is research; "book the cheapest" is cloud work. A
  // research verb with no payment/login verb stays on the fast reader.
  const researchFirst = /\b(compare|research|find|search|list|check prices?|price check|best|cheapest|top \d+)\b/i.test(t)
    && !/\b(log ?in|sign ?in|pay|payment|checkout|buy|purchase|place (the )?order|book (it|this|the cheapest|now))\b/i.test(t);
  if (CLOUD_ONLY.test(t) && !researchFirst) {
    return { engine: "cloud", door: "browser.run", why: "login, click, form or payment work needs the real cloud browser" };
  }
  if (PUBLIC_RESEARCH.test(t) || /https?:\/\//i.test(t)) {
    return { engine: "blood", door: "web.search → web.read", why: "public pages: fast reader first, cloud browser only if blocked" };
  }
  return { engine: "none", door: "chat", why: "no web, connected-app or local work detected" };
}

/** Is the Blood Browser service configured and not kill-switched off? */
export function bloodConfig(env: Record<string, string | undefined>): { enabled: boolean; url: string; hasToken: boolean; reason: string } {
  const off = /^(0|false|off|no)$/i.test(String(env.BLOOD_BROWSER_ENABLED ?? "").trim());
  if (off) return { enabled: false, url: "", hasToken: false, reason: "kill switch off (BLOOD_BROWSER_ENABLED=false)" };
  const raw = String(env.BLOOD_BROWSER_URL ?? "").trim().replace(/\/+$/, "");
  if (!raw) return { enabled: false, url: "", hasToken: false, reason: "BLOOD_BROWSER_URL is not set; the old reader and cloud browser keep working" };
  let u: URL;
  try { u = new URL(raw); } catch { return { enabled: false, url: "", hasToken: false, reason: "BLOOD_BROWSER_URL is not a valid URL" }; }
  if (!/^https?:$/.test(u.protocol)) return { enabled: false, url: "", hasToken: false, reason: "BLOOD_BROWSER_URL must be http(s)" };
  if (u.username || u.password) return { enabled: false, url: "", hasToken: false, reason: "put the token in BLOOD_BROWSER_TOKEN, never inside the URL" };
  return { enabled: true, url: u.toString().replace(/\/+$/, ""), hasToken: Boolean(String(env.BLOOD_BROWSER_TOKEN ?? "").trim()), reason: "configured" };
}

/** Only public http(s) pages may go to Blood Browser. No private hosts, ever. */
export function isPublicPageUrl(raw: string): boolean {
  let u: URL;
  try { u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`); } catch { return false; }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password) return false;
  const h = u.hostname.toLowerCase();
  if (h === "localhost" || h.endsWith(".local") || h.endsWith(".internal") || h.startsWith("[")) return false;
  if (/^(127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(h)) return false;
  return true;
}

/**
 * Should a Blood result fall back to the old reader / cloud browser?
 * Blocked, login-walled, consent-walled, empty or error results must never
 * be presented as the page's real content.
 */
export function bloodNeedsFallback(input: { status?: number; text?: string; error?: string }): boolean {
  const status = Number(input.status ?? 0);
  if (status === 401 || status === 403 || status === 429 || status >= 500) return true;
  if (input.error) return true;
  const text = String(input.text ?? "").trim();
  if (text.length < 200) return true;
  return /\b(access denied|are you a robot|captcha|verify you are human|please enable javascript|sign in to continue|log in to continue|consent|cookie policy|blocked|unusual traffic)\b/i.test(text.slice(0, 1200));
}

/** One source-headed block per page, so every fact keeps its source link. */
export function formatBloodPage(url: string, markdown: string, maxChars = 4500): string {
  const body = String(markdown ?? "").replace(/\r\n/g, "\n").trim().slice(0, maxChars);
  return `SOURCE: ${url}\nREADER: Blood Browser (public page, JavaScript rendered)\n\n${body}`;
}
