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

export type FreeChatOpts = {
  /** Harness / tool loop: reply must stay exactly one JSON object. */
  toolJson?: boolean;
  /** Harness runs exactly the chat model — never swap to another free model. */
  exactModel?: boolean;
  attempts?: number;
  retryDelayMs?: number;
  messagesForAttempt?: (attempt: number) => DirectMsg[];
  onRetry?: (info: { attempt: number; delayMs: number }) => void;
  signal?: AbortSignal;
};

/** Transcript prompt for the one-shot engine run. Pure, tested. */
export function freeChatPrompt(messages: DirectMsg[], opts?: { toolJson?: boolean }): string {
  const system = messages.filter((m) => m.role === "system").map((m) => m.content).filter(Boolean).join("\n\n");
  // Tool loops (Venus Harness, browser task) carry tool results in the
  // transcript: keep more turns and bigger results, and NEVER tell the
  // model not to edit/run — its JSON tool calls are how work happens.
  const toolJson = Boolean(opts?.toolJson) || system.includes('\"type\":\"tool\"');
  const turns = messages.filter((m) => m.role !== "system").slice(toolJson ? -40 : -24)
    .map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${m.content.slice(0, toolJson ? 12000 : 6000)}`).join("\n\n");
  return [
    system,
    toolJson
      ? "You are the model inside AgenticVenus's tool loop. Follow the system instructions exactly and reply with exactly ONE JSON object, no markdown, no extra text."
      : "You are chatting inside AgenticVenus. Answer the user's last message directly and helpfully. Do not edit files or run commands.",
    turns,
    "Assistant:",
  ].filter(Boolean).join("\n\n").slice(0, 110000);
}

export async function opencodeFreeChat(model: string, messages: DirectMsg[], opts?: FreeChatOpts): Promise<string> {
  const b = opencodeBridge();
  if (!b?.opencodeChat)
    throw new Error("Free models run in the AgenticVenus PC app, where OpenCode installs by itself — no API key needed. Open the PC app, or add your own API key in Settings here.");
  const st = await b.opencodeStatus?.().catch(() => null);
  if (!st?.installed) {
    const installed = await b.opencodeInstall?.().catch(() => null);
    if (!installed?.ok)
      throw new Error(installed?.error || "Free models could not install. Check your internet, or add your own API key in Settings.");
  }
  // Normal chat may fall to another free model; Harness (exactModel) runs
  // exactly the chat model and rides out a busy spell with backoff retry
  // on that same model, like a key model does (Prince, 1 Jan).
  const models = opts?.exactModel ? [model] : [model, ...OPENCODE_FREE_MODELS.filter((m) => m !== model)].slice(0, 3);
  const attempts = Math.max(1, opts?.attempts ?? 1);
  let lastError = "";
  for (const m of models) {
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (opts?.signal?.aborted) throw new Error("Stopped.");
      const msgs = opts?.messagesForAttempt ? opts.messagesForAttempt(attempt) : messages;
      const r = await b.opencodeChat(m, freeChatPrompt(msgs, { toolJson: opts?.toolJson })).catch(() => null);
      if (r?.ok && r.text?.trim()) return r.text.trim();
      lastError = r?.error || lastError;
      if (/limit is used up/i.test(lastError)) break;
      if (attempt < attempts - 1) {
        const delayMs = Math.min((opts?.retryDelayMs ?? 2000) * 2 ** attempt, 60_000);
        opts?.onRetry?.({ attempt: attempt + 1, delayMs });
        await new Promise((res) => setTimeout(res, delayMs));
      }
    }
    if (/limit is used up/i.test(lastError)) break;
  }
  throw new Error(lastError || "The free model could not answer right now. Try again, or add your own API key in Settings.");
}
