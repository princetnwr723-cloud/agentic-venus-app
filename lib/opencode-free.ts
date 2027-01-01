"use client";
// OpenCode free models (Prince 1 Jan, AppuBot pattern): no account, no API
// key. The desktop app installs the official OpenCode engine on first use
// and free models run on the person's own PC. On phone/web there is no
// engine, so the honest answer is to open the PC app or add a key.
import type { DirectMsg } from "./direct-chat.ts";

export const OPENCODE_FREE_MODELS = [
  "big-pickle", "deepseek-v4.1-flash-free", "hy4-flash-free",
  "mimo-v2.6-flash-free", "nemotron-3.5-lightning-free",
];

export type OpencodeStatus = {
  installed: boolean; installing?: boolean; version?: string | null; pinned?: string;
  updateAvailable?: boolean; models?: string[]; freeModels?: string[];
};
type Bridge = {
  isDesktop?: boolean;
  opencodeStatus?: () => Promise<OpencodeStatus>;
  opencodeInstall?: () => Promise<{ ok: boolean; error?: string } & OpencodeStatus>;
  opencodeChat?: (model: string, prompt: string) => Promise<{ ok: boolean; text?: string; error?: string; model?: string }>;
  onOpencodeProgress?: (cb: (p: { phase?: string; percent?: number | null; automatic?: boolean }) => void) => void;
};
export const opencodeBridge = (): Bridge | undefined =>
  typeof window === "undefined" ? undefined : (window as unknown as { venusDesktop?: Bridge }).venusDesktop;
export const hasOpencodeEngine = () => Boolean(opencodeBridge()?.opencodeChat);

/** Transcript prompt for the one-shot engine run. Pure, tested. */
export function freeChatPrompt(messages: DirectMsg[]): string {
  const system = messages.filter((m) => m.role === "system").map((m) => m.content).filter(Boolean).join("\n\n");
  const turns = messages.filter((m) => m.role !== "system").slice(-24)
    .map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${m.content.slice(0, 6000)}`).join("\n\n");
  return [
    system,
    "You are chatting inside AgenticVenus. Answer the user's last message directly and helpfully. Do not edit files or run commands.",
    turns,
    "Assistant:",
  ].filter(Boolean).join("\n\n").slice(0, 110000);
}

export async function opencodeFreeChat(model: string, messages: DirectMsg[]): Promise<string> {
  const b = opencodeBridge();
  if (!b?.opencodeChat)
    throw new Error("Free models run in the AgenticVenus PC app, where OpenCode installs by itself — no API key needed. Open the PC app, or add your own API key in Settings here.");
  const st = await b.opencodeStatus?.().catch(() => null);
  if (!st?.installed) {
    const installed = await b.opencodeInstall?.().catch(() => null);
    if (!installed?.ok)
      throw new Error(installed?.error || "Free models could not install. Check your internet, or add your own API key in Settings.");
  }
  const models = [model, ...OPENCODE_FREE_MODELS.filter((m) => m !== model)];
  let lastError = "";
  for (const m of models.slice(0, 3)) {
    const r = await b.opencodeChat(m, freeChatPrompt(messages)).catch(() => null);
    if (r?.ok && r.text?.trim()) return r.text.trim();
    lastError = r?.error || lastError;
    if (/limit is used up/i.test(lastError)) break;
  }
  throw new Error(lastError || "The free model could not answer right now. Try again, or add your own API key in Settings.");
}
