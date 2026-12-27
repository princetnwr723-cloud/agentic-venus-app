"use client";
// MCP servers the owner adds (Streamable-HTTP URL + optional key). The key is
// sealed in the vault by the postman and never comes back to the app; the
// agent's tools from these servers run through the postman with approval.
import { useCallback, useEffect, useState } from "react";
import { postmanFetch } from "@/lib/postman-client";
import { friendlyErrorText } from "@/lib/friendly-error";

type Server = { name: string; url: string; hasAuth?: boolean };

export default function McpServers() {
  const [servers, setServers] = useState<Server[]>([]);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [auth, setAuth] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  const load = useCallback(async () => {
    try {
      const d = await (await postmanFetch("/mcp", { action: "list" })).json();
      if (Array.isArray(d?.servers)) setServers(d.servers);
    } catch { /* setup note shows on add */ }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const add = async () => {
    setBusy(true); setMsg("");
    try {
      const r = await postmanFetch("/mcp", { action: "add", name, url, auth });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || d?.error) throw new Error(d?.error || "Could not connect that MCP server.");
      setMsg(`Connected. ${Array.isArray(d.tools) ? d.tools.length : 0} tools are now available to your agent.`);
      setName(""); setUrl(""); setAuth("");
      await load();
    } catch (e) { setMsg(friendlyErrorText(e, "Could not connect that MCP server.")); }
    setBusy(false);
  };
  const remove = async (n: string) => {
    await postmanFetch("/mcp", { action: "remove", name: n }).catch(() => {});
    await load();
  };

  const input = "w-full rounded-xl border border-line bg-bg px-3 py-2 text-sm text-ink placeholder:text-faint focus:border-gold";
  return (
    <section className="mx-4 mb-6 rounded-2xl border border-line bg-panel p-4">
      <h3 className="text-sm font-semibold text-ink">MCP servers</h3>
      <p className="mt-1 text-[13px] leading-relaxed text-muted">
        Add an MCP server (https address) and its tools join your agent&apos;s tool list.
        Anything that changes something asks for your approval first.
      </p>
      {servers.length > 0 && (
        <ul className="mt-3 space-y-2">
          {servers.map((s) => (
            <li key={s.name} className="flex items-center gap-2 text-[13px]">
              <span className="w-28 shrink-0 truncate font-medium text-ink">{s.name}</span>
              <span className="min-w-0 flex-1 truncate text-muted">{s.url}</span>
              <button type="button" onClick={() => void remove(s.name)} className="shrink-0 rounded-lg border border-line px-2 py-1 text-muted hover:text-ink">Remove</button>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-3 space-y-2">
        <input className={input} placeholder="Name (e.g. my_crm)" value={name} onChange={(e) => setName(e.target.value)} />
        <input className={input} placeholder="https://…/mcp" value={url} onChange={(e) => setUrl(e.target.value)} inputMode="url" />
        <input className={input} placeholder="API key (only if the server needs one)" value={auth} onChange={(e) => setAuth(e.target.value)} type="password" autoComplete="off" />
        <button type="button" disabled={busy || !name.trim() || !url.trim()} onClick={() => void add()}
          className="rounded-xl bg-white px-4 py-2 text-sm font-medium text-bg hover:opacity-90 disabled:opacity-50">
          {busy ? "Connecting…" : "Connect MCP server"}
        </button>
        {msg && <p className="text-[13px] text-muted">{msg}</p>}
      </div>
    </section>
  );
}
