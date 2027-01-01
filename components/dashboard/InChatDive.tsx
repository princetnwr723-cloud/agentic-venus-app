"use client";

// In-chat Venus Dive. Tap in the composer -> the chat minimises and the same
// agent appears as a pill on the live screen, with the same task/context.
// Desktop app: the Electron overlay does the acting (desktopCapturer stream).
// Web (computer): getDisplayMedia live stream — the pill watches continuously,
// sends only the newest changed frame, guides step by step and asks approval
// before send/delete/pay (a browser cannot click your OS; the desktop app can).
// Phone/small screen: a clear "open on your computer" message.
// Finish/STOP returns to the chat and posts a short English summary.
// Frames are never stored: each frame is sent once and dropped.
import { memo, useEffect, useRef, useState } from "react";
import { Mic, Square, Waves, X } from "lucide-react";
import VenusDiveLogo from "@/components/VenusDiveLogo";
import { fetchAccess, useAccess } from "@/lib/billing-client";
import { useAuth } from "@/lib/auth-context";
import {
  diveDeviceCheck, diveSummaryMessage, diveUpsellMessage,
  inChatDiveTransition, type InChatDivePhase,
} from "@/lib/in-chat-dive-core";
import { cropForChange, frameChange, measuredFps, shouldSendFrame, type GraySample } from "@/lib/dive-live-core";
import { friendlyErrorText } from "@/lib/friendly-error";
import { diveEndFetch, divePostmanConfig, diveStepFetch } from "@/lib/dive-client";
import { useKeys } from "@/lib/keys-context";

type DiveReply = {
  status: string; annotation?: string;
  actions?: Array<{ type: string; label?: string; text?: string; name?: string }>;
  approval?: { proposed?: Array<{ type: string; label?: string }> };
  dive?: { minutesLeft: number; warn1Min: boolean; exhausted: boolean; sessionCapMinutes: number };
  error?: string;
};

declare global {
  interface Window {
    venusDesktop?: {
      isDesktop?: boolean;
      startDive?: (ctx?: unknown) => Promise<{ ok: boolean; shortcut?: string; error?: string }>;
      setDiveAuth?: (auth: { token: string; supabaseUrl: string; anonKey: string }) =>
        Promise<{ ok: boolean; error?: string }>;
      onDiveSummary?: (cb: (ev: { chatId?: string; text: string }) => void) => void;
    };
  }
}

function InChatDive({ agentName, chatId, context, draft, getContext, getDraft, members, onSummary, model, provider }: {
  agentName: string;
  /** The chat's selected model/provider — Venus Dive runs on this model
   *  (Prince, 29 Dec). Recommended models are only a recommendation. */
  model?: string;
  provider?: string;
  chatId?: string;
  context: string;
  draft: string;
  /** Smooth (31 Dec): read at tap time so typing does not re-render this button. */
  getContext?: () => string;
  getDraft?: () => string;
  /** Group chat: dive as one chosen member (same identity/context). */
  members?: Array<{ id: string; name: string }>;
  onSummary: (text: string) => void;
}) {
  const { user } = useAuth();
  const access = useAccess();
  const { customProviders } = useKeys();
  // Chat on a custom ("Add custom") provider: dive runs on that same model.
  // Its endpoint + key travel with each step (used once by the postman,
  // never stored there) because the sealed box only opens on this device.
  const custom = customProviders.find((c) => c.providerId === provider);
  const customStep = custom
    ? { apiKey: custom.apiKey, customBaseUrl: custom.baseUrl, customName: custom.name }
    : {};
  const [phase, setPhase] = useState<InChatDivePhase>("idle");
  const [note, setNote] = useState("");
  const [annotation, setAnnotation] = useState("");
  const [nextAction, setNextAction] = useState("");
  const [minutesLeft, setMinutesLeft] = useState<number | null>(null);
  const [warn, setWarn] = useState(false);
  const [speed, setSpeed] = useState<"fast" | "balanced">("fast");
  const [member, setMember] = useState<string>("");
  const [telemetry, setTelemetry] = useState<{ fps: number; ms: number | null }>({ fps: 0, ms: null });
  const [listening, setListening] = useState(false);

  const streamRef = useRef<MediaStream | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const stopRef = useRef(false);
  const sessionRef = useRef("");
  const startedRef = useRef(0);
  const workedRef = useRef(0); // asal actions hue = minute ka zikr tabhi
  const redirectRef = useRef<string | null>(null);
  const approvalRef = useRef<((ok: boolean) => void) | null>(null);
  const liveContextRef = useRef(context);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const speedRef = useRef(speed);
  speedRef.current = speed;

  const diveAs = members?.find((m) => m.id === member)?.name || agentName;

  // Desktop app: summary comes back over IPC when the overlay finishes/stops.
  useEffect(() => {
    window.venusDesktop?.onDiveSummary?.((ev) => {
      if (ev.chatId && chatId && ev.chatId !== chatId) return;
      setNote("");
      setPhase("done");
      onSummary(ev.text);
      setTimeout(() => setPhase("idle"), 400);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatId]);

  useEffect(() => () => { stopStream(); }, []);

  // Desktop app: keep the main process supplied with a fresh Firebase ID
  // token + public postman config for its own dive step calls. The token
  // lives in main-process memory only — never logged or persisted there.
  useEffect(() => {
    if (!user || !window.venusDesktop?.setDiveAuth) return;
    let live = true;
    const push = async () => {
      try {
        const token = await user.getIdToken();
        if (!live || !token) return;
        const cfg = divePostmanConfig();
        await window.venusDesktop?.setDiveAuth?.({
          token, supabaseUrl: cfg.supabaseUrl, anonKey: cfg.anonKey,
        });
      } catch {
        // Surfaced for real at tap time (fresh token + clear message);
        // a background refresh miss must not spam the chat.
      }
    };
    void push();
    const timer = setInterval(() => void push(), 10 * 60_000);
    return () => { live = false; clearInterval(timer); };
  }, [user]);

  function stopStream() {
    stopRef.current = true;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  }

  async function endSession(outcome: "done" | "stopped" | "blocked" | "error", detail?: string) {
    stopStream();
    const mins = workedRef.current > 0 && startedRef.current ? (Date.now() - startedRef.current) / 60000 : 0;
    if (sessionRef.current) {
      const sessionId = sessionRef.current;
      sessionRef.current = "";
      // App shell -> postman, website -> /api (lib/dive-client.ts). A
      // failed goodbye is said out loud: the server session expires on
      // its own, but minutes may take a moment to settle.
      void diveEndFetch(sessionId)
        .then((r) => { if (!r.ok) setNote("Venus Dive ended, but the final minutes could not be saved just now. They settle on their own shortly."); })
        .catch(() => setNote("Venus Dive ended, but the final minutes could not be saved just now. They settle on their own shortly."));
    }
    setPhase((p) => inChatDiveTransition(p === "idle" ? "diving" : p, "finish"));
    onSummary(diveSummaryMessage({ agentName: diveAs, outcome, detail, minutesUsed: mins }));
    setNote("");
    setPhase("idle");
    setAnnotation(""); setNextAction("");
  }

  async function tap() {
    if (phase !== "idle" && phase !== "done") return;
    setPhase("checking");
    setNote("");
    const isDesktop = Boolean(window.venusDesktop?.isDesktop);
    const check = diveDeviceCheck({
      width: window.innerWidth,
      hasDisplayMedia: Boolean(navigator.mediaDevices?.getDisplayMedia),
      isDesktopApp: isDesktop,
    });
    if (!check.ok) {
      setPhase(inChatDiveTransition("checking", "phone"));
      setNote(check.message);
      return;
    }
    // Minutes check (server re-checks on every step; this is the friendly gate).
    if (user) {
      const fresh = await fetchAccess(user.uid, { fresh: true }).catch(() => {
        setNote("Could not check your Venus Dive minutes just now — starting anyway; the server checks on every step.");
        return null;
      });
      // Owner par minute gate kabhi nahi (server bhi owner ko nahi rokta).
      const left = fresh?.owner ? null : fresh?.limits?.dive.inChat.minutesLeft;
      if (left !== null && left !== undefined && left <= 0) {
        setPhase(inChatDiveTransition("checking", "minutes-exhausted"));
        setNote(diveUpsellMessage());
        return;
      }
      if (left !== null && left !== undefined) setMinutesLeft(left);
    }
    const command = (getDraft ? getDraft() : draft).trim() || "Help me with what is on my screen. Ask me if you need anything.";
    liveContextRef.current = getContext ? getContext() : context;
    if (isDesktop) {
      // Desktop app: the Electron overlay does the acting. Any failure is
      // shown here in plain English — never silently swallowed and never
      // a quiet fall-through to the web stream (that hid the real error
      // and asked for screen share inside the app instead).
      if (!window.venusDesktop?.startDive) {
        setPhase("idle");
        setNote("Venus Dive is not available in this desktop build. Update AgenticVenus, then tap Venus Dive again.");
        return;
      }
      if (!user) {
        setPhase("idle");
        setNote("Sign in to AgenticVenus first, then tap Venus Dive again.");
        return;
      }
      try {
        const token = await user.getIdToken();
        const cfg = divePostmanConfig();
        if (!cfg.configured && provider !== "opencodefree") {
          setPhase("idle");
          setNote("Venus Dive is not set up in this app build yet. Owner: finish the Supabase postman setup, then reopen the app.");
          return;
        }
        const auth = await window.venusDesktop.setDiveAuth?.({
          token, supabaseUrl: cfg.supabaseUrl, anonKey: cfg.anonKey,
        });
        if (auth && !auth.ok) {
          setPhase("idle");
          setNote(auth.error || "Venus Dive could not sign in to the postman. Sign in again, then tap Venus Dive.");
          return;
        }
        // Same agent, same context: the overlay pill opens and runs,
        // the chat minimises, summary returns here.
        const r = await window.venusDesktop.startDive({
          bucket: "in-chat", chatId, agentName: diveAs, context: liveContextRef.current, command,
          model: model || "", provider: provider || "",
          ...customStep,
        });
        if (r?.ok) {
          setPhase("diving");
          setNote(`${diveAs} is on your screen. Finish or STOP there and the summary lands here.`);
          return;
        }
        setPhase("idle");
        setNote(r?.error || "Venus Dive could not start on this computer. Close and reopen AgenticVenus, then try again.");
        return;
      } catch (e) {
        setPhase("idle");
        setNote(friendlyErrorText(e, "Venus Dive could not start on this computer. Close and reopen AgenticVenus, then try again."));
        return;
      }
    }
    if (provider === "opencodefree") {
      // Free engine sirf PC app me hai; web par saaf bolo, chup-chaap
      // dusra model kabhi nahi (exact chat model rule).
      setPhase("idle");
      setNote("This chat runs on a free model, which lives in the AgenticVenus PC app. Open this chat in the PC app to dive, or pick a key model here.");
      return;
    }
    await startWebDive(command);
  }

  async function startWebDive(command: string) {
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: speedRef.current === "fast" ? 10 : 5 }, audio: false,
      });
    } catch {
      setPhase("idle");
      setNote("Screen sharing was cancelled. Tap Venus Dive and choose your screen to start.");
      return;
    }
    streamRef.current = stream;
    stopRef.current = false;
    sessionRef.current = `inchat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    workedRef.current = 0;
    startedRef.current = Date.now();
    setPhase(inChatDiveTransition("checking", "minutes-ok"));
    setAnnotation("Live — watching your screen…");
    stream.getVideoTracks()[0]?.addEventListener("ended", () => {
      if (!stopRef.current) void endSession("stopped", "Screen sharing ended.");
    });
    void runLoop(command, stream);
  }

  async function runLoop(command: string, stream: MediaStream) {
    const video = document.createElement("video");
    video.srcObject = stream;
    video.muted = true;
    await video.play().catch(() => {});
    videoRef.current = video;
    const canvas = document.createElement("canvas");
    const sampleCanvas = document.createElement("canvas");
    const history: string[] = [];
    let prevSample: GraySample | null = null;
    let lastSendAt = 0;
    let sentBefore = false;
    let step = 0;
    const captureTimes: number[] = [];

    while (!stopRef.current) {
      const fast = speedRef.current === "fast";
      const tickMs = fast ? 200 : 400;
      const tickStart = Date.now();
      captureTimes.push(tickStart);
      if (captureTimes.length > 40) captureTimes.shift();

      // Downscaled grayscale sample for change detection (never stored/sent).
      const sw = fast ? 144 : 176;
      const sh = Math.max(1, Math.round((sw * video.videoHeight) / Math.max(1, video.videoWidth)));
      sampleCanvas.width = sw; sampleCanvas.height = sh;
      const sg = sampleCanvas.getContext("2d", { willReadFrequently: true });
      if (!sg || !video.videoWidth) { await sleep(tickMs); continue; }
      sg.drawImage(video, 0, 0, sw, sh);
      const px = sg.getImageData(0, 0, sw, sh).data;
      const gray = new Float32Array(sw * sh);
      for (let i = 0; i < sw * sh; i++) gray[i] = (px[i * 4] + px[i * 4 + 1] + px[i * 4 + 2]) / 3;
      const sample: GraySample = { data: gray, width: sw, height: sh };
      const change = frameChange(prevSample, sample, fast ? 0.0015 : 0.002);
      prevSample = sample;

      const force = Boolean(redirectRef.current);
      if (!shouldSendFrame({ change, force, sentBefore, msSinceLastSend: Date.now() - lastSendAt })) {
        setTelemetry((t) => ({ ...t, fps: measuredFps(captureTimes, Date.now()) }));
        await sleep(Math.max(0, tickMs - (Date.now() - tickStart)));
        continue;
      }

      // Latest frame only; crop to the changed region when it is localised.
      const crop = cropForChange(change.box);
      const frameW = fast ? 1280 : 1440;
      const scale = frameW / Math.max(1, video.videoWidth);
      const sx = crop ? (crop.x / 1000) * video.videoWidth : 0;
      const sy = crop ? (crop.y / 1000) * video.videoHeight : 0;
      const sWid = crop ? (crop.w / 1000) * video.videoWidth : video.videoWidth;
      const sHei = crop ? (crop.h / 1000) * video.videoHeight : video.videoHeight;
      canvas.width = Math.max(1, Math.round(sWid * scale));
      canvas.height = Math.max(1, Math.round(sHei * scale));
      const g = canvas.getContext("2d");
      if (!g) break;
      g.drawImage(video, sx, sy, sWid, sHei, 0, 0, canvas.width, canvas.height);
      const frame = canvas.toDataURL("image/jpeg", fast ? 0.58 : 0.68).split(",")[1] ?? "";
      const redirect = redirectRef.current;
      redirectRef.current = null;
      lastSendAt = Date.now();
      sentBefore = true;
      step += 1;

      let reply: DiveReply | null = null;
      const sentAt = Date.now();
      for (let attempt = 0; attempt < 4 && !reply; attempt++) {
      try {
        const r = await diveStepFetch({
          command, frame: { data: frame, mediaType: "image/jpeg" },
          bucket: "in-chat", sessionId: sessionRef.current,
          chatId: chatId || null,
          context: liveContextRef.current, agentName: diveAs, history, step,
          ...(model ? { model } : {}), ...(provider ? { provider } : {}),
          ...customStep,
          screen: { width: video.videoWidth, height: video.videoHeight },
          stream: { live: true, frameSeq: step },
          ...(redirect ? { redirect } : {}),
          ...(crop ? { crop } : {}),
          elements: [], // web has no accessibility tree; desktop bridge supplies it
        });
        const j = (await r.json().catch(() => ({}))) as DiveReply & { code?: string };
        if (!r.ok) throw Object.assign(new Error(j.error || `Venus Dive step failed (${r.status}).`), { status: r.status, code: j.code || "" });
        reply = j;
      } catch (e) {
        if (stopRef.current) return;
        // Busy model / timeout / network: khud dobara, backoff ke saath.
        // Server backup model bhi chalata hai; ye uske upar ki safety hai.
        const err = e as { status?: number; code?: string; message?: string };
        const busy = err.code === "MODEL_BUSY" || [408, 429, 502, 503, 504].includes(Number(err.status))
          || /high demand|overloaded|rate.?limit|took too long|fetch|network/i.test(err.message || "");
        if (busy && attempt < 3) {
          setAnnotation("Model busy — trying again…");
          await sleep([700, 1500, 3000][attempt] ?? 3000);
          continue;
        }
        await endSession("error", friendlyErrorText(e, "Venus Dive could not reach the server."));
        return;
      }
      }
      if (!reply) return;
      if (stopRef.current) return;
      setTelemetry({ fps: measuredFps(captureTimes, Date.now()), ms: Date.now() - sentAt });
      if (reply.dive) { setMinutesLeft(reply.dive.minutesLeft >= 9999 ? null : reply.dive.minutesLeft); setWarn(reply.dive.warn1Min); }
      if (reply.annotation) setAnnotation(reply.annotation);
      const acts = reply.actions ?? [];
      if (acts.length || reply.status === "done") workedRef.current += Math.max(1, acts.length);
      setNextAction(acts.map((a) => a.label || a.type).filter(Boolean).join(" · "));
      history.push(`${reply.annotation ?? reply.status} (${acts.map((a) => a.type).join(", ") || reply.status})`);

      if (reply.status === "done") { await endSession("done", reply.annotation); return; }
      if (reply.status === "blocked" || reply.status === "stuck") { await endSession("blocked", reply.annotation); return; }
      if (reply.status === "needs_approval") {
        setPhase((p) => inChatDiveTransition(p, "needs-approval"));
        const proposed = (reply.approval?.proposed ?? []).map((a) => a.label || a.type).join(" · ");
        setNextAction(proposed);
        const ok = await new Promise<boolean>((resolve) => { approvalRef.current = resolve; });
        approvalRef.current = null;
        if (stopRef.current) return;
        if (!ok) { await endSession("stopped", "You did not approve that step, so I stopped there."); return; }
        setPhase((p) => inChatDiveTransition(p, "approved"));
        history.push("Owner approved the proposed step and did it on screen.");
        lastSendAt = 0; // verification look right away
      }
      await sleep(fast ? 20 : 180);
    }
  }

  function voiceRedirect() {
    type Rec = {
      lang: string; interimResults: boolean;
      onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
      onend: (() => void) | null; onerror: (() => void) | null;
      start: () => void; stop: () => void;
    };
    const w = window as unknown as { SpeechRecognition?: new () => Rec; webkitSpeechRecognition?: new () => Rec };
    const SR = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!SR) { setNote("Voice is not available in this browser. Type in the chat instead."); return; }
    const r = new SR();
    r.lang = navigator.language || "en-US";
    r.interimResults = false;
    r.onresult = (e) => {
      const text = e.results[0]?.[0]?.transcript?.trim();
      if (text) { redirectRef.current = text; setAnnotation(`Got it — ${text}`); }
    };
    r.onend = () => setListening(false);
    r.onerror = () => setListening(false);
    try { r.start(); setListening(true); } catch { setListening(false); }
  }

  const diving = phase === "diving" || phase === "approval";
  // A note at idle is an error/result the person must see (desktop start
  // failure, cancelled share) — never hide it in sr-only text.
  const showPanel = (phase !== "idle" && phase !== "done") || Boolean(note);

  return (
    <>
      <div className="flex shrink-0 items-center gap-1">
        {members && members.length > 1 && (
          <select
            aria-label="Dive as which agent"
            value={member}
            onChange={(e) => setMember(e.target.value)}
            className="hidden max-w-[110px] rounded-full border border-line bg-panel2 px-2 py-1.5 text-xs text-ink sm:block"
          >
            <option value="">{agentName}</option>
            {members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        )}
        <button
          type="button"
          onClick={() => void tap()}
          disabled={diving || phase === "checking"}
          aria-label={`Venus Dive with ${diveAs}`}
          title="Venus Dive — this agent on your live screen"
          className="press flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition hover:scale-105 disabled:opacity-60 sm:h-9 sm:w-9"
        >
          {/* Prince (1 Jan): chatbox me naam nahi, sirf Venus Dive ka logo. */}
          <VenusDiveLogo size={30} />
        </button>
      </div>

      {showPanel && (
        <div className="fixed inset-x-3 top-3 z-[70] mx-auto max-w-xl rounded-3xl border border-teal-300/40 bg-[#07131f]/95 p-4 text-white shadow-2xl backdrop-blur sm:inset-x-0" role="status" aria-label="Venus Dive">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-teal-300 to-cyan-500 text-[#04241f]">
              <Waves size={18} />
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold">{diveAs} · Venus Dive</p>
              <p className="truncate text-xs text-white/60">
                {diving
                  ? `Live screen · ${telemetry.fps} fps${telemetry.ms !== null ? ` · ${telemetry.ms} ms response` : ""}${minutesLeft !== null ? ` · ${Math.max(0, Math.round(minutesLeft))} min left` : ""}`
                  : phase === "checking" ? "Checking your computer and minutes…" : "Venus Dive"}
              </p>
            </div>
            {diving && (
              <>
                <div className="flex rounded-full border border-white/15 p-0.5 text-[11px]">
                  {(["fast", "balanced"] as const).map((s) => (
                    <button key={s} type="button" onClick={() => setSpeed(s)}
                      className={`rounded-full px-2.5 py-1 capitalize ${speed === s ? "bg-teal-400 font-semibold text-[#04241f]" : "text-white/70"}`}>
                      {s}
                    </button>
                  ))}
                </div>
                <button type="button" onClick={voiceRedirect} aria-label="Speak to redirect"
                  className={`flex h-9 w-9 items-center justify-center rounded-full ${listening ? "animate-pulse bg-red-500" : "bg-white/10"}`}>
                  <Mic size={16} />
                </button>
                <button type="button" onClick={() => void endSession("stopped")}
                  className="flex h-10 items-center gap-1.5 rounded-full bg-red-600 px-4 text-sm font-bold text-white hover:bg-red-500">
                  <Square size={14} /> STOP
                </button>
              </>
            )}
            {!diving && (
              <button type="button" aria-label="Close" onClick={() => { setPhase("idle"); setNote(""); }}
                className="flex h-8 w-8 items-center justify-center rounded-full bg-white/10">
                <X size={15} />
              </button>
            )}
          </div>

          {warn && diving && (
            <p className="mt-2 rounded-xl bg-amber-500/20 px-3 py-2 text-xs text-amber-200">
              1 minute of dive time left — I will finish the current step, then stop cleanly.
            </p>
          )}
          {note && <p className="mt-2.5 text-sm leading-relaxed text-white/85">{note}</p>}
          {diving && annotation && <p className="mt-2.5 text-sm leading-relaxed">{annotation}</p>}
          {diving && nextAction && phase !== "approval" && (
            <p className="mt-1 text-xs text-teal-200">Next: {nextAction}</p>
          )}
          {phase === "approval" && (
            <div className="mt-3 rounded-2xl border border-amber-300/40 bg-amber-500/10 p-3">
              <p className="text-sm">This step sends, deletes or pays. Approve it first{nextAction ? `: ${nextAction}` : ""}.</p>
              <div className="mt-2.5 flex gap-2">
                <button type="button" onClick={() => approvalRef.current?.(true)}
                  className="rounded-full bg-teal-400 px-4 py-2 text-sm font-semibold text-[#04241f]">Approve</button>
                <button type="button" onClick={() => approvalRef.current?.(false)}
                  className="rounded-full border border-white/25 px-4 py-2 text-sm">Stop here</button>
              </div>
            </div>
          )}
          {phase === "exhausted" && (
            <a href="/pricing" className="mt-3 inline-block rounded-full bg-white px-4 py-2 text-sm font-semibold text-[#07131f]">
              Start for $1
            </a>
          )}
          {diving && (
            <p className="mt-2 text-[11px] text-white/45">
              Frames are watched live and never stored. In the desktop app {diveAs} clicks and types for you; in the browser it guides you step by step.
            </p>
          )}
        </div>
      )}
      {access?.limits && phase === "idle" && note && (
        <p className="sr-only" role="status">{note}</p>
      )}
      {/* note panel above is the visible copy; sr-only keeps it announced */}
    </>
  );
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export default memo(InChatDive);
