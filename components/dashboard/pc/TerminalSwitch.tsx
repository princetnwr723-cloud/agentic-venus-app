"use client";

import { useEffect, useState } from "react";
import { isNativeShell } from "@/lib/app-home";
import AgentTerminal from "./AgentTerminal";
import TerminalTab from "./TerminalTab";

/** The Terminal tab: the agent's computer by default; the browser computer's own terminal when that computer is on. */
export default function TerminalSwitch({ chatId, apiKey, sandboxId, onBusyChange }: { chatId: string; apiKey?: string; sandboxId?: string; onBusyChange?: (busy: boolean) => void }) {
  const [browserBox, setBrowserBox] = useState(false);
  const [nativeApp, setNativeApp] = useState(false);
  useEffect(() => { setNativeApp(isNativeShell()); }, []);
  const ready = Boolean(sandboxId && (apiKey || nativeApp));
  const tab = (on: boolean) => `rounded-full px-3 py-1 text-[11px] font-medium ${on ? "bg-panel2 text-ink" : "text-muted hover:text-ink"}`;
  return (
    <div className="flex h-full min-h-0 flex-col">
      {ready && (
        <div className="flex gap-1 border-b border-line px-3 py-1.5">
          <button type="button" className={tab(!browserBox)} aria-pressed={!browserBox} onClick={() => setBrowserBox(false)}>Agent computer</button>
          <button type="button" className={tab(browserBox)} aria-pressed={browserBox} onClick={() => setBrowserBox(true)}>Browser computer</button>
        </div>
      )}
      <div className="min-h-0 flex-1">
        {(browserBox || nativeApp) && ready ? <TerminalTab key={sandboxId} apiKey={(apiKey ?? "") as string} sandboxId={sandboxId as string} onBusyChange={onBusyChange} /> : nativeApp ? <p className="p-4 text-xs text-muted">Turn the computer on first — the terminal runs on your cloud computer.</p> : <AgentTerminal key={chatId} chatId={chatId} />}
      </div>
    </div>
  );
}
