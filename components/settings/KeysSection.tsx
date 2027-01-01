"use client";
// Settings → API keys: the AI providers (and the cloud computer key). Same behaviour as before, new look.
import { useState } from "react";
import { Bot, ChevronRight, ExternalLink, KeyRound, Monitor, Pencil, Plug, Plus, Sparkles, Trash2 } from "lucide-react";
import { PROVIDERS, type ProviderId } from "@/lib/providers";
import { useKeys } from "@/lib/keys-context";
import { useAccess } from "@/lib/billing-client";
import { isOwnE2bKey } from "@/lib/e2b-key";
import VaultHealth from "@/components/dashboard/VaultHealth";
import Link from "next/link";
import ChatGptSignIn from "@/components/dashboard/ChatGptSignIn";
import ClaudeConnect from "@/components/dashboard/ClaudeConnect";
import PlanConnect from "@/components/dashboard/PlanConnect";
import LocalAgentsLink from "@/components/dashboard/LocalAgentsLink";
import { Card } from "@/components/settings/ui";
import { friendlyErrorText } from "@/lib/friendly-error";
import { validateCustomProviderInput, type CustomProvider } from "@/lib/custom-provider-core.mjs";
import { setModelPref } from "@/lib/model-pref";
import type { ProviderId as AnyProviderId } from "@/lib/providers";

function mask(key?: string | null) {
  if (!key) return null;
  if (key.startsWith("vault:")) {
    const hint = key.split("#")[1];
    return hint ? `••••${hint}` : "••••";
  }
  return key.length <= 6 ? "••••" : `••••${key.slice(-4)}`;
}

const inputCls = "min-w-0 flex-1 rounded-xl border border-line bg-bg px-3.5 py-2.5 text-sm text-ink placeholder:text-faint focus:border-gold focus:outline-none";
const saveCls = "rounded-xl bg-accent px-4 py-2.5 text-sm font-medium text-white shadow-[0_4px_14px_rgba(91,76,245,0.3)] hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50";

export default function KeysSection() {
  const { apiKeys, customProviders, saveProviderKey, saveCustomProvider, deleteCustomProvider, savedE2bKey, saveE2bKey, syncError } = useKeys();
  const access = useAccess();
  const [e2bDraft, setE2bDraft] = useState("");
  const [drafts, setDrafts] = useState<Partial<Record<ProviderId, string>>>({});
  const [savedFlash, setSavedFlash] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  // "Add custom": null = form closed, "new" = adding, otherwise the id being edited.
  const [customForm, setCustomForm] = useState<null | "new" | string>(null);
  const [customDraft, setCustomDraft] = useState({ name: "", baseUrl: "", apiKey: "", model: "" });
  const [customError, setCustomError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  const flash = (id: string) => { setSavedFlash(id); setTimeout(() => setSavedFlash((v) => (v === id ? null : v)), 1500); };

  async function handleSaveProvider(id: ProviderId) {
    const value = (drafts[id] ?? "").trim();
    if (!value || saving) return;
    setError(null); setSaving(id);
    try { await saveProviderKey(id, value); setDrafts((d) => ({ ...d, [id]: "" })); flash(id); }
    catch (e) {
      const text = friendlyErrorText(e, "Could not save the key.");
      if (!text.includes("could not sync to your other devices")) setError(text);
    }
    finally { setSaving(null); }
  }
  async function handleSaveE2b() {
    const value = e2bDraft.trim();
    if (!value || saving) return;
    setError(null); setSaving("e2b");
    try { await saveE2bKey(value); setE2bDraft(""); flash("e2b"); }
    catch (e) {
      const text = friendlyErrorText(e, "Could not save the key.");
      if (!text.includes("could not sync to your other devices")) setError(text);
    }
    finally { setSaving(null); }
  }

  function openCustomForm(existing?: CustomProvider) {
    setCustomError(null);
    setConfirmDelete(null);
    setCustomDraft(existing
      ? { name: existing.name, baseUrl: existing.baseUrl, apiKey: "", model: existing.model }
      : { name: "", baseUrl: "", apiKey: "", model: "" });
    setCustomForm(existing ? existing.id : "new");
  }

  async function handleSaveCustom() {
    if (saving) return;
    const existing = customForm && customForm !== "new"
      ? customProviders.find((c) => c.id === customForm)
      : undefined;
    const checked = validateCustomProviderInput(customDraft, { keepKey: existing?.apiKey ?? "" });
    if (!checked.ok) { setCustomError(checked.error); return; }
    setCustomError(null); setSaving("custom");
    try {
      const saved = await saveCustomProvider(customDraft, existing?.id);
      // A newly added provider is the one the person wants to use: new chats
      // start on it (existing chats keep their model until changed there).
      if (!existing) setModelPref(saved.providerId as AnyProviderId, saved.model);
      setCustomForm(null);
      flash(`custom:${saved.id}`);
    } catch (e) {
      const text = friendlyErrorText(e, "Could not save this provider.");
      if (text.includes("could not sync to your other devices")) {
        // Saved and usable on this device; the banner above says the rest.
        setCustomForm(null);
      } else setCustomError(text);
    } finally { setSaving(null); }
  }

  async function handleDeleteCustom(c: CustomProvider) {
    if (saving) return;
    if (confirmDelete !== c.id) { setConfirmDelete(c.id); return; }
    setConfirmDelete(null); setSaving(`delete:${c.id}`); setError(null);
    try { await deleteCustomProvider(c.id); if (customForm === c.id) setCustomForm(null); }
    catch (e) {
      const text = friendlyErrorText(e, "Could not remove this provider.");
      if (!text.includes("could not sync to your other devices")) setError(text);
    } finally { setSaving(null); }
  }

  const customCard = (c: CustomProvider) => (
    <Card key={c.id} className="!p-4">
      <div className="flex items-start gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-bg text-gold"><Plug size={18} /></span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13.5px] font-medium text-ink">{c.name}</span>
          <span className="block truncate text-xs text-muted">{c.model} · {c.baseUrl.replace(/^https?:\/\//, "")}</span>
          <span className="mt-0.5 block text-xs text-avatar-teal">
            {savedFlash === `custom:${c.id}` ? "Saved — pick it from the model list in any chat." : `Connected · ••••${c.apiKey.slice(-4)}`}
          </span>
        </span>
        <span className="flex shrink-0 gap-1.5">
          <button type="button" onClick={() => openCustomForm(c)} aria-label={`Edit ${c.name}`}
            className="press flex items-center gap-1.5 rounded-xl border border-line bg-bg px-3 py-2 text-[13px] text-ink hover:border-gold/40">
            <Pencil size={13} /> Edit
          </button>
          <button type="button" onClick={() => handleDeleteCustom(c)} disabled={saving === `delete:${c.id}`}
            aria-label={confirmDelete === c.id ? `Tap again to delete ${c.name}` : `Delete ${c.name}`}
            className={`press flex items-center gap-1.5 rounded-xl border px-3 py-2 text-[13px] disabled:opacity-50 ${confirmDelete === c.id ? "border-red-500/60 bg-red-950/40 text-red-300" : "border-line bg-bg text-muted hover:border-red-500/40 hover:text-red-300"}`}>
            <Trash2 size={13} /> {saving === `delete:${c.id}` ? "Deleting…" : confirmDelete === c.id ? "Tap again to delete" : "Delete"}
          </button>
        </span>
      </div>
    </Card>
  );

  const customFormCard = (
    <Card className="!p-4">
      <div className="mb-1 flex items-center gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-bg text-gold"><Plug size={18} /></span>
        <h3 className="text-[13.5px] font-medium text-ink">{customForm === "new" ? "Add custom provider" : "Edit custom provider"}</h3>
      </div>
      <p className="mb-3 text-xs leading-relaxed text-muted">
        Any OpenAI-compatible provider works — for example a credits gateway. If the URL has no /v1 at the end, we add it.
        Save and it works right away, no test step. The key is saved sealed on this device and in Firebase, so it opens on your other devices too.
      </p>
      <div className="space-y-3">
        <label className="block">
          <span className="mb-1 block text-[13px] font-medium text-ink">Name</span>
          <input value={customDraft.name} onChange={(e) => setCustomDraft((d) => ({ ...d, name: e.target.value }))}
            placeholder="For example: Hostinger" aria-label="Custom provider name" autoComplete="off" className={`${inputCls} w-full`} />
        </label>
        <label className="block">
          <span className="mb-1 block text-[13px] font-medium text-ink">Provider URL</span>
          <input value={customDraft.baseUrl} onChange={(e) => setCustomDraft((d) => ({ ...d, baseUrl: e.target.value }))}
            placeholder="https://api.example.com/v1" aria-label="Provider URL" autoComplete="off" autoCapitalize="off" spellCheck={false} className={`${inputCls} w-full`} />
        </label>
        <label className="block">
          <span className="mb-1 block text-[13px] font-medium text-ink">API key</span>
          <input type="password" value={customDraft.apiKey} onChange={(e) => setCustomDraft((d) => ({ ...d, apiKey: e.target.value }))}
            placeholder={customForm !== "new" ? "Leave blank to keep the saved key" : "Paste your API key"}
            aria-label="Custom provider API key" autoComplete="off" className={`${inputCls} w-full`} />
        </label>
        <label className="block">
          <span className="mb-1 block text-[13px] font-medium text-ink">Model id</span>
          <input value={customDraft.model} onChange={(e) => setCustomDraft((d) => ({ ...d, model: e.target.value }))}
            placeholder="For example: gpt-4o-mini" aria-label="Model id" autoComplete="off" autoCapitalize="off" spellCheck={false} className={`${inputCls} w-full`} />
        </label>
      </div>
      {customError && <p role="alert" className="mt-3 rounded-2xl border border-red-900/50 bg-red-950/40 px-4 py-2.5 text-sm text-red-300">{customError}</p>}
      <div className="mt-4 flex gap-2">
        <button type="button" onClick={handleSaveCustom} disabled={saving === "custom"} className={saveCls}>
          {saving === "custom" ? "Saving…" : customForm === "new" ? "Save provider" : "Save changes"}
        </button>
        <button type="button" onClick={() => { setCustomForm(null); setCustomError(null); }}
          className="press rounded-xl border border-line bg-bg px-4 py-2.5 text-sm text-ink hover:border-gold/40">Cancel</button>
      </div>
    </Card>
  );

  const managed = access?.access === "paid";
  const hasOwnE2b = Boolean(savedE2bKey) && (savedE2bKey!.startsWith("vault:") || isOwnE2bKey(savedE2bKey));
  const others = PROVIDERS.filter((p) => p.id !== "chatgpt" && p.id !== "anthropic" && p.id !== "openai");
  const openai = PROVIDERS.find((p) => p.id === "openai");
  const [pane, setPane] = useState<"claude" | "chatgpt" | "api" | "computer">("claude");

  const keyCard = (p: (typeof PROVIDERS)[number]) => (
    <Card key={p.id} className="!p-4">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-[13.5px] font-medium text-ink">{p.id === "openai" ? "OpenAI API key (ChatGPT / GPT models)" : p.label}</span>
        <a href={p.keysUrl} target="_blank" rel="noreferrer" className="shrink-0 text-faint hover:text-ink" title="Get a key" aria-label={`Get a ${p.label} key`}><ExternalLink size={14} /></a>
      </div>
      {apiKeys[p.id] && <p className="mb-2 text-xs text-avatar-teal">Connected · {mask(apiKeys[p.id])}</p>}
      <div className="flex gap-2">
        <input
          type="password"
          placeholder={apiKeys[p.id] ? "Paste a new key to replace it" : p.placeholder}
          value={drafts[p.id] ?? ""}
          onChange={(e) => setDrafts((d) => ({ ...d, [p.id]: e.target.value }))}
          aria-label={`${p.label} API key`}
          className={inputCls}
        />
        <button onClick={() => handleSaveProvider(p.id)} disabled={saving === p.id || !(drafts[p.id] ?? "").trim()} className={saveCls}>{saving === p.id ? "Saving…" : savedFlash === p.id ? "Saved" : "Save"}</button>
      </div>
      {!(drafts[p.id] ?? "").trim() && !apiKeys[p.id] && <p className="mt-2 text-xs text-faint">Paste your key and tap Save — it works right away, no test needed.</p>}
    </Card>
  );

  const items: Array<{ id: typeof pane; name: string; sub: string; on: boolean; icon: React.ReactNode }> = [
    { id: "claude", name: "Claude", sub: "Connect your Claude plan, or an API key", on: Boolean(apiKeys.anthropic || apiKeys.claudeplan), icon: <Sparkles size={18} /> },
    { id: "chatgpt", name: "ChatGPT / Codex", sub: "Connect your ChatGPT plan, sign in, or a key", on: Boolean(apiKeys.chatgpt || apiKeys.openai || apiKeys.chatgptplan), icon: <Bot size={18} /> },
    { id: "api", name: "API providers", sub: customProviders.length
        ? `${others.filter((p) => apiKeys[p.id]).length + customProviders.length} connected · ${customProviders.length} custom`
        : `${others.filter((p) => apiKeys[p.id]).length} of ${others.length} connected`,
      on: others.some((p) => apiKeys[p.id]) || customProviders.length > 0, icon: <KeyRound size={18} /> },
    { id: "computer", name: "Cloud computer", sub: managed ? "Included in your plan" : "E2B key", on: managed || hasOwnE2b, icon: <Monitor size={18} /> },
  ];
  const connected = PROVIDERS.filter((p) => apiKeys[p.id]).length + customProviders.length;

  return (
    <div>
      <p className="mb-4 max-w-2xl text-sm leading-relaxed text-muted">
        Connect the AI plan you already pay for, or add an API key — change it here any time. Your key is saved sealed (encrypted) on this device and in Firebase, so signing in with the same profile on any phone or computer opens it automatically — you never type it again. It is never stored in plain text. Save a key and chat right away — no test step, the AI runs on your own key.{" "}
        <Link href="/connectors" className="font-medium text-gold hover:underline">Connect tools like Gmail and Calendar →</Link>
      </p>
      {connected === 0 && <p className="mb-4 rounded-2xl border border-gold/40 bg-goldSoft px-4 py-3 text-sm text-ink">No provider connected yet. Sign in or paste one key to start.</p>}
      <VaultHealth />
      {syncError && (
        <p role="alert" className="mb-3 rounded-2xl border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-sm text-amber-200">
          {syncError}
        </p>
      )}
      {error && <p className="mb-3 rounded-2xl border border-red-900/50 bg-red-950/40 px-4 py-2.5 text-sm text-red-300">{error}</p>}

      <div className="grid gap-4 lg:grid-cols-[300px_minmax(0,1fr)]">
        <div className="flex gap-2 overflow-x-auto pb-1 [scrollbar-width:none] lg:flex-col lg:overflow-visible lg:pb-0" role="tablist" aria-label="Providers">
          {items.map((it) => (
            <button
              key={it.id}
              type="button"
              role="tab"
              aria-selected={pane === it.id}
              onClick={() => setPane(it.id)}
              className={`press flex shrink-0 items-center gap-3 rounded-3xl border p-3.5 text-left transition-colors lg:shrink ${pane === it.id ? "border-gold/60 bg-panel2 shadow-panel" : "border-line bg-panel hover:border-gold/40"}`}
            >
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-bg text-gold">{it.icon}</span>
              <span className="min-w-0 flex-1">
                <span className="block text-[13.5px] font-medium text-ink">{it.name}</span>
                <span className="flex items-center gap-1.5 text-xs text-muted"><span className={`h-1.5 w-1.5 rounded-full ${it.on ? "bg-avatar-teal shadow-[0_0_8px_rgba(63,201,174,0.7)]" : "bg-faint"}`} />{it.on ? "Connected" : "Not connected"} · {it.sub}</span>
              </span>
              <ChevronRight size={15} className="hidden shrink-0 text-muted lg:block" />
            </button>
          ))}
        </div>

        <div role="tabpanel" className="min-w-0">
          {pane === "claude" && (
            <div className="space-y-3">
              <Card className="!p-4">
                <h3 className="mb-1 text-[13.5px] font-medium text-ink">Connect AI plan</h3>
                <p className="mb-3 text-xs leading-relaxed text-muted">Your coworkers run on your Claude Pro/Max plan — no API key bill.</p>
                <PlanConnect engine="claude-plan" />
              </Card>
              <div>
                <h3 className="mb-2 text-[13.5px] font-medium text-ink">Claude API key (for chat)</h3>
                <ClaudeConnect />
              </div>
              <LocalAgentsLink />
            </div>
          )}
          {pane === "chatgpt" && (
            <div className="space-y-3">
              <Card className="!p-4">
                <h3 className="mb-1 text-[13.5px] font-medium text-ink">Connect AI plan</h3>
                <p className="mb-3 text-xs leading-relaxed text-muted">Your coworkers run on your ChatGPT Plus/Pro plan — no API key bill.</p>
                <PlanConnect engine="chatgpt-plan" />
              </Card>
              <ChatGptSignIn />
              {openai && keyCard(openai)}
            </div>
          )}
          {pane === "api" && (
            <div className="space-y-3">
              {others.map(keyCard)}
              {customProviders.map(customCard)}
              {customForm ? customFormCard : (
                <button type="button" onClick={() => openCustomForm()}
                  className="press flex w-full items-center gap-3 rounded-3xl border border-dashed border-line bg-panel p-4 text-left transition-colors hover:border-gold/50">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-bg text-gold"><Plus size={18} /></span>
                  <span className="min-w-0">
                    <span className="block text-[13.5px] font-medium text-ink">Add custom</span>
                    <span className="block text-xs text-muted">Your own provider URL, API key and model — any OpenAI-compatible endpoint.</span>
                  </span>
                </button>
              )}
            </div>
          )}
          {pane === "computer" && (
            managed ? (
              <Card><p className="text-sm leading-relaxed text-muted">Included in your plan. Every chat and every agent tool gets its browser automatically — no key to add.</p></Card>
            ) : (
              <Card>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="text-[13.5px] font-medium text-ink">E2B API key (cloud computer)</span>
                  <div className="flex items-center gap-2">
                    {hasOwnE2b && <span className="text-xs text-avatar-teal">Connected · {mask(savedE2bKey)}</span>}
                    <a href="https://e2b.dev/dashboard?tab=keys" target="_blank" rel="noreferrer" className="text-faint hover:text-ink" title="Get a key" aria-label="Get an E2B key"><ExternalLink size={14} /></a>
                  </div>
                </div>
                <div className="flex gap-2">
                  <input type="password" placeholder={hasOwnE2b ? "Paste a new key to replace it" : "e2b_..."} value={e2bDraft} onChange={(e) => setE2bDraft(e.target.value)} aria-label="E2B API key" className={inputCls} />
                  <button onClick={handleSaveE2b} disabled={saving === "e2b" || !e2bDraft.trim()} className={saveCls}>{saving === "e2b" ? "Saving…" : savedFlash === "e2b" ? "Saved" : "Save"}</button>
                </div>
                <p className="mt-2.5 text-xs leading-relaxed text-faint">Optional: your own E2B key runs the cloud computer on your own E2B account. Every AgenticVenus plan or trial includes the cloud computer, no key needed.</p>
              </Card>
            )
          )}
        </div>
      </div>
    </div>
  );
}
