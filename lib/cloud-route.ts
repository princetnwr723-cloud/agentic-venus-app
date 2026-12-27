// Pure route translation for the native app (tested without React/@ aliases).
/**
 * Native app (phone/PC): there is no /api server, so every cloud-PC call is
 * translated to the postman /cloud route (owner E2B key in Supabase secrets,
 * plan limits checked there). The user's own e2bKey is stripped — it never
 * leaves the device on this path. Web keeps the /api routes unchanged.
 * Pure + tested (scripts/tests/browser-runner.test.mjs).
 */
export function cloudBodyFor(url: string, body: Record<string, unknown>): Record<string, unknown> | null {
  const { apiKey: _a, e2bKey: _e, uid: _u, ...rest } = body;
  const action = typeof rest.action === "string" ? rest.action : "";
  switch (url) {
    case "/api/e2b/fs": return { ...rest, action: "fs", op: action || "list" };
    case "/api/e2b/tabs": return { ...rest, action: "tabs", op: action || "list" };
    case "/api/e2b/files": return { ...rest, action: "files", op: action || "list" };
    case "/api/e2b/shell": return { ...rest, action: "shell", op: action || "start" };
    case "/api/e2b/view":
      if (action === "input") return { ...rest, action: "input" };
      if (action === "wake") return { ...rest, action: "view", op: "wake" };
      return { ...rest, action: "view", op: "screenshot" };
    case "/api/e2b/warm": return { ...rest, action: "warm" };
    case "/api/e2b/backup": return { ...rest, action: "backup" };
    case "/api/e2b/screen": return { ...rest, action: "screen" };
    case "/api/e2b/create": return { ...rest, action: "wake" };
    case "/api/e2b/pause": return { ...rest, action: "pause" };
    case "/api/e2b/delete": return { ...rest, action: "kill" };
    case "/api/terminal": {
      const { chatId: _c, job, cwd, ...r } = rest;
      if (action === "check" || action === "stop") return { ...r, action: "shell", op: action, jobId: job };
      const command = typeof r.command === "string" && cwd ? `cd ${JSON.stringify(String(cwd))} 2>/dev/null; ${r.command}` : r.command;
      return { ...r, command, action: "shell", op: "start", waitMs: 8000 };
    }
    default: return null;
  }
}

