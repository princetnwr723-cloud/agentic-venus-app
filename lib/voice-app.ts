"use client";
// Voice call INSIDE the app (Part 3, 26 Dec 2026). No server call is faked:
//  - hearing: phone mic. With the user's own OpenAI key, speech goes direct
//    to OpenAI Whisper; without it, the phone's own SpeechRecognition is used
//    where the device really has it; otherwise typing stays and we say so.
//  - thinking: direct model call with the user's own key (same as chat).
//  - speaking: OpenAI TTS with the user's key when present, else device TTS.
//  - tools: postman /tools with the same approval gate as chat. Writes ask.
//  - the finished call is recorded through postman /voice (transcript only).
import { listChats } from "@/lib/chats";
import { directChat, DIRECT_PLAN_PROVIDERS, type DirectMsg } from "@/lib/direct-chat";
import { loadBrain, brainPrompt } from "@/lib/brain";
import { postmanFetch } from "@/lib/postman-client";
import { PROVIDERS, type ProviderId } from "@/lib/providers";
import { isCustomProviderId, type CustomProvider } from "@/lib/custom-provider-core.mjs";

export type VoicePending = { name: string; args: Record<string, unknown>; summary: string };
export type VoiceTurnResult = {
  say: string; pending: VoicePending | null; todos: string[]; hangup: boolean;
  audio?: { b64: string; mime: string } | null;
};
type Keys = Partial<Record<ProviderId, string>>;

export function voiceMode(keys: Keys): { hear: string; speak: string; note: string } {
  const hasOpenAi = Boolean(keys.openai);
  const deviceHear = typeof window !== "undefined" &&
    Boolean((window as unknown as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown }).SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition);
  return {
    hear: hasOpenAi ? "whisper" : deviceHear ? "device" : "type",
    speak: hasOpenAi ? "openai-tts" : "device",
    note: hasOpenAi
      ? "Voice runs in the app with your OpenAI key for hearing and speaking."
      : deviceHear
        ? "Voice runs in the app with the phone's own speech. Add an OpenAI key for better hearing and voice."
        : "This phone has no speech recognition and no OpenAI key is saved, so type below — replies are still spoken. Add an OpenAI key for full voice.",
  };
}

/** Record from the mic until silence-ish (max 30s), then Whisper with the user's key. */
export async function recordAndTranscribe(openaiKey: string, lang: string, maxMs = 30_000): Promise<string> {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined")
    throw new Error("This phone cannot record here. Type below instead.");
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true }).catch(() => {
    throw new Error("Microphone permission is needed. Allow the mic for AgenticVenus in phone Settings, then tap call again.");
  });
  try {
    const mime = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"]
      .find((m) => { try { return MediaRecorder.isTypeSupported(m); } catch { return false; } });
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    const stopped = new Promise<void>((resolve) => { rec.onstop = () => resolve(); });
    rec.start();
    // simple voice-activity stop: quiet for ~1.4s after at least 0.8s of speech
    try {
      const ctx = new AudioContext();
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      src.connect(analyser);
      const buf = new Uint8Array(analyser.fftSize);
      const t0 = Date.now();
      let spoke = false, quietSince = 0;
      await new Promise<void>((resolve) => {
        const tick = () => {
          analyser.getByteTimeDomainData(buf);
          let peak = 0;
          for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
          if (peak > 12) { spoke = true; quietSince = 0; }
          else if (spoke && !quietSince) quietSince = Date.now();
          if (Date.now() - t0 > maxMs || (spoke && quietSince && Date.now() - quietSince > 1400)) return resolve();
          setTimeout(tick, 120);
        };
        tick();
      });
      await ctx.close().catch(() => {});
    } catch { await new Promise((r) => setTimeout(r, 6000)); }
    rec.stop();
    await stopped;
    const blob = new Blob(chunks, { type: rec.mimeType || "audio/webm" });
    if (blob.size < 1200) return "";
    const form = new FormData();
    form.append("file", blob, "voice.webm");
    form.append("model", "whisper-1");
    if (lang && !lang.startsWith("en")) form.append("language", lang.slice(0, 2));
    const res = await fetch("https://api.openai.com/v1/audio/transcriptions", {
      method: "POST", headers: { Authorization: `Bearer ${openaiKey}` }, body: form,
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error("Hearing failed just now. Check your OpenAI key, or type below.");
    return String(d.text ?? "").trim();
  } finally {
    stream.getTracks().forEach((t) => t.stop());
  }
}

/** OpenAI TTS with the user's key → base64 mp3 for the call player. null = device voice. */
export async function speakWithOpenAi(openaiKey: string, text: string): Promise<{ b64: string; mime: string } | null> {
  try {
    const res = await fetch("https://api.openai.com/v1/audio/speech", {
      method: "POST",
      headers: { Authorization: `Bearer ${openaiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "tts-1", voice: "alloy", input: text.slice(0, 1200), response_format: "mp3" }),
    });
    if (!res.ok) return null;
    const buf = new Uint8Array(await res.arrayBuffer());
    let bin = "";
    for (let i = 0; i < buf.length; i += 8192) bin += String.fromCharCode(...buf.slice(i, i + 8192));
    return { b64: btoa(bin), mime: "audio/mpeg" };
  } catch { return null; }
}

const TOOL_RE = /```tool\s*(\{[\s\S]*?\})\s*```/;

async function callTool(chatId: string, name: string, args: Record<string, unknown>, approved: boolean) {
  const res = await postmanFetch("/tools", { action: "call", chatId, name, args, approved });
  const d = await res.json().catch(() => ({}));
  return d as { ok?: boolean; text?: string; needsApproval?: { summary?: string } };
}

/** One voice turn in the app. Mirrors the website call shape {say,pending,todos,hangup,audio}. */
export async function voiceTurn(o: {
  uid: string; chatId: string; agentName: string; apiKeys: Keys;
  customProviders?: CustomProvider[];
  payload: Record<string, unknown>; history: Array<{ role: string; content: string }>;
}): Promise<VoiceTurnResult> {
  const chats = await listChats(o.uid).catch(() => []);
  const chat = chats.find((c) => c.id === o.chatId) ?? chats[0];
  const chatId = chat?.id ?? o.chatId;
  let provider = (chat?.provider ?? "openai") as ProviderId;
  let model = chat?.model ?? "";
  const customOf = (p: ProviderId) => {
    const c = (o.customProviders ?? []).find((x) => x.providerId === p);
    return c ? { name: c.name, baseUrl: c.baseUrl } : undefined;
  };
  if (DIRECT_PLAN_PROVIDERS.includes(provider) || !o.apiKeys[provider] ||
      (isCustomProviderId(provider) && !customOf(provider))) {
    const fallback = (Object.keys(o.apiKeys) as ProviderId[])
      .find((p) => o.apiKeys[p] && !DIRECT_PLAN_PROVIDERS.includes(p) && !isCustomProviderId(p));
    if (!fallback)
      return { say: "Add your AI key in Settings first, then call me again. Voice runs with your own key.",
        pending: null, todos: [], hangup: false, audio: null };
    provider = fallback;
    model = PROVIDERS.find((p) => p.id === provider)?.models[0] ?? "";
  }
  const apiKey = String(o.apiKeys[provider]);
  const brain = chatId ? await loadBrain({ uid: o.uid, chatId }).catch(() => null) : null;
  const specsRes = chatId ? await postmanFetch("/tools", { action: "list", chatId }).catch(() => null) : null;
  const specs = specsRes ? ((await specsRes.json().catch(() => ({}))).specs ?? []) as Array<{ name: string; description?: string; params?: string }> : [];
  const system = [
    `You are ${o.agentName}, the user's coworker, on a voice call in the AgenticVenus app.`,
    "Speak in short, warm, plain sentences (1-3). No markdown, no lists, no emoji. Reply in the user's language.",
    "Never pay, send, post or delete anything without the owner's spoken yes. The approval card handles that.",
    specs.length
      ? "Tools you may use (one at a time). To use one, reply with ONLY a fenced block: ```tool {\"name\":\"...\",\"args\":{...}} ```\n" +
        specs.slice(0, 60).map((s) => `- ${s.name} (${s.params ?? ""}) ${String(s.description ?? "").slice(0, 120)}`).join("\n")
      : "No tools are connected in this chat yet; answer from what you know and say so plainly.",
    brain ? brainPrompt(brain, String(o.payload.text ?? "")) : "",
  ].join("\n");
  const messages: DirectMsg[] = [{ role: "system", content: system }];
  for (const h of o.history.slice(-12))
    messages.push({ role: h.role === "assistant" ? "assistant" : "user", content: String(h.content).slice(0, 1200) });

  const approve = o.payload.approve as { name?: string; args?: Record<string, unknown> } | undefined;
  const deny = typeof o.payload.deny === "string" ? o.payload.deny : "";
  if (approve?.name) {
    const r = await callTool(chatId, approve.name, approve.args ?? {}, true);
    messages.push({ role: "user", content: `The owner said yes. Tool ${approve.name} result: ${String(r.text ?? (r.ok ? "done" : "failed")).slice(0, 2000)}. Tell the owner the result in one or two spoken sentences.` });
  } else if (deny) {
    messages.push({ role: "user", content: `The owner said no to ${deny}. Acknowledge briefly and ask what else.` });
  } else if (o.payload.first) {
    messages.push({ role: "user", content: "The call just connected. Greet the owner in one short sentence and ask what to do." });
  } else {
    messages.push({ role: "user", content: String(o.payload.text ?? "").slice(0, 2000) });
  }

  let say = "";
  let pending: VoicePending | null = null;
  for (let round = 0; round < 4; round++) {
    say = (await directChat({ provider, apiKey, model, messages, custom: customOf(provider) })).trim();
    const m = TOOL_RE.exec(say);
    if (!m) break;
    let parsed: { name?: string; args?: Record<string, unknown> } = {};
    try { parsed = JSON.parse(m[1]); } catch { break; }
    if (!parsed.name) break;
    const r = await callTool(chatId, parsed.name, parsed.args ?? {}, false);
    if (r.needsApproval) {
      pending = { name: parsed.name, args: parsed.args ?? {},
        summary: String(r.needsApproval.summary ?? `Run ${parsed.name}?`) };
      say = `I need your okay first: ${pending.summary}`;
      break;
    }
    messages.push({ role: "assistant", content: say });
    messages.push({ role: "user", content: `Tool ${parsed.name} result: ${String(r.text ?? (r.ok ? "done" : "failed")).slice(0, 2000)}. Continue speaking to the owner.` });
    say = "";
  }
  if (!say) say = "Done. Anything else?";
  const hangup = /\b(bye|goodbye|hang up|end the call)\b/i.test(String(o.payload.text ?? ""));
  const audio = o.apiKeys.openai ? await speakWithOpenAi(String(o.apiKeys.openai), say) : null;
  return { say: say.replace(TOOL_RE, "").trim() || "Done.", pending, todos: [], hangup, audio };
}
