"use client";
// Settings home, modelled on the reference sheet Prince sent: big title, X circle,
// plan card with usage bar, then grouped rounded cards of icon + label + chevron rows.
// Every row opens a real existing section or page. Detail pages keep the old sections.
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  Activity, Archive, Bell, Bot, ChevronRight, CreditCard, Database, HelpCircle, Info, Keyboard,
  KeyRound, Layers, LayoutGrid, LogOut, Mic, Monitor, Paintbrush, Plug, Search,
  Download, Mail, RefreshCw, SlidersHorizontal, Smartphone, User, Wallet, X,
} from "lucide-react";
import AboutModal from "@/components/dashboard/AboutModal";
import KeysSection from "@/components/settings/KeysSection";
import CoworkerEmailCard from "@/components/dashboard/CoworkerEmailCard";
import { AccountSection, AppearanceSection, DownloadsSection, GeneralSection, PlansSection, ToolsSection, UsageSection } from "@/components/settings/sections";
import { ArchivedSection, NotificationsSection, ShortcutsSection, WalletSection, WorkspacesSection } from "@/components/settings/sections2";
import { AboutSection, BotsSection, ComputerUseSection, DataSection, GeneralExtras, NotificationsExtras, VoiceSection } from "@/components/settings/appubot-sections";
import { useAccess } from "@/lib/billing-client";
import { machineCostForSize, machineCostPerHourUsd, machineLabel, planById } from "@/lib/plans";
import type { Chat } from "@/lib/chats";
import { BUILD_LABEL, BUILD_VERSION } from "@/lib/build-version";

export type SettingsSection = "general" | "notifications" | "account" | "appearance" | "usage" | "plans" | "wallet" | "keys" | "workspaces" | "tools" | "shortcuts" | "downloads" | "archived" | "email" | "bots" | "voice" | "computer" | "connections" | "data" | "about";

const TITLES: Record<SettingsSection, string> = {
  general: "General", notifications: "Notifications", account: "Account", appearance: "Appearance",
  usage: "Usage", plans: "Plans", wallet: "Wallet", keys: "Secure credentials store",
  workspaces: "Workspaces", tools: "Skills & apps", shortcuts: "Keyboard shortcuts",
  downloads: "Devices", archived: "Archived", email: "Coworker email",
  bots: "Bots", voice: "Voice", computer: "Computer use", connections: "Connections", data: "Data", about: "About",
};

function fmtDate(ms?: number | null) {
  if (!ms) return null;
  return new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}
function fmtHours(sec: number) {
  const h = sec / 3600;
  return h >= 10 ? `${Math.round(h)}` : `${Math.round(h * 10) / 10}`;
}

const PlanCard = memo(function PlanCard({ onUpgrade }: { onUpgrade: () => void }) {
  const access = useAccess();
  const plan = planById(access?.plan ?? "free");
  const paid = access?.access === "paid";
  const pc = access?.pc;
  const pct = pc?.limitSeconds ? Math.min(100, Math.max(0, pc.pct)) : 0;
  const reset = fmtDate(access?.renewsAt ?? access?.windowEndsAt);
  const leftSec = pc?.limitSeconds ? Math.max(0, pc.limitSeconds - pc.usedSeconds) : null;
  return (
    <section aria-label="Your plan" className="rounded-[20px] bg-panel2 px-5 py-4">
      <div className="flex items-baseline justify-between gap-4">
        <h2 className="text-[16.5px] font-medium text-ink">{!access ? "Your plan" : access.owner ? "Owner · full access" : paid ? `${plan.name} plan` : "No plan yet"}</h2>
        <span className="shrink-0 text-[13.5px] text-muted">
          {!access ? "Loading…" : pc?.limitSeconds ? `${pct}% used` : "Your own E2B key"}
        </span>
      </div>
      <p className="mt-1 text-[13.5px] text-muted">
        {!access
          ? "Loading your plan…"
          : paid
            ? reset ? `${access?.cancelled ? "Ends" : "Renews"} on ${reset}` : "Cloud computer included"
            : "Cloud computer runs on your own E2B account"}
      </p>
      <div className="mt-4 h-[9px] overflow-hidden rounded-full bg-line/60" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Cloud computer time used">
        <div className="h-full rounded-full bg-[#0a84ff] transition-all" style={{ width: `${pct}%` }} />
      </div>

      <div className="mt-7 flex items-baseline justify-between gap-4">
        <h3 className="text-[16.5px] font-medium text-ink">Cloud computer</h3>
        <span className="shrink-0 text-[13.5px] text-muted">
          {pc?.limitSeconds && leftSec !== null
            ? `${pct}% used (${fmtHours(leftSec)} hours left)`
            : "Not metered by us"}
        </span>
      </div>
      <p className="mt-1 text-[13.5px] text-muted">
        {plan.cloudHours ? `${plan.cloudHours} hours every month, included` : "Bring your own AI plan or key — never metered by AgenticVenus"}
      </p>
      <p className="mt-1 text-[13.5px] text-muted">
        {access?.machineConfigured === false && plan.id !== "free"
          ? <>Machine: standard size for now — your plan includes {machineLabel(plan.id)}, but that bigger browser template is not set up on the server yet.</>
          : <>Machine: {access?.machine ? `${access.machine.vCpu} vCPU · ${access.machine.ramGiB} GB RAM` : machineLabel(plan.id)} · about ${(access?.machine ? machineCostForSize(access.machine) : machineCostPerHourUsd(plan.id)).toFixed(2)}/hour while awake, $0 while paused.
        {access?.owner ? " Owner account: no plan limit." : plan.id === "free" ? " Upgrade for a bigger, faster machine (Pro: 4 vCPU · 4 GB RAM)." : " A saved browser keeps its size; a bigger plan applies to the next new browser."}</>}
      </p>
      <div className="mt-4 h-[9px] overflow-hidden rounded-full bg-line/60" aria-hidden="true">
        <div className="h-full rounded-full bg-[#0a84ff]/70 transition-all" style={{ width: `${pct}%` }} />
      </div>

      <div className="mt-6 border-t border-line/70 pt-5">
        <button type="button" onClick={onUpgrade} className="press text-[14.5px] font-medium text-[#0a84ff] hover:underline">
          {plan.id === "max" ? "View plans" : "Upgrade"}
        </button>
      </div>
    </section>
  );
});


type UpdateState = { status?: string; version?: string | null; percent?: number | null; current?: string | null };
type UpdateBridge = {
  isDesktop?: boolean;
  updateState?: () => Promise<UpdateState>;
  checkUpdate?: () => Promise<UpdateState>;
  installUpdate?: () => Promise<{ ok?: boolean }>;
  onUpdateStatus?: (cb: (st: UpdateState) => void) => void;
};

/** Settings Update button (Prince 30 Dec): automatic update was not
 *  reaching him, so one tap checks, downloads and restarts into the
 *  new version. On phone/web it just shows the version honestly. */
const UpdateCard = memo(function UpdateCard() {
  const [st, setSt] = useState<UpdateState>({ status: "idle" });
  const bridge = () => (window as unknown as { venusDesktop?: UpdateBridge }).venusDesktop;
  useEffect(() => {
    const b = bridge();
    if (!b?.isDesktop) { setSt({ status: "web" }); return; }
    b.updateState?.().then((v) => v && setSt(v)).catch(() => {});
    b.onUpdateStatus?.((v) => v && setSt(v));
  }, []);
  const status = st.status ?? "idle";
  const busy = status === "checking" || status === "downloading";
  const line =
    status === "checking" ? "Checking for a new version…"
    : status === "downloading" ? `Downloading${st.version ? ` ${st.version}` : ""}${st.percent != null ? ` · ${st.percent}%` : ""}…`
    : status === "ready" ? `Version ${st.version ?? ""} is ready. Restart to update.`
    : status === "uptodate" ? "You are on the latest version."
    : status === "error" ? "Could not check right now. Check your internet and tap again."
    : status === "web" ? "Updates come with the desktop app. This is the version you are on."
    : status === "dev" || status === "unavailable" ? "Update check is not available in this build."
    : "Tap to check for a new version.";
  const tap = async () => {
    const b = bridge();
    if (!b?.isDesktop) return;
    if (status === "ready") { await b.installUpdate?.().catch(() => {}); return; }
    setSt((cur) => ({ ...cur, status: "checking" }));
    const v = await b.checkUpdate?.().catch(() => null);
    if (v) setSt(v);
  };
  return (
    <section aria-label="App update" className="rounded-[20px] bg-panel2 px-5 py-4">
      <div className="flex items-center gap-3">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-line/50 text-ink">
          {status === "ready" ? <Download size={21} /> : <RefreshCw size={21} className={busy ? "animate-spin" : ""} />}
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-[16.5px] font-medium text-ink">App update</h2>
          <p className="text-[13.5px] text-muted">{BUILD_LABEL}</p>
        </div>
      </div>
      <p className="mt-3 text-[13.5px] text-muted" role="status">{line}</p>
      {status === "downloading" && st.percent != null && (
        <div className="mt-3 h-[9px] overflow-hidden rounded-full bg-line/60" role="progressbar" aria-valuenow={st.percent} aria-valuemin={0} aria-valuemax={100} aria-label="Update download">
          <div className="h-full rounded-full bg-[#3fc9ae] transition-all" style={{ width: `${st.percent}%` }} />
        </div>
      )}
      <div className="mt-5 border-t border-line/70 pt-5">
        <button type="button" onClick={tap} disabled={busy || status === "web"}
          className="press rounded-full bg-[#3fc9ae] px-4 py-2 text-[13.5px] font-semibold text-[#06231d] disabled:opacity-50">
          {status === "ready" ? "Restart & update" : busy ? "Please wait…" : `Check for update · v${BUILD_VERSION}`}
        </button>
      </div>
    </section>
  );
});

function SettingsModalInner({
  open, onClose, section, chats = [], onSignOut, onMoveChat, onRenameWorkspace, onRestoreChat, onDeleteChat,
}: {
  open: boolean;
  onClose: () => void;
  section?: SettingsSection;
  chats?: Chat[];
  onSignOut?: () => void;
  onMoveChat?: (chatId: string, workspace: string) => void;
  onRenameWorkspace?: (from: string, to: string) => void;
  onRestoreChat?: (chatId: string) => void;
  onDeleteChat?: (chatId: string) => void;
}) {
  const [view, setView] = useState<SettingsSection>("general");
  const [q, setQ] = useState("");
  const [aboutOpen, setAboutOpen] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const goPlans = useCallback(() => setView("plans"), []);
  useEffect(() => { if (open) { setView(section ?? "general"); setQ(""); } }, [open, section]);
  useEffect(() => { scroller.current?.scrollTo({ top: 0 }); }, [view]);
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape" && !aboutOpen) onClose(); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [open, onClose, aboutOpen]);
  const needle = useDeferredValue(q).trim().toLowerCase();
  if (!open) return null;

  const NAV: Array<{ id: SettingsSection; label: string; icon: React.ReactNode; words: string }> = [
    { id: "account", label: "Account", icon: <User size={18} />, words: "profile name email sign in" },
    { id: "plans", label: "Billing", icon: <CreditCard size={18} />, words: "plans upgrade subscription price pro plus max wallet" },
    { id: "general", label: "General", icon: <SlidersHorizontal size={18} />, words: "language login awake lid push to talk dock" },
    { id: "appearance", label: "Appearance", icon: <Paintbrush size={18} />, words: "theme dark light accent buddy colour" },
    { id: "notifications", label: "Notifications", icon: <Bell size={18} />, words: "alerts push phone digest approvals questions" },
    { id: "bots", label: "Bots", icon: <Bot size={18} />, words: "opencode free models no api key claude code codex cursor grok copilot agents about you instructions backup permissions" },
    { id: "voice", label: "Voice", icon: <Mic size={18} />, words: "voice calls dictation speak" },
    { id: "computer", label: "Computer use", icon: <Monitor size={18} />, words: "click type screenshot cursor background permissions" },
    { id: "connections", label: "Connections", icon: <Plug size={18} />, words: "gmail slack notion connectors tools apps composio channels whatsapp telegram" },
    { id: "keys", label: "API keys", icon: <KeyRound size={18} />, words: "api keys vault providers custom opencode zen" },
    { id: "data", label: "Data", icon: <Database size={18} />, words: "storage space cleanup logs files downloaded agents" },
    { id: "usage", label: "Usage", icon: <Activity size={18} />, words: "activity streak cloud hours limits" },
    { id: "workspaces", label: "Workspaces", icon: <LayoutGrid size={18} />, words: "project group coworkers spaces" },
    { id: "tools", label: "Skills & apps", icon: <Layers size={18} />, words: "memory skills marketplace missions" },
    { id: "downloads", label: "Devices", icon: <Smartphone size={18} />, words: "phone pc desktop mac windows downloads" },
    { id: "shortcuts", label: "Keyboard shortcuts", icon: <Keyboard size={18} />, words: "keys hotkeys" },
    { id: "archived", label: "Archived", icon: <Archive size={18} />, words: "archive restore delete hidden" },
    { id: "email", label: "Coworker email", icon: <Mail size={18} />, words: "email address inbox resend" },
    { id: "about", label: "About", icon: <Info size={18} />, words: "version update about" },
  ];
  const nav = NAV.filter((n) => !needle || `${n.label.toLowerCase()} ${n.words}`.includes(needle));

  return (
    <div className="fixed inset-0 z-50 bg-black/60 pt-[calc(var(--sat)+10px)] md:p-6" role="dialog" aria-modal="true" aria-label="Settings">
      <div className="mx-auto flex h-full w-full max-w-[980px] flex-col overflow-hidden rounded-t-[22px] bg-panel shadow-2xl md:flex-row md:rounded-[22px]">
        {/* Left nav, AppuBot style (Prince 1 Jan screenshots) */}
        <aside className="flex min-h-0 shrink-0 flex-col border-b border-line/60 px-3 pb-2 pt-3 md:h-full md:w-[216px] md:border-b-0 md:border-r md:pb-4 md:pt-4">
          <label className="flex items-center gap-2 rounded-full bg-panel2 px-3.5 py-2.5 text-muted focus-within:ring-2 focus-within:ring-[#0a84ff]/60">
            <Search size={15} className="shrink-0" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" aria-label="Search settings"
              className="w-full bg-transparent text-[14px] text-ink placeholder:text-muted focus:outline-none" />
            <kbd className="hidden shrink-0 rounded-md bg-panel px-1.5 py-0.5 text-[11px] text-muted ring-1 ring-line md:block">Ctrl+F</kbd>
          </label>
          <nav aria-label="Settings sections" className="mt-2 flex min-h-0 gap-1 overflow-x-auto overflow-y-hidden pb-1 md:mt-3 md:flex-1 md:flex-col md:overflow-x-hidden md:overflow-y-auto md:overscroll-contain md:pb-2 md:pr-1">
            {nav.map((n) => (
              <button key={n.id} type="button" onClick={() => setView(n.id)} aria-current={view === n.id ? "page" : undefined}
                className={`press flex shrink-0 items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13.5px] font-medium transition-colors ${view === n.id ? "bg-panel2 text-ink" : "text-muted hover:bg-panel2/60 hover:text-ink"}`}>
                <span className="shrink-0">{n.icon}</span>{n.label}
              </button>
            ))}
            {nav.length === 0 && <p className="px-3 py-4 text-[13px] text-muted">Nothing matches “{q}”.</p>}
          </nav>
          <div className="mt-2 hidden gap-1 md:flex md:flex-col">
            <Link href="/docs" onClick={onClose} className="press flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[13.5px] font-medium text-muted hover:bg-panel2/60 hover:text-ink">
              <HelpCircle size={18} /> Help
            </Link>
            <button type="button" onClick={() => { onClose(); onSignOut?.(); }} className="press flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13.5px] font-medium text-muted hover:bg-panel2/60 hover:text-ink">
              <LogOut size={18} /> Sign out
            </button>
          </div>
        </aside>

        <div ref={scroller} className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain">
          <div className="mx-auto w-full max-w-[640px] px-4 pb-12 pt-4 md:px-6 md:pt-5">
            <div className="mb-4 flex items-start justify-between gap-4">
              <h1 className="text-[22px] font-semibold leading-tight tracking-tight text-ink">{TITLES[view]}</h1>
              <button type="button" onClick={onClose} aria-label="Close settings" className="press flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-panel2 text-ink hover:bg-line/60">
                <X size={20} strokeWidth={2} />
              </button>
            </div>
            {view === "general" && <div className="space-y-5"><GeneralExtras /><GeneralSection /></div>}
            {view === "bots" && <BotsSection />}
            {view === "computer" && <ComputerUseSection />}
            {view === "voice" && <VoiceSection />}
            {view === "data" && <DataSection />}
            {view === "about" && <div className="space-y-5"><AboutSection /><UpdateCard /></div>}
            {view === "connections" && (
              <div className="space-y-3">
                {[
                  ["Connectors", "Gmail, Calendar, Slack, Notion and 2,500 tools", "/connectors"],
                  ["Permissions", "Approval rules and safety", "/control#rules"],
                  ["Messaging channels", "WhatsApp, Telegram, Slack, Discord", "/control#channels"],
                ].map(([label, sub, href]) => (
                  <Link key={href} href={href} onClick={onClose} className="press flex items-center gap-4 rounded-[16px] bg-panel2 px-4 py-3 hover:bg-line/30">
                    <Plug size={20} className="shrink-0 text-muted" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[13.5px] font-medium text-ink">{label}</span>
                      <span className="block text-[12px] text-muted">{sub}</span>
                    </span>
                    <ChevronRight size={18} className="shrink-0 text-muted" />
                  </Link>
                ))}
              </div>
            )}
            {view === "account" && <AccountSection onEditProfile={() => setAboutOpen(true)} onSignOut={() => { onClose(); onSignOut?.(); }} onClose={onClose} />}
            {view === "appearance" && <AppearanceSection />}
            {view === "usage" && <UsageSection chats={chats} />}
            {view === "plans" && <div className="space-y-5"><PlanCard onUpgrade={goPlans} /><PlansSection onClose={onClose} /></div>}
            {view === "keys" && <KeysSection />}
            {view === "notifications" && <div className="space-y-5"><NotificationsExtras /><NotificationsSection /></div>}
            {view === "wallet" && <WalletSection onClose={onClose} />}
            {view === "workspaces" && <WorkspacesSection chats={chats} onMoveChat={(id, w) => onMoveChat?.(id, w)} onRenameWorkspace={(f, t) => onRenameWorkspace?.(f, t)} />}
            {view === "shortcuts" && <ShortcutsSection />}
            {view === "archived" && <ArchivedSection chats={chats} onRestore={(id) => onRestoreChat?.(id)} onDelete={(id) => onDeleteChat?.(id)} />}
            {view === "tools" && <ToolsSection onClose={onClose} />}
            {view === "downloads" && <DownloadsSection onClose={onClose} />}
            {view === "email" && <CoworkerEmailCard />}
          </div>
        </div>
      </div>
      <AboutModal open={aboutOpen} onClose={() => setAboutOpen(false)} />
    </div>
  );
}

// Memoised: dashboard re-renders (streaming replies, timers) must not
// re-render the whole settings tree while it sits closed/open unchanged.
// `if (!open) return null` inside is kept as before.
const SettingsModal = memo(SettingsModalInner);
export default SettingsModal;
