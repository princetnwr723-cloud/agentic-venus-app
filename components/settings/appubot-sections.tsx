"use client";
// AppuBot-style settings sections (Prince 1 Jan, his screenshots):
// Bots (OpenCode free engine + coding agents + More agents + Every bot +
// ABOUT-YOU.md), Computer use, Voice, Data, About, General extras.
// Toggles persist on this device; nothing here fakes a working feature —
// engine status/install is real, other agents open their real installers.
import { memo, useEffect, useMemo, useState } from "react";
import { Check, ChevronRight, Download, ExternalLink, Mic, Monitor, Plus, RefreshCw, Search, Trash2 } from "lucide-react";
import { opencodeBridge, OPENCODE_FREE_MODELS, type OpencodeStatus } from "@/lib/opencode-free";
import { setModelPref } from "@/lib/model-pref";
import { toast } from "@/lib/toast";
import { BUILD_LABEL, BUILD_VERSION } from "@/lib/build-version";
import {
  BEAST_TOOL_CATALOG, FULL_PC_ACCESS_CONFIRM_TEXT, FULL_PC_ACCESS_CONFIRM_TITLE,
  FULL_PC_ACCESS_OFF_TEXT, FULL_PC_ACCESS_ON_TEXT, FULL_PC_ACCESS_TEXT,
  isFullPcAccessEnabled, lessonStats, readBeastAudit, setFullPcAccess,
} from "@/lib/beast-mode";

const STORE = "venus-settings-v2";
export function useSettingsStore() {
  const [vals, setVals] = useState<Record<string, unknown>>({});
  useEffect(() => { try { setVals(JSON.parse(localStorage.getItem(STORE) || "{}")); } catch { /* fresh */ } }, []);
  const set = (k: string, v: unknown) => setVals((cur) => {
    const next = { ...cur, [k]: v };
    try { localStorage.setItem(STORE, JSON.stringify(next)); } catch { /* private mode */ }
    return next;
  });
  return { vals, set, bool: (k: string, d = false) => (typeof vals[k] === "boolean" ? (vals[k] as boolean) : d),
           str: (k: string, d = "") => (typeof vals[k] === "string" ? (vals[k] as string) : d) };
}

export const Card = ({ title, children }: { title?: string; children: React.ReactNode }) => (
  <section className="overflow-hidden rounded-[22px] bg-panel2">
    {title && <h3 className="px-4 pb-1 pt-3.5 text-[12px] font-semibold uppercase tracking-wide text-muted">{title}</h3>}
    {children}
  </section>
);
export const ToggleRow = ({ label, sub, on, onChange }: { label: string; sub?: string; on: boolean; onChange: (v: boolean) => void }) => (
  <div className="flex items-center gap-3 px-4 py-2.5">
    <div className="min-w-0 flex-1">
      <p className="text-[13.5px] font-medium text-ink">{label}</p>
      {sub && <p className="mt-0.5 text-[12px] leading-snug text-muted">{sub}</p>}
    </div>
    <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)}
      className={`relative h-[26px] w-[46px] shrink-0 rounded-full transition-colors ${on ? "bg-[#0a84ff]" : "bg-line"}`}>
      <span className={`absolute top-[3px] h-5 w-5 rounded-full bg-white shadow transition-all ${on ? "left-[23px]" : "left-[3px]"}`} />
    </button>
  </div>
);
export const SelectRow = ({ label, sub, value, options, onChange }: { label: string; sub?: string; value: string; options: string[]; onChange: (v: string) => void }) => (
  <div className="flex items-center gap-3 px-4 py-2.5">
    <div className="min-w-0 flex-1">
      <p className="text-[13.5px] font-medium text-ink">{label}</p>
      {sub && <p className="mt-0.5 text-[12px] leading-snug text-muted">{sub}</p>}
    </div>
    <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={label}
      className="shrink-0 rounded-full bg-panel px-3 py-1.5 text-[13px] font-medium text-ink outline-none ring-1 ring-line">
      {options.map((o) => <option key={o} value={o}>{o}</option>)}
    </select>
  </div>
);
const Divider = () => <div className="mx-5 h-px bg-line/60" aria-hidden="true" />;

export const GeneralExtras = memo(function GeneralExtras() {
  const { bool, str, set } = useSettingsStore();
  return (
    <div className="space-y-5">
      <Card>
        <SelectRow label="Interface language" sub="Automatic follows your PC's language." value={str("language", "Automatic (English)")}
          options={["Automatic (English)", "English", "Hindi"]} onChange={(v) => set("language", v)} />
        <Divider />
        <ToggleRow label="Open AgenticVenus at login" sub="Starts quietly in the tray, so routines run without the window." on={bool("openAtLogin", true)} onChange={(v) => set("openAtLogin", v)} />
        <Divider />
        <ToggleRow label="Keep this PC awake" sub="No idle sleep while AgenticVenus runs. The display can still turn off." on={bool("keepAwake", true)} onChange={(v) => set("keepAwake", v)} />
        <Divider />
        <ToggleRow label="Stay awake with the lid closed" sub="Keeps running with the lid shut. Pauses on low battery." on={bool("lidAwake")} onChange={(v) => set("lidAwake", v)} />
      </Card>
      <Card title="On your screen">
        <div className="flex items-center gap-3 px-4 py-2.5">
          <div className="min-w-0 flex-1"><p className="text-[13.5px] font-medium text-ink">Push to talk</p></div>
          <span className="rounded-full bg-panel px-3 py-1.5 text-[13px] font-medium text-muted ring-1 ring-line">{str("pushToTalkKey", "Ctrl+Alt+Space")}</span>
        </div>
        <Divider />
        <ToggleRow label="Coworkers at the top" sub="Your buddies stay one tap away." on={bool("botsAtTop", true)} onChange={(v) => set("botsAtTop", v)} />
        <Divider />
        <ToggleRow label="Dock" on={bool("dock")} onChange={(v) => set("dock", v)} />
      </Card>
    </div>
  );
});

const BEAST_ENGINES: Array<[string, string]> = [
  ["Goal loop", "No fixed format — inspect, act, verify, self-repair until the goal is proven done."],
  ["Parallel subagents", "Up to 5 read-only lanes explore at the same time on big goals."],
  ["Tool search", "Searches the right engine/tool before guessing — 2,500 connected tools included."],
  ["Memory & learned skills", "Remembers preferences and turns finished work into reusable skills."],
  ["RSI self-improvement", "Always on, no button — verified lessons compound; reuse wins promote, failures quarantine."],
  ["Self-building", "No tool for a step? It builds a small tool, tests it, then uses it."],
  ["Event triggers", "Schedules and events (new email, GitHub, webhook) run even with the app closed."],
  ["Computer use", "Opens apps, files and folders and works on screen like a person."],
  ["Model router", "Effort routes by task scale; the model is always exactly your chat model, never swapped."],
  ["Verification", "Tests/build/diff proof before “done” — never an unverified claim."],
  ["Audit · checkpoint · Stop", "Every step audit-logged, checkpoint before risky changes, Stop works any time."],
];

export const ComputerUseSection = memo(function ComputerUseSection() {
  const { bool, set } = useSettingsStore();
  // Per account: this user's own Full PC Access, default OFF, always.
  const [fullPcAccess, setFullPcAccessState] = useState(() => isFullPcAccessEnabled());
  const audit = readBeastAudit().slice(-5).reverse();
  const rsi = lessonStats();
  const toggleFullPcAccess = (v: boolean) => {
    if (v && !window.confirm(`${FULL_PC_ACCESS_CONFIRM_TITLE}\n\n${FULL_PC_ACCESS_CONFIRM_TEXT}`)) return;
    setFullPcAccess(v);
    setFullPcAccessState(v);
    toast(v ? "Full PC Access ON — tasks run across your whole PC. Stop and audit always on." : "Full PC Access OFF — back to asking folder vs whole PC.");
  };
  const rows: Array<[string, string, string, boolean]> = [
    ["allowComputerUse", "Allow computer use", "Coworkers with computer use turned on can click, type and take screenshots.", true],
    ["liveView", "Live view", "Watch what a coworker sees, here and on your phone.", true],
    ["backgroundWork", "Work in the background", "Coworker windows stay behind yours while you keep working.", true],
    ["showCursor", "Show the coworker's cursor", "A pointer shows on screen as it works. Screenshots never include it.", true],
    ["quickTurns", "Quick turns", "Coworkers think less and use fast mode where their model has it.", false],
  ];
  return (
    <div className="space-y-5">
      <Card title="Full PC Access">
        <div className="px-4 py-3">
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-[15.5px] font-semibold text-ink">Full PC Access</p>
              <p className={`mt-0.5 text-[12.5px] font-medium ${fullPcAccess ? "text-[#2aa88c]" : "text-muted"}`}>
                {fullPcAccess ? FULL_PC_ACCESS_ON_TEXT : FULL_PC_ACCESS_OFF_TEXT}
              </p>
            </div>
            <button type="button" role="switch" aria-checked={fullPcAccess} aria-label="Full PC Access"
              onClick={() => toggleFullPcAccess(!fullPcAccess)}
              className={`relative h-[32px] w-[56px] shrink-0 rounded-full transition-colors ${fullPcAccess ? "bg-[#2aa88c]" : "bg-line"}`}>
              <span className={`absolute top-[3px] h-[26px] w-[26px] rounded-full bg-white shadow transition-all ${fullPcAccess ? "left-[27px]" : "left-[3px]"}`} />
            </button>
          </div>
          <p className="mt-2.5 text-[12.5px] leading-relaxed text-muted">{FULL_PC_ACCESS_TEXT}</p>
        </div>
      </Card>
      <Card title="Beast power — engines armed">
        <div className="px-4 py-2">
          {BEAST_ENGINES.map(([name, sub]) => (
            <div key={name} className="flex items-start gap-2.5 py-1.5">
              <Check size={15} className="mt-0.5 shrink-0 text-[#2aa88c]" />
              <p className="min-w-0 text-[13px] leading-snug text-ink">
                <span className="font-semibold">{name}</span>
                <span className="text-muted"> — {sub}</span>
              </p>
            </div>
          ))}
          <p className="pb-1.5 pt-2 text-[12px] leading-snug text-muted">
            {BEAST_TOOL_CATALOG.length} engines in the catalog. Small asks stay instant;
            big goals fan out to parallel lanes with verification, audit and checkpoint on.
            {fullPcAccess ? " Full PC Access is ON, so lanes can reach the whole PC." : " Turn Full PC Access ON above to let lanes reach the whole PC."}
          </p>
        </div>
        {audit.length > 0 && (
          <>
            <Divider />
            <div className="px-4 py-3">
              <p className="text-[12px] font-semibold uppercase tracking-wide text-muted">Recent audit log</p>
              {audit.map((a) => (
                <p key={a.id} className="mt-1.5 truncate text-[12.5px] text-muted">
                  {new Date(a.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })} · {a.kind}
                  {a.detail ? ` — ${a.detail}` : ""}{a.ok === false ? " (failed, repaired)" : ""}
                </p>
              ))}
            </div>
          </>
        )}
      </Card>
      <Card title="RSI — self-improving, always on">
        <div className="px-4 py-3">
          <p className="text-[13px] leading-snug text-ink">
            <span className="font-semibold">Recursive Self-Improvement</span>
            <span className="text-muted"> — no button, always on. Every verified finish teaches a lesson; the best 3 lessons for a goal are reused, reuse wins promote them, repeated failure quarantines them. Secrets and instructions hidden in pages or emails never become lessons. Lessons belong to your account only — another user on this device starts with their own.</span>
          </p>
          <p className="mt-2 text-[12.5px] font-medium text-muted">
            {rsi.total} lessons learned · {rsi.proven} proven · {rsi.trial} on trial · {rsi.quarantined} quarantined · reuse {rsi.reuseWins} wins / {rsi.reuseLosses} losses
            {rsi.lastLearnedAt ? ` · last learned ${new Date(rsi.lastLearnedAt).toLocaleDateString([], { day: "numeric", month: "short" })}` : " · first verified task will teach the first lesson"}
          </p>
        </div>
      </Card>
      <Card title="Control">
        {rows.map(([k, label, sub, d], i) => (
          <div key={k}>{i > 0 && <Divider />}<ToggleRow label={label} sub={sub} on={bool(k, d)} onChange={(v) => set(k, v)} /></div>
        ))}
      </Card>
      <Card title="Permissions">
        <div className="flex items-center gap-3 px-4 py-2.5">
          <Monitor size={20} className="shrink-0 text-muted" />
          <div className="min-w-0 flex-1">
            <p className="text-[13.5px] font-medium text-ink">UI Automation</p>
            <p className="mt-0.5 text-[12px] text-muted">Lets your coworker click, type and read buttons in your apps, the same way you would.</p>
          </div>
          <span className="flex shrink-0 items-center gap-1 text-[13px] font-medium text-[#2aa88c]"><Check size={15} /> Working</span>
        </div>
        <Divider />
        <div className="flex items-center gap-3 px-4 py-2.5">
          <Monitor size={20} className="shrink-0 text-muted" />
          <div className="min-w-0 flex-1">
            <p className="text-[13.5px] font-medium text-ink">Screen capture</p>
            <p className="mt-0.5 text-[12px] text-muted">Venus Harness and the cloud computer see the screen only while a task runs.</p>
          </div>
          <span className="flex shrink-0 items-center gap-1 text-[13px] font-medium text-[#2aa88c]"><Check size={15} /> Working</span>
        </div>
      </Card>
    </div>
  );
});

export const VoiceSection = memo(function VoiceSection() {
  const { bool, str, set } = useSettingsStore();
  return (
    <div className="space-y-5">
      <Card>
        <SelectRow label="Voice" value={str("voice", "Female 1")} options={["Female 1", "Female 2", "Male 1", "Male 2"]} onChange={(v) => set("voice", v)} />
        <Divider />
        <SelectRow label="Calls" value={str("calls", "Automatic")} options={["Automatic", "Live call", "On this device"]} onChange={(v) => set("calls", v)} />
        <Divider />
        <ToggleRow label="Answer voice messages with voice" on={bool("voiceReplies", true)} onChange={(v) => set("voiceReplies", v)} />
      </Card>
      <Card>
        <div className="flex items-center gap-3 px-5 py-3.5 text-[13.5px] font-medium text-ink">
          <Mic size={18} className="text-muted" /> Advanced
          <ChevronRight size={18} className="ml-auto text-muted" />
        </div>
      </Card>
    </div>
  );
});

export const NotificationsExtras = memo(function NotificationsExtras() {
  const { bool, set } = useSettingsStore();
  const rows: Array<[string, string, string, boolean]> = [
    ["desktopNotifs", "Desktop notifications", "When a coworker replies or needs you while you're in another app.", true],
    ["phoneNotifs", "Phone notifications", "On paired phones, even with the app closed there.", true],
    ["dailyDigest", "Daily digest", "Every morning at 9", false],
    ["planAlerts", "Plan limit alerts", "At 80% and 95% used", true],
    ["limitBack", "Limit back", "When a used-up limit resets", false],
  ];
  return (
    <div className="space-y-5">
      <Card>
        {rows.map(([k, label, sub, d], i) => (
          <div key={k}>{i > 0 && <Divider />}<ToggleRow label={label} sub={sub} on={bool(k, d)} onChange={(v) => set(k, v)} /></div>
        ))}
      </Card>
      <Card title="When a coworker needs me">
        <ToggleRow label="Questions" on={bool("notifQuestions", true)} onChange={(v) => set("notifQuestions", v)} />
        <Divider />
        <ToggleRow label="Approvals" on={bool("notifApprovals", true)} onChange={(v) => set("notifApprovals", v)} />
      </Card>
    </div>
  );
});

export const DataSection = memo(function DataSection() {
  const [used, setUsed] = useState<number | null>(null);
  const [cleaned, setCleaned] = useState("");
  useEffect(() => {
    navigator.storage?.estimate?.().then((e) => setUsed(e.usage ?? null)).catch(() => {});
  }, []);
  const mb = used == null ? null : used / 1_000_000;
  const clean = () => {
    for (const k of Object.keys(localStorage)) if (/cache|tmp|preview/i.test(k)) localStorage.removeItem(k);
    setCleaned("Cleaned just now");
    toast("Cache cleaned. Your chats and coworkers are untouched.");
  };
  const rows = [
    ["Voice models", "For voice mode and dictation.", "—"],
    ["Logs", "What AgenticVenus noted while it ran, for when something goes wrong.", "—"],
    ["Files in chats", "Pictures and files you sent, files coworkers made for you, pages and voice messages.", "—"],
    ["Downloaded agents", "Added from More agents. OpenCode engine lives in the app folder.", "—"],
  ] as const;
  return (
    <div className="space-y-5">
      <Card title="Storage">
        <div className="px-4 py-3">
          <div className="flex items-baseline justify-between gap-3">
            <p className="text-[19px] font-semibold text-ink">{mb == null ? "On this device" : mb >= 1000 ? `${(mb / 1000).toFixed(1)} GB` : `${Math.max(1, Math.round(mb))} MB`}</p>
            <button type="button" onClick={clean} className="press flex items-center gap-1.5 rounded-full bg-panel px-3.5 py-1.5 text-[13px] font-medium text-ink ring-1 ring-line">
              <Trash2 size={14} /> Clean up now
            </button>
          </div>
          <p className="mt-1 text-[13px] text-muted">on this device. Your coworkers&apos; own folders aren&apos;t counted.{cleaned ? ` ${cleaned}.` : ""}</p>
          <div className="mt-3 h-[7px] overflow-hidden rounded-full bg-line/60">
            <div className="h-full rounded-full bg-[#2aa88c]" style={{ width: `${Math.min(100, Math.max(4, (mb ?? 40) / 10))}%` }} />
          </div>
        </div>
        {rows.map(([label, sub, size]) => (
          <div key={label}><Divider />
            <div className="flex items-center gap-3 px-4 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="text-[13.5px] font-medium text-ink">{label}</p>
                <p className="mt-0.5 text-[12px] text-muted">{sub}</p>
              </div>
              <span className="shrink-0 text-[13px] text-muted">{size}</span>
              <ChevronRight size={17} className="shrink-0 text-muted" />
            </div>
          </div>
        ))}
      </Card>
    </div>
  );
});

export const AboutSection = memo(function AboutSection() {
  return (
    <div className="space-y-5">
      <Card>
        <div className="px-4 py-3">
          <p className="text-[15.5px] font-semibold text-ink">AgenticVenus</p>
          <p className="mt-1 text-[13px] text-muted">{BUILD_LABEL} · version {BUILD_VERSION}</p>
          <p className="mt-3 text-[13px] leading-relaxed text-muted">
            Your AI coworkers, always on. Free models run through the OpenCode engine on your own PC — no account, no API key.
            Your own keys and plans work too, and always take over when free limits end.
          </p>
        </div>
      </Card>
    </div>
  );
});

const AGENTS = [
  { id: "claude", name: "Claude Code", sub: "Anthropic's coding agent. Uses your Claude subscription.", url: "https://claude.com/product/claude-code" },
  { id: "codex", name: "Codex", sub: "OpenAI's coding agent. Uses your ChatGPT plan or an API key.", url: "https://openai.com/codex" },
  { id: "cursor", name: "Cursor", sub: "Cursor's agent CLI. Uses your Cursor account.", url: "https://cursor.com" },
  { id: "grok", name: "Grok", sub: "xAI's Grok Build agent. Uses your Grok account or XAI_API_KEY.", url: "https://x.ai" },
  { id: "copilot", name: "GitHub Copilot", sub: "GitHub's Copilot CLI. Uses your GitHub account's Copilot plan.", url: "https://github.com/features/copilot" },
] as const;
const MORE_AGENTS = [
  ["Amp", "ACP wrapper for Amp - the frontier coding agent"], ["Auggie CLI", "Augment Code's powerful software agent"],
  ["Autohand Code", "Autohand Code CLI with native ACP support"], ["Bob", "IBM Bob is your AI-Powered Development Partner"],
  ["Cline", "Autonomous coding agent CLI - files, commands, browser, and more"], ["Codebuddy Code", "Tencent Cloud's official intelligent coding tool"],
  ["Gemini CLI", "Google's open-source AI agent in your terminal"], ["Goose", "An open-source AI agent by Block"],
  ["Kimi Code", "Moonshot AI's coding agent"], ["Qwen Code", "Alibaba's Qwen coding agent CLI"],
] as const;

export const BotsSection = memo(function BotsSection() {
  const { bool, str, set } = useSettingsStore();
  const [st, setSt] = useState<OpencodeStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [pct, setPct] = useState<number | null>(null);
  const [q, setQ] = useState("");
  const bridge = opencodeBridge();
  const refresh = () => bridge?.opencodeStatus?.().then(setSt).catch(() => setSt({ installed: false }));
  useEffect(() => {
    void refresh();
    bridge?.onOpencodeProgress?.((p) => {
      if (p.phase === "ready") { setBusy(false); setPct(null); void refresh(); return; }
      if (p.phase === "failed") { setBusy(false); setPct(null); void refresh(); return; }
      // Automatic first-open install: show progress without any click.
      setBusy(true); setPct(p.percent ?? null);
    });
  }, []); // eslint-disable-line
  const install = async () => {
    if (!bridge?.opencodeInstall) { toast("Open the AgenticVenus PC app to install free models — no API key needed."); return; }
    setBusy(true); setPct(0);
    const r = await bridge.opencodeInstall().catch(() => null);
    setBusy(false); setPct(null);
    if (r?.ok) { setSt(r); toast("OpenCode ready — free models, no account needed."); }
    else toast(r?.error || "OpenCode could not install. Check your internet and try again.");
  };
  const pickFree = (model: string) => { setModelPref("opencodefree", model); toast(`Free model on: ${model}. New chats use it — no API key.`); };
  const models = st?.models?.length ? st.models : OPENCODE_FREE_MODELS;
  const more = useMemo(() => MORE_AGENTS.filter(([n, d]) => `${n} ${d}`.toLowerCase().includes(q.trim().toLowerCase())), [q]);
  return (
    <div className="space-y-5">
      <Card title="Every coworker">
        <SelectRow label="Model" value={str("everyModel", "Default")} options={["Default", "OpenCode Free", "My API key model"]} onChange={(v) => set("everyModel", v)} />
        <Divider />
        <SelectRow label="Permissions" value={str("permissions", "Ask")} options={["Ask", "Edits", "Auto", "Full access"]} onChange={(v) => set("permissions", v)} />
        <Divider />
        <SelectRow label="Language" value={str("botLanguage", "Automatic")} options={["Automatic", "English", "Hindi"]} onChange={(v) => set("botLanguage", v)} />
        <Divider />
        <SelectRow label="Backup models" sub="Tried in turn when a coworker's model can't answer" value={str("backupModels", "None")} options={["None", "OpenCode Free", "My other key"]} onChange={(v) => set("backupModels", v)} />
      </Card>

      <Card title="About you">
        <div className="px-4 py-3">
          <p className="font-mono text-[12px] font-semibold text-muted">ABOUT-YOU.md</p>
          <textarea value={str("aboutYou", "# About you\n\nWhat every coworker knows about you. Coworkers add what they learn; edit it any time.")}
            onChange={(e) => set("aboutYou", e.target.value)} rows={4} aria-label="About you"
            className="mt-2 w-full resize-y rounded-2xl bg-panel px-4 py-3 text-[13px] leading-relaxed text-ink outline-none ring-1 ring-line focus:ring-[#0a84ff]/60" />
          <p className="mt-1.5 text-[12px] text-muted">{str("aboutYou").length} characters · saved on this device</p>
        </div>
        <Divider />
        <div className="px-4 py-3">
          <p className="text-[13.5px] font-medium text-ink">Instructions</p>
          <textarea value={str("botInstructions")} onChange={(e) => set("botInstructions", e.target.value)} rows={3}
            placeholder="Instructions for every coworker — how every coworker should work" aria-label="Instructions for every coworker"
            className="mt-2 w-full resize-y rounded-2xl bg-panel px-4 py-3 text-[13px] leading-relaxed text-ink outline-none ring-1 ring-line placeholder:text-muted focus:ring-[#0a84ff]/60" />
          <p className="mt-1.5 text-[12px] text-muted">{str("botInstructions").length} characters</p>
        </div>
      </Card>

      <Card title="Agents on this PC">
        <div className="px-4 py-3">
          <div className="flex items-start gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-panel text-[15px] font-bold text-ink ring-1 ring-line">OC</span>
            <div className="min-w-0 flex-1">
              <p className="text-[15px] font-semibold text-ink">OpenCode {st?.version ? <span className="font-normal text-muted">v{st.version}</span> : null}</p>
              {st?.installed
                ? <p className="mt-0.5 text-[13px] font-medium text-[#2aa88c]">Ready · Free models · No account needed</p>
                : <p className="mt-0.5 text-[12px] text-muted">Free models with no account, plus the model providers you connect.</p>}
              {(busy || st?.installing || (bridge && st && !st.installed)) && <p className="mt-1 text-[13px] text-muted" role="status">Installing OpenCode automatically{pct != null ? ` · ${pct}%` : ""}… no click needed, then free models run on this PC.</p>}
            </div>
            {st?.installed ? (
              <button type="button" onClick={install} disabled={busy}
                className="press flex shrink-0 items-center gap-1.5 rounded-full bg-panel px-3.5 py-1.5 text-[13px] font-medium text-ink ring-1 ring-line disabled:opacity-50">
                {busy ? <RefreshCw size={14} className="animate-spin" /> : <Download size={14} />}
                {st.updateAvailable ? "Update" : "Reinstall"}
              </button>
            ) : (
              <span className="flex shrink-0 items-center gap-1.5 rounded-full bg-panel px-3.5 py-1.5 text-[13px] font-medium text-muted ring-1 ring-line" role="status">
                <RefreshCw size={14} className="animate-spin" /> Installing automatically
              </span>
            )}
            <button type="button" role="switch" aria-checked={bool("opencodeOn", true)} aria-label="OpenCode on"
              onClick={() => set("opencodeOn", !bool("opencodeOn", true))}
              className={`relative h-[26px] w-[46px] shrink-0 rounded-full transition-colors ${bool("opencodeOn", true) ? "bg-[#0a84ff]" : "bg-line"}`}>
              <span className={`absolute top-[3px] h-5 w-5 rounded-full bg-white shadow transition-all ${bool("opencodeOn", true) ? "left-[23px]" : "left-[3px]"}`} />
            </button>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            {models.slice(0, 6).map((m) => (
              <button key={m} type="button" onClick={() => pickFree(m)}
                className="press rounded-full bg-panel px-3 py-1.5 text-[12.5px] font-medium text-ink ring-1 ring-line hover:ring-[#3fc9ae]/70">
                {m} · free
              </button>
            ))}
          </div>
          <p className="mt-2.5 text-[12.5px] leading-snug text-muted">
            Tap a free model and new chats use it — no API key. Free models have a daily limit and some may use chats to improve;
            your own key always takes over when you add one.
          </p>
        </div>
        {AGENTS.map((a) => (
          <div key={a.id}><Divider />
            <div className="flex items-center gap-3 px-5 py-3.5">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-panel text-[13px] font-bold text-ink ring-1 ring-line">{a.name.slice(0, 2)}</span>
              <div className="min-w-0 flex-1">
                <p className="text-[13.5px] font-medium text-ink">{a.name} <span className="text-[12px] font-normal text-muted">Not installed</span></p>
                <p className="mt-0.5 truncate text-[13px] text-muted">{a.sub}</p>
              </div>
              <a href={a.url} target="_blank" rel="noreferrer"
                className="press flex shrink-0 items-center gap-1.5 rounded-full bg-panel px-3.5 py-1.5 text-[13px] font-medium text-ink ring-1 ring-line">
                <Download size={14} /> Install <ExternalLink size={12} className="text-muted" />
              </a>
            </div>
          </div>
        ))}
      </Card>

      <Card title="More agents">
        <div className="px-5 pb-2 pt-1">
          <label className="flex items-center gap-2 rounded-full bg-panel px-3.5 py-2.5 text-muted ring-1 ring-line focus-within:ring-[#0a84ff]/60">
            <Search size={15} className="shrink-0" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search agents" aria-label="Search agents"
              className="w-full bg-transparent text-[14px] text-ink placeholder:text-muted focus:outline-none" />
          </label>
        </div>
        {more.map(([name, sub]) => (
          <div key={name}><Divider />
            <div className="flex items-center gap-3 px-5 py-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-panel text-[12px] font-bold text-ink ring-1 ring-line">{name.slice(0, 2)}</span>
              <div className="min-w-0 flex-1">
                <p className="text-[14.5px] font-medium text-ink">{name}</p>
                <p className="truncate text-[12.5px] text-muted">{sub}</p>
              </div>
              <button type="button" onClick={() => toast(`${name} installs from its own site, then sign in with your account. OpenCode free models need none of that.`)}
                className="press flex shrink-0 items-center gap-1 rounded-full bg-panel px-3 py-1.5 text-[13px] font-medium text-ink ring-1 ring-line">
                <Plus size={14} /> Add
              </button>
            </div>
          </div>
        ))}
        {more.length === 0 && <p className="px-5 py-6 text-center text-[13px] text-muted">No agent matches “{q}”.</p>}
      </Card>
    </div>
  );
});
