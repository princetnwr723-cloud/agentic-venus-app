// Prince (31 Dec night): "agent har kaam me approve maangta hai, esa nahi
// hona chaahie — normal aur harness wala sirf important kaam me maangega,
// like payment etc. Normal email check ya PC par command se kaam me nahi
// maangega."
//
// So a write tool runs at once unless it is IMPORTANT: money/payment,
// sending or posting to other people, deleting, pushing/deploying,
// inviting people, joining a call speaking for the owner, or a risky
// terminal command (delete/install/network/push/kill). Ordinary work —
// checking email, drafts, creating docs/sheets/events for the owner,
// labels, files, normal commands — never waits for approval.
// Injection-tainted runs (force) still ask for every write, unchanged.

const IMPORTANT_NAME =
  /(^|[._])(send|send_many|reply|post|post_video|publish|dm|comment|pay|payment|checkout|purchase|charge|refund|transfer|delete|remove|trash|erase|cancel|push|deploy|merge|invite|join|forget|install|order_update)($|[._])/i;

const IMPORTANT_SLUG =
  /(^|_)(SEND|REPLY|POST|PUBLISH|DELETE|REMOVE|TRASH|ERASE|PAY|PAYMENT|CHARGE|REFUND|TRANSFER|INVITE|COMMENT|CREATE_MESSAGE|SEND_MESSAGE|PUSH|DEPLOY|MERGE|CANCEL)($|_)/;

/** A terminal command that is important enough to ask about. */
export function importantCommand(command: unknown): boolean {
  const c = String(command ?? "").toLowerCase();
  return [
    /\bgit\s+(push|reset\s+--hard|clean\s+-[^\s]*f|branch\s+-D)\b/,
    /\b(npm|pnpm|yarn|bun|pip|pip3|uv|cargo|go|gem|composer|apt|apt-get|brew|winget|choco)\s+(install|add|update|upgrade|publish|remove|uninstall)\b/,
    /\b(curl|wget|invoke-webrequest|invoke-restmethod|ssh|scp|ftp|sftp)\b/,
    /\b(remove-item|rm|rmdir|del|erase|shred)\b/,
    /\b(format|diskpart|mkfs|shutdown|reboot|restart-computer|stop-computer)\b/,
    /\b(chmod|chown|icacls|takeown|set-executionpolicy)\b/,
    /\b(docker|kubectl|terraform|aws|gcloud|az)\b[^\n]*\b(delete|destroy|remove|deploy|apply|push)\b/,
    /\b(taskkill|kill|stop-process)\b/,
    /\breg\s+(delete|add)\b/,
    /\bnet\s+user\b.*\/add/,
  ].some((re) => re.test(c));
}

/**
 * Is this built-in tool call important enough to stop for approval?
 * `name` is like "gmail.send" / "terminal.run" / "calendar.create".
 */
export function importantTool(name: string, args: Record<string, unknown> = {}): boolean {
  if (name === "terminal.run") return importantCommand(args.command);
  // Creating an event for the owner alone is ordinary; inviting people
  // sends mail to them, so that asks.
  if (name === "calendar.create") return Boolean(String(args.invite ?? "").trim());
  if (name === "repo.write_file") return args.delete === true;
  if (name === "github.put_files" || name === "github.commit_files") return true; // pushes to GitHub
  if (name === "shop.order_update") return args.action === "approved" || args.action === "paid";
  if (name.startsWith("social.")) return name !== "social.finish" ? IMPORTANT_NAME.test(name) : true;
  return IMPORTANT_NAME.test(name);
}

/** Same question for a Composio tool slug, e.g. GMAIL_SEND_EMAIL. */
export function importantComposioTool(slug: string, args: Record<string, unknown> = {}): boolean {
  const s = String(slug ?? "").toUpperCase();
  if (IMPORTANT_SLUG.test(s)) return true;
  // Creating a calendar event with attendees invites other people.
  const attendees = args.attendees ?? args.invitees ?? args.guests;
  if (/CREATE.*EVENT|EVENT.*CREATE/.test(s) && Array.isArray(attendees) && attendees.length > 0) return true;
  return false;
}
