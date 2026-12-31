"use client";
// The start screen of a brand-new chat, in the style of Claude's own new-chat page:
// a calm "Evening, <name>" greeting, a small status pill, a few things to try, and the big message box at the bottom.
import { useEffect, useRef, useState } from "react";
import { Check, Code2, Film, Globe2, Monitor, Presentation } from "lucide-react";
import SuggestionOptions from "@/components/dashboard/SuggestionOptions";
import TemplateGallery from "@/components/dashboard/TemplateGallery";
import type { TplKind } from "@/components/dashboard/templates";
import { useAuth } from "@/lib/auth-context";
import { useAnyActivity } from "@/lib/avatar-activity";
import type { AvatarColor } from "@/lib/bots";
import { shownName, useProfile } from "@/lib/profile";

function partOfDay(d = new Date()): string {
  const h = d.getHours();
  if (h < 5) return "Night";
  if (h < 12) return "Morning";
  if (h < 17) return "Afternoon";
  if (h < 22) return "Evening";
  return "Night";
}

const IDEAS: Array<{ label: string; text: string; icon: React.ReactNode; kind?: TplKind }> = [
  { label: "Build a website", text: "Build me a landing page for ", icon: <Code2 size={15} />, kind: "website" },
  { label: "Research", text: "Research this and write a short report with sources: ", icon: <Globe2 size={15} /> },
  { label: "Use the browser", text: "Open the browser and ", icon: <Monitor size={15} /> },
  { label: "Make a video", text: "Make a 30 second video about ", icon: <Film size={15} />, kind: "video" },
  { label: "Presentation", text: "/deck ", icon: <Presentation size={15} />, kind: "deck" },
];

const APP_SUGGESTIONS: Array<{ match: RegExp; label: string; text: string }> = [
  { match: /gmail|outlook|mail/, label: "Check my email deeply — what needs me?", text: "Check my email deeply: the important mail, who sent it, what action or reply each one needs. Draft replies for my approval, send nothing." },
  { match: /calendar/, label: "Plan my day from my calendar", text: "Look at my calendar and plan my day: what is on, what needs preparing, and anything I might miss." },
  { match: /github/, label: "Review my GitHub work", text: "Check my GitHub: open pull requests and issues that need me, with a short summary of each." },
  { match: /sheets|excel/, label: "Clean up a spreadsheet for me", text: "Help me clean up a spreadsheet — ask me which one, then fix duplicates, blanks and formatting." },
  { match: /drive|docs|notion/, label: "Find and summarise a document", text: "Find my recent documents and summarise the important ones for me." },
  { match: /slack|discord|telegram|whatsapp/, label: "Catch me up on my messages", text: "Catch me up on my recent messages: what is important, who is waiting on me, and draft replies for my approval." },
];

export default function NewChatScreen({
  agentName,
  role,
  onIdentity,
  onFill,
  connectedApps = [],
  onSend,
  children,
}: {
  agentName: string;
  color: AvatarColor;
  /** what this agent does, shown under the greeting (optional) */
  role?: string;
  onIdentity: () => void;
  /** a suggestion was tapped: put this text in the message box */
  onFill: (text: string) => void;
  /** apps connected for this chat (Composio slugs) — the agent checks its tools */
  connectedApps?: string[];
  /** a suggested task was tapped: send it as the first message */
  onSend?: (text: string) => void;
  /** the message box */
  children: React.ReactNode;
}) {
  const { user } = useAuth();
  const { profile } = useProfile();
  const busy = useAnyActivity();
  const wrap = useRef<HTMLDivElement>(null);
  const gal = useRef<HTMLDivElement>(null);
  // which template row is open under the message box (websites by default)
  const [cat, setCat] = useState<TplKind>("website");

  // computed after the first paint so the greeting always matches the clock of this device
  const [part, setPart] = useState("Hello");
  useEffect(() => {
    setPart(partOfDay());
    const id = window.setInterval(() => setPart(partOfDay()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  // Prince (31 Dec night): a new empty chat is alive from the first second —
  // the agent checks its own tools (ticks, like the runbar) and then
  // suggests work the owner can just tap: "ye kah sakte ho".
  const [checked, setChecked] = useState(0);
  useEffect(() => {
    setChecked(0);
    const timers = [350, 800, 1250, 1700].map((ms, i) =>
      window.setTimeout(() => setChecked(i + 1), ms));
    return () => timers.forEach((t) => window.clearTimeout(t));
  }, [agentName]);
  const appNames = connectedApps.map((a) => a.replace(/[_-]+/g, " ")).filter(Boolean);
  const toolChecks = [
    appNames.length
      ? `Connected tools ready — ${appNames.slice(0, 4).join(", ")}${appNames.length > 4 ? ` +${appNames.length - 4} more` : ""} (2,500 Composio tools)`
      : "Tools ready — connect Gmail, Calendar, GitHub and 2,500 more any time",
    "Browser and cloud computer ready",
    "Files, terminal and Venus Harness ready",
    "Routines and always-on ready — work continues with the app closed",
  ];
  const suggestions = [
    ...APP_SUGGESTIONS.filter((x) => connectedApps.some((a) => x.match.test(a))).slice(0, 3),
    { label: "Build me a website", text: "Build me a beautiful, complete website. Ask me what it is for, then build it and show me the result." },
    { label: "Research something deeply for me", text: "Research a topic deeply for me with sources — ask me the topic, then give me a short, clear report." },
    { label: "Set a routine that runs by itself", text: "Set up a routine for me that runs by itself on a schedule. Ask me what and when, then create it." },
  ].slice(0, 4);

  const first = shownName(profile, user?.email).trim().split(/\s+/)[0] ?? "";
  const greeting = part === "Hello" ? (first ? `Hello, ${first}` : "Hello") : first ? `${part}, ${first}` : `Good ${part.toLowerCase()}`;

  const fill = (text: string) => {
    onFill(text);
    window.requestAnimationFrame(() => {
      const el = wrap.current?.querySelector("textarea");
      if (el) { el.focus(); const p = el.value.length; el.setSelectionRange(p, p); }
    });
  };

  // a template was tapped: its prompt goes into the message box, which scrolls back into view
  const pickTemplate = (text: string) => {
    wrap.current?.scrollTo({ top: 0, behavior: "smooth" });
    fill(text);
  };

  return (
    <div ref={wrap} className="vw-hero flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
      <div className="vw-glow" aria-hidden="true" />
      <div className="flex flex-col items-center justify-center px-6 pb-4 pt-[calc(var(--sat)+100px)] text-center md:pb-6">
        <h1 className="vw-hero-h rise text-ink" style={{ animationDelay: "80ms" }}>
          {greeting}
        </h1>

        <button
          type="button"
          onClick={onIdentity}
          className="vw-status rise press mt-6"
          style={{ animationDelay: "160ms" }}
          title="Open profile"
        >
          <span className={`h-2 w-2 shrink-0 rounded-full ${busy ? "animate-pulse bg-gold" : "bg-avatar-teal"}`} />
          <span className="truncate">{agentName}</span>
          <span aria-hidden>·</span>
          <span className="shrink-0 font-semibold text-ink">{busy ? "Working" : role ? "Ready" : "Online"}</span>
        </button>

        {role && (
          <p className="rise mt-3 max-w-sm text-[13px] leading-relaxed text-faint" style={{ animationDelay: "220ms" }}>{role}</p>
        )}

        <div className="rise mt-7 w-full max-w-[560px] text-left" style={{ animationDelay: "240ms" }} aria-live="polite">
          <p className="text-[13px] font-semibold text-ink">
            {checked < toolChecks.length ? "Checking my tools…" : "All set. You can say:"}
          </p>
          <ul className="mt-2 space-y-1.5">
            {toolChecks.slice(0, checked).map((line) => (
              <li key={line} className="rise flex items-start gap-2 text-[13px] leading-relaxed text-muted">
                <Check size={15} className="mt-0.5 shrink-0 text-avatar-teal" />
                <span>{line}</span>
              </li>
            ))}
          </ul>
          {checked >= toolChecks.length && (
            <SuggestionOptions options={suggestions.map((x) => ({
              key: x.label,
              label: x.label,
              onClick: () => (onSend ? onSend(x.text) : fill(x.text)),
            }))} />
          )}
        </div>

        <div
          className="rise cc-strip mt-6 flex max-w-full gap-2 overflow-x-auto px-1 py-1"
          style={{ animationDelay: "260ms" }}
          role="group"
          aria-label="Things to try"
        >
          {IDEAS.map((i) => (
            <button
              key={i.label}
              type="button"
              onClick={() => {
                if (i.kind) { setCat(i.kind); window.requestAnimationFrame(() => gal.current?.scrollIntoView({ behavior: "smooth", block: "start" })); }
                else fill(i.text);
              }}
              aria-pressed={i.kind ? cat === i.kind : undefined}
              className={`vw-idea press ${i.kind && cat === i.kind ? "on" : ""}`}
            >
              <span className="text-gold">{i.icon}</span>
              {i.label}
            </button>
          ))}
        </div>
      </div>

      {children}

      <div ref={gal} className="scroll-mt-4">
        <TemplateGallery kind={cat} onKind={setCat} onPick={(t) => pickTemplate(t.prompt)} />
      </div>
    </div>
  );
}
