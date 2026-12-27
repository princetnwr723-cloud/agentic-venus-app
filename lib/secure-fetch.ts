import { isNativeShell } from "@/lib/app-home";
import { postmanUrl, supabaseAnonKey } from "@/lib/postman-client";

let installed = false;

/** A plan limit comes back as HTTP 402 "... limit reached on the Pro plan ..." (or the "Choose a plan" message). Tell the page so it can show the upgrade popup. */
function announceLimit(res: Response) {
  if (res.status !== 402) return;
  res
    .clone()
    .json()
    .then((j) => {
      const message = String(j?.error ?? "");
      if (/limit reached on the .+ plan|choose a plan to use|start your trial to run your agent/i.test(message)) {
        window.dispatchEvent(new CustomEvent("venus:limit", { detail: { message } }));
      }
    })
    .catch(() => undefined);
}

/**
 * App routing (Parts 1-3): in the bundled app there is no Next server, so
 * every /api/* call that has a real postman route is sent to the Supabase
 * postman instead (same body, same answer shape). Routes with no postman
 * twin (chat/browser/runner run in the app itself) pass through unchanged
 * and keep failing honestly if called. On the website nothing changes.
 */
const POSTMAN_ROUTES: Record<string, { path: string; action?: string }> = {
  "/api/tools": { path: "/tools" }, "/api/meetings": { path: "/meetings" },
  "/api/channels": { path: "/channels" }, "/api/composio": { path: "/composio" },
  "/api/mcp/connections": { path: "/mcp-connections" },
  "/api/mcp/oauth/authorize": { path: "/mcp-authorize" },
  "/api/mcp/oauth/register": { path: "/api/mcp/oauth/register" },
  "/api/mcp/oauth/token": { path: "/api/mcp/oauth/token" },
  "/api/mcp": { path: "/api/mcp" },
  "/api/sites": { path: "/sites" }, "/api/coworker-email": { path: "/coworker-email" },
  "/api/account": { path: "/account" }, "/api/marketplace": { path: "/marketplace" },
  "/api/media": { path: "/media" },
  "/api/voice/web": { path: "/voice" },
  "/api/watchers": { path: "/proactive" }, "/api/proactive": { path: "/proactive" },
  "/api/brief": { path: "/brief" },
  "/api/routines/manage": { path: "/routines" },
  "/api/routines/wake": { path: "/routines", action: "wake" },
  "/api/routines/hook": { path: "/routines/hook" },
  "/api/attachments": { path: "/attachments" },
  "/api/artifacts": { path: "/artifacts" },
  "/api/artifacts-public": { path: "/artifacts-public" },
  "/api/skills/fetch": { path: "/skills", action: "fetch" },
  "/api/skills/install": { path: "/skills", action: "install" },
  "/api/onboarding": { path: "/onboarding" },
  "/api/missions": { path: "/missions" },
  "/api/coworker": { path: "/coworker" },
  "/api/devices": { path: "/devices" },
  "/api/device/status": { path: "/device-status" },
  "/api/status": { path: "/status" },
  "/api/vault": { path: "/vault" },
  "/api/vault/health": { path: "/vault/health", action: "health" },
  "/api/profile": { path: "/profile" },
  "/api/identity": { path: "/identity" },
  "/api/orgs": { path: "/orgs" },
  "/api/plan-engine": { path: "/plan-engine" },
  "/api/chatgpt": { path: "/chatgpt" },
  "/api/link-wallet": { path: "/link-wallet" },
  "/api/channel-pay": { path: "/channel-pay" },
  "/api/vpassword": { path: "/vpassword" },
  "/api/computer-setup": { path: "/computer-setup" },
  "/api/repo": { path: "/repo" },
  "/api/fix": { path: "/fix" },
  "/api/fount": { path: "/fount" },
  "/api/tijori/owner": { path: "/tijori/owner" },
  "/api/tijori/complete": { path: "/tijori/complete" },
  "/api/vmaps": { path: "/vmaps" },
  "/api/site-data": { path: "/site-data" },
  "/api/site-public": { path: "/site-public" },
  "/api/site-track": { path: "/site-track" },
  "/api/web-push": { path: "/web-push" },
  "/api/agent": { path: "/agent" },
};

/** Every same-origin /api/* request automatically carries your Firebase ID token, so no call site needs changing. */
export function installSecureFetch(getToken: () => Promise<string | null>) {
  if (installed || typeof window === "undefined") return;
  installed = true;
  const orig = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    let isApi = false;
    let nextInit = init;
    try {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const u = new URL(url, window.location.origin);
      if (u.origin === window.location.origin && u.pathname.startsWith("/api/")) {
        isApi = true;
        const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
        if (!headers.has("Authorization")) {
          const t = await getToken();
          if (t) headers.set("Authorization", "Bearer " + t);
        }
        nextInit = { ...init, headers };
        const route = POSTMAN_ROUTES[u.pathname] ??
          (u.pathname.startsWith("/api/vmaps/tiles/") ? { path: u.pathname.replace("/api", "") } : undefined);
        const base = route && isNativeShell() ? postmanUrl() : "";
        if (route && base) {
          headers.set("apikey", supabaseAnonKey());
          if (!headers.has("Content-Type") && init?.body) headers.set("Content-Type", "application/json");
          let body = init?.body;
          if (route.action && typeof body === "string") {
            try {
              const parsed = JSON.parse(body || "{}") as Record<string, unknown>;
              if (!parsed.action) { parsed.action = route.action; body = JSON.stringify(parsed); }
            } catch { /* leave body as-is */ }
          } else if (route.action && !body && (init?.method ?? "GET") !== "GET") {
            body = JSON.stringify({ action: route.action });
            headers.set("Content-Type", "application/json");
          }
          const res = await orig(`${base}${route.path}${u.search}`, { ...init, headers, body });
          announceLimit(res);
          return res;
        }
      }
    } catch { /* fall through to the plain fetch */ }
    const res = await orig(input, nextInit);
    if (isApi) announceLimit(res);
    return res;
  };
}