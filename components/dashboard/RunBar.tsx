"use client";

// The working indicator (Prince approved the demo v2, 30 Dec 2026, video
// jaisa): the old dots pill is gone. While the agent works the chat shows
// ONE status line — the animation of the work itself (Exploring, Drafting
// with the pen really writing, Searching, Building, Sending...) plus its
// name — completed steps stay as tick lines, and an approval becomes the
// "Needs your OK" card (Send it / Review first) inside the chat.
import { useEffect, useRef, useState } from "react";
import { beginActivity } from "@/lib/avatar-activity";
import { useAgentShown } from "@/lib/dock";
import { approvalPrimary, runStatus, tickSteps, type RunKind } from "@/lib/runbar-status";

export const RUNBAR_CSS = `
.rb-in{animation:rb-in .45s cubic-bezier(.2,.8,.2,1) both}
@keyframes rb-in{from{opacity:0;transform:translateY(10px) scale(.985)}to{opacity:1;transform:none}}
.rb-status{display:flex;align-items:center;gap:9px;padding:4px 2px;color:#a7a7ae;font-size:13.5px;font-weight:500}
.rb-shimmer{background:linear-gradient(90deg,#8b8a90 35%,#f1f0ec 50%,#8b8a90 65%);background-size:200% 100%;-webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent;animation:rb-shim 1.8s linear infinite}
@keyframes rb-shim{from{background-position:200% 0}to{background-position:-200% 0}}
.rb-ic{width:24px;height:24px;flex:none;display:flex;align-items:center;justify-content:center;position:relative;color:#3fc9ae}
.rb-ticks{width:fit-content;background:rgba(255,255,255,.055);border:1px solid rgba(255,255,255,.05);border-radius:14px;padding:9px 13px;font-size:13.5px;line-height:1.75;color:#d8d8dc}
.rb-tick{color:#3fc9ae;font-weight:700;margin-right:7px;display:inline-block;animation:rb-pop .4s cubic-bezier(.2,1.6,.4,1) both}
@keyframes rb-pop{from{transform:scale(0)}to{transform:scale(1)}}
.rb-ok{width:fit-content;max-width:94%}
.rb-ok small{display:block;color:#8b8a90;font-size:11.5px;font-weight:600;letter-spacing:.02em;margin-bottom:5px}
.rb-ok b{display:block;font-size:15px;font-weight:650}
.rb-ok span{display:block;color:#a7a7ae;font-size:13px;margin-top:2px}
.rb-btns{display:flex;gap:14px;align-items:center;margin-top:11px}
.rb-send{background:#f3ead8;color:#171512;border-radius:999px;padding:7px 16px;font-size:13.5px;font-weight:600;animation:rb-pulseBtn 1.8s ease-in-out infinite}
.rb-review{color:#d8d8dc;font-size:13.5px;font-weight:550}
@keyframes rb-pulseBtn{0%,100%{transform:scale(1)}50%{transform:scale(1.045)}}
.rb-wave i{width:3px;border-radius:99px;background:#111;display:block;animation:rb-wave 1s ease-in-out infinite}
/* --- har kaam ki apni animation, v2 best --- */
.rb-ic{filter:drop-shadow(0 0 6px rgba(63,201,174,.35))}
.rb-status .rb-ic{width:34px;height:26px}
/* Thinking: teen dot saans lete hue, beech wala bada */
@keyframes rb-think{0%,100%{transform:translateY(0) scale(.75);opacity:.35}35%{transform:translateY(-5px) scale(1.15);opacity:1}60%{transform:translateY(1px) scale(.9);opacity:.7}}
.rb-dots{display:flex;gap:4px;align-items:center}.rb-dots i{width:6.5px;height:6.5px;border-radius:99px;background:linear-gradient(135deg,#5eead4,#14b8a6);animation:rb-think 1.35s cubic-bezier(.45,0,.25,1) infinite}
/* Exploring: radar sweep + blip */
@keyframes rb-radar{to{transform:rotate(360deg)}}
@keyframes rb-blip{0%,55%{opacity:0;transform:scale(.4)}70%{opacity:1;transform:scale(1.25)}100%{opacity:0;transform:scale(.7)}}
.rb-radar{width:21px;height:21px;border-radius:99px;border:1.6px solid rgba(63,201,174,.35);position:relative;overflow:hidden;background:radial-gradient(circle,rgba(63,201,174,.12) 0 32%,transparent 33%),radial-gradient(circle,transparent 0 62%,rgba(63,201,174,.18) 63% 66%,transparent 67%)}
.rb-radar:before{content:"";position:absolute;inset:0;border-radius:99px;background:conic-gradient(from 0deg,rgba(63,201,174,.75),rgba(63,201,174,.12) 70deg,transparent 95deg);animation:rb-radar 1.9s linear infinite}
.rb-radar:after{content:"";position:absolute;right:3.5px;top:4.5px;width:4.5px;height:4.5px;border-radius:99px;background:#5eead4;animation:rb-blip 1.9s ease-out infinite}
/* Searching: magnifier gol ghumta, andar chamak */
@keyframes rb-seek{0%,100%{transform:translate(-2.6px,1.8px) rotate(-7deg)}25%{transform:translate(1.8px,2.6px) rotate(3deg)}50%{transform:translate(2.6px,-1.8px) rotate(8deg)}75%{transform:translate(-1.8px,-2.6px) rotate(-3deg)}}
@keyframes rb-spark{0%,100%{opacity:.15;transform:scale(.6)}50%{opacity:1;transform:scale(1.15)}}
.rb-search{animation:rb-seek 2.1s cubic-bezier(.45,0,.25,1) infinite}
.rb-search .sp{transform-origin:10.5px 10.5px;animation:rb-spark 2.1s ease-in-out infinite}
/* Reading: highlight line-dar-line neeche utarta */
@keyframes rb-readline{0%{transform:scaleX(.15);opacity:.25}18%{transform:scaleX(1);opacity:1}82%{transform:scaleX(1);opacity:1}100%{transform:scaleX(.15);opacity:.25}}
.rb-read{display:flex;flex-direction:column;gap:4px;width:19px}.rb-read i{height:2.6px;border-radius:99px;background:linear-gradient(90deg,#14b8a6,#5eead4);transform-origin:left;animation:rb-readline 2.2s cubic-bezier(.45,0,.25,1) infinite}
/* Drafting: pen asal me likhta hai, syahi ki line banti hai */
.rb-draft{position:relative;width:34px;height:24px;flex:none;overflow:visible}
.rb-draft .rule{position:absolute;left:1px;right:1px;height:1.4px;border-radius:99px;background:rgba(255,255,255,.14)}
.rb-draft svg.ink{position:absolute;inset:0;overflow:visible}
.rb-draft .ink path{fill:none;stroke:#5eead4;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
@keyframes rb-ink1{0%{stroke-dashoffset:46}42%,86%{stroke-dashoffset:0}100%{stroke-dashoffset:46}}
@keyframes rb-ink2{0%,46%{stroke-dashoffset:34}78%,86%{stroke-dashoffset:0}100%{stroke-dashoffset:34}}
.rb-draft .ink .l1{stroke-dasharray:46;animation:rb-ink1 2.6s cubic-bezier(.5,.05,.3,1) infinite}
.rb-draft .ink .l2{stroke-dasharray:34;animation:rb-ink2 2.6s cubic-bezier(.5,.05,.3,1) infinite}
@keyframes rb-penmove{0%{transform:translate(-1px,3px) rotate(0deg);opacity:0}6%{opacity:1}10%{transform:translate(4px,0px) rotate(-4deg)}20%{transform:translate(9px,4px) rotate(3deg)}30%{transform:translate(15px,0px) rotate(-4deg)}42%{transform:translate(21px,3px) rotate(2deg)}50%{transform:translate(-1px,12px) rotate(0deg)}60%{transform:translate(5px,9px) rotate(-4deg)}70%{transform:translate(11px,13px) rotate(3deg)}78%{transform:translate(16px,11px) rotate(0deg)}84%{transform:translate(16px,9px) rotate(-10deg);opacity:1}92%,100%{transform:translate(17px,6px) rotate(-16deg);opacity:0}}
.rb-draft .pen{position:absolute;left:-3px;top:-8px;width:20px;height:20px;z-index:2;animation:rb-penmove 2.6s cubic-bezier(.5,.05,.3,1) infinite;filter:drop-shadow(0 1px 2px rgba(0,0,0,.5))}
/* Building: block ek-ek karke judte */
@keyframes rb-block{0%{transform:translateY(-7px) scale(.7);opacity:0}22%,78%{transform:translateY(0) scale(1);opacity:1}100%{transform:translateY(0) scale(1);opacity:0}}
.rb-blocks{position:relative;width:23px;height:23px}
.rb-blocks i{position:absolute;width:10px;height:10px;border-radius:3px;animation:rb-block 2.3s cubic-bezier(.34,1.4,.4,1) infinite}
.rb-blocks .b1{left:0;bottom:0;background:#14b8a6}
.rb-blocks .b2{right:0;bottom:0;background:#22c55e;animation-delay:.32s}
.rb-blocks .b3{left:6.5px;bottom:11px;background:#5eead4;animation-delay:.64s}
/* Checking: shield banta, phir tick */
@keyframes rb-shield{0%{stroke-dashoffset:64}45%,100%{stroke-dashoffset:0}}
@keyframes rb-check{0%,38%{stroke-dashoffset:26;opacity:0}45%{opacity:1}72%,100%{stroke-dashoffset:0;opacity:1}}
.rb-check .sh{stroke-dasharray:64;animation:rb-shield 2.2s cubic-bezier(.5,0,.25,1) infinite}
.rb-check .ck{stroke-dasharray:26;animation:rb-check 2.2s cubic-bezier(.5,0,.25,1) infinite}
/* Browsing: globe ki meridian ghoomti */
@keyframes rb-meridian{0%{transform:scaleX(1)}50%{transform:scaleX(.12)}100%{transform:scaleX(-1)}}
.rb-globe .mer{transform-origin:12px 12px;animation:rb-meridian 1.9s cubic-bezier(.45,0,.25,1) infinite alternate}
/* Coding: bracket saans, cursor blink, dot type */
@keyframes rb-bracket{0%,100%{transform:translateX(0)}50%{transform:translateX(-1.6px)}}
@keyframes rb-bracket2{0%,100%{transform:translateX(0)}50%{transform:translateX(1.6px)}}
@keyframes rb-blink{0%,45%{opacity:1}50%,95%{opacity:0}}
.rb-code .bl{animation:rb-bracket 1.8s ease-in-out infinite}
.rb-code .br{animation:rb-bracket2 1.8s ease-in-out infinite}
.rb-cursor{animation:rb-blink 1s steps(1) infinite}
/* Planning: tick ek-ek karke lagte */
@keyframes rb-plantick{0%,12%{opacity:.2;transform:scale(.6)}30%,86%{opacity:1;transform:scale(1.1)}100%{opacity:.2;transform:scale(.6)}}
.rb-plan .pt{transform-origin:center;animation:rb-plantick 2.4s cubic-bezier(.34,1.4,.4,1) infinite}
/* Sending: plane udta, peeche trail */
@keyframes rb-fly{0%{transform:translate(-4px,4px) rotate(-4deg) scale(.85);opacity:0}22%{opacity:1}72%{transform:translate(3.5px,-3.5px) rotate(5deg) scale(1.05);opacity:1}100%{transform:translate(6px,-6px) rotate(9deg) scale(.9);opacity:0}}
@keyframes rb-trail{0%{stroke-dashoffset:30;opacity:0}30%{opacity:.8}80%,100%{stroke-dashoffset:0;opacity:0}}
.rb-send-ic{position:relative;width:24px;height:24px}
.rb-send-ic .plane{position:absolute;inset:0;animation:rb-fly 2.1s cubic-bezier(.45,0,.25,1) infinite}
.rb-send-ic .trail path{stroke-dasharray:30;animation:rb-trail 2.1s ease-out infinite}
/* Listening: waveform naram lehron me */
@keyframes rb-wave2{0%,100%{transform:scaleY(.35)}50%{transform:scaleY(1)}}
.rb-listen{display:flex;gap:3px;align-items:center;height:21px}.rb-listen i{width:3.4px;border-radius:99px;background:linear-gradient(180deg,#5eead4,#14b8a6);animation:rb-wave2 1.15s cubic-bezier(.45,0,.25,1) infinite}
/* Uploading: teer upar, neeche progress bhar ti */
@keyframes rb-up2{0%{transform:translateY(3px);opacity:.55}45%{transform:translateY(-3px);opacity:1}70%,100%{transform:translateY(-3px);opacity:0}}
@keyframes rb-prog{0%{transform:scaleX(.08)}72%,100%{transform:scaleX(1)}}
.rb-upload{position:relative;width:22px;height:24px}
.rb-upload .arr{animation:rb-up2 1.9s cubic-bezier(.45,0,.25,1) infinite}
.rb-upload .bar{position:absolute;left:1px;right:1px;bottom:0;height:3px;border-radius:99px;background:rgba(63,201,174,.22);overflow:hidden}
.rb-upload .bar i{display:block;height:100%;border-radius:99px;background:#3fc9ae;transform-origin:left;animation:rb-prog 1.9s cubic-bezier(.45,0,.25,1) infinite}
/* Fixing: gear ghoomta, wrench kas ta */
@keyframes rb-gear{to{transform:rotate(360deg)}}
@keyframes rb-wrench2{0%,100%{transform:rotate(-16deg)}45%{transform:rotate(22deg)}62%{transform:rotate(14deg)}}
.rb-fix{position:relative;width:24px;height:24px}
.rb-fix .gear{position:absolute;inset:2px;opacity:.4;animation:rb-gear 3.4s linear infinite}
.rb-fix .wr{position:absolute;inset:0;animation:rb-wrench2 1.6s cubic-bezier(.45,0,.25,1) infinite;transform-origin:70% 30%}
/* Done: gola banta, tick pop */
@keyframes rb-donering{0%{stroke-dashoffset:63;transform:rotate(-90deg)}45%,100%{stroke-dashoffset:0;transform:rotate(-90deg)}}
@keyframes rb-doneck{0%,40%{stroke-dashoffset:24;opacity:0;transform:scale(.7)}55%{opacity:1}72%{transform:scale(1.18)}88%,100%{stroke-dashoffset:0;opacity:1;transform:scale(1)}}
.rb-done2 .ring{stroke-dasharray:63;transform-origin:12px 12px;animation:rb-donering 2.2s cubic-bezier(.5,0,.25,1) infinite}
.rb-done2 .ck{stroke-dasharray:24;transform-origin:12px 12px;animation:rb-doneck 2.2s cubic-bezier(.34,1.4,.4,1) infinite}
html[data-theme="light"] .rb-status{color:#5c5c63}
html[data-theme="light"] .rb-shimmer{background:linear-gradient(90deg,#8b8a90 35%,#171512 50%,#8b8a90 65%);background-size:200% 100%;-webkit-background-clip:text;background-clip:text}
html[data-theme="light"] .rb-ticks{background:rgba(0,0,0,.045);border-color:rgba(0,0,0,.06);color:#33333a}
html[data-theme="light"] .rb-ok span{color:#5c5c63}
html[data-theme="light"] .rb-review{color:#33333a}
html[data-theme="light"] .rb-send{background:#171512;color:#f3ead8}
.rb-ok-detail{margin-top:10px;max-height:16rem;overflow-y:auto;white-space:pre-wrap;word-break:break-word;border-radius:12px;padding:10px 12px;font-size:12px;line-height:1.55;background:rgba(255,255,255,.055);border:1px solid rgba(255,255,255,.06)}
html[data-theme="light"] .rb-ok-detail{background:rgba(0,0,0,.045);border-color:rgba(0,0,0,.06)}
.rb-decline{color:#f87171;font-size:13.5px;font-weight:550}
@media (prefers-reduced-motion:reduce){.rb-in,.rb-status *,.rb-tick,.rb-send{animation:none!important}}
`;

function RunIcon({ kind }: { kind: RunKind }) {
  const s = { width: 21, height: 21, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2.1, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  switch (kind) {
    case "Thinking": return <span className="rb-dots"><i /><i style={{ animationDelay: ".18s" }} /><i style={{ animationDelay: ".36s" }} /></span>;
    case "Exploring": return <span className="rb-radar" />;
    case "Searching": return <svg {...s} className="rb-search"><circle cx="10.5" cy="10.5" r="6.5" /><path d="m20 20-4.8-4.8" /><path className="sp" d="M10.5 7.2v1.6M10.5 12.2v1.6M7.2 10.5h1.6M12.2 10.5h1.6" strokeWidth="1.7" /></svg>;
    case "Reading": return <span className="rb-read"><i /><i style={{ animationDelay: ".5s", width: "82%" }} /><i style={{ animationDelay: "1s", width: "62%" }} /></span>;
    case "Drafting": return (
      <span className="rb-draft" aria-hidden>
        <span className="rule" style={{ top: 9 }} /><span className="rule" style={{ top: 18 }} />
        <svg className="ink" viewBox="0 0 34 24">
          <path className="l1" d="M2 8.5c2.5-3.5 4-3.5 5.5 0s3 3.5 5 0 3.5-3.2 5.5-.4 3.4 2.8 5.5.4 2.8-2 4.5-.5" />
          <path className="l2" d="M2 17.5c2.5-3.5 4-3.5 5.5 0s3 3.5 5 0 3.5-3.2 5.5-.4" />
        </svg>
        <svg className="pen" viewBox="0 0 24 24"><path d="M16.8 3.2 20.8 7.2 9.4 18.6l-4.6 1.2 1.2-4.6Z" fill="#f3ead8" /><path d="m14.6 5.4 4 4" stroke="#171512" strokeWidth="1.6" /><path d="M5.8 18.8 4.8 19.8l1-.2Z" fill="#3fc9ae" /></svg>
      </span>
    );
    case "Building": return <span className="rb-blocks"><i className="b1" /><i className="b2" /><i className="b3" /></span>;
    case "Checking": return <svg {...s} className="rb-check"><path className="sh" d="M12 3 5 5.8v5.4c0 4.5 3 7.6 7 9.3 4-1.7 7-4.8 7-9.3V5.8Z" /><path className="ck" d="m8.8 12 2.2 2.2 4.2-4.4" /></svg>;
    case "Browsing": return <svg {...s} className="rb-globe"><circle cx="12" cy="12" r="9" /><path d="M3 12h18" /><ellipse className="mer" cx="12" cy="12" rx="4.2" ry="9" /></svg>;
    case "Coding": return <svg {...s} className="rb-code"><path className="bl" d="m8 7-5 5 5 5" /><path className="br" d="m16 7 5 5-5 5" /><path className="rb-cursor" d="M13.2 4.5 10.8 19.5" strokeWidth="1.7" /></svg>;
    case "Planning": return <span className="rb-plan" style={{ display: "flex", flexDirection: "column", gap: 3 }}>{[0, 1, 2].map((i) => <span key={i} style={{ display: "flex", gap: 5, alignItems: "center" }}><svg className="pt" style={{ animationDelay: `${i * 0.55}s` }} width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="#3fc9ae" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round"><path d="m4.5 12.5 5 5 10-11" /></svg><span style={{ width: 14 - i * 3, height: 2.6, borderRadius: 99, background: "#6d6d75", display: "block" }} /></span>)}</span>;
    case "Sending": return <span className="rb-send-ic"><svg {...s} className="trail" style={{ position: "absolute", inset: 0 }}><path d="M3 21c5-1 9-4 12-9" strokeDasharray="1 4" opacity=".7" /></svg><svg {...s} className="plane"><path d="M21 3 10.2 13.8M21 3l-6.8 18-3.9-7.2L3 9.9Z" fill="rgba(63,201,174,.18)" /></svg></span>;
    case "Listening": return <span className="rb-listen">{[10, 18, 22, 15, 9].map((h, i) => <i key={i} style={{ height: h, animationDelay: `${i * 0.13}s` }} />)}</span>;
    case "Uploading": return <span className="rb-upload"><svg {...s} className="arr"><path d="M12 16V4m0 0L6.5 9.5M12 4l5.5 5.5" /></svg><span className="bar"><i /></span></span>;
    case "Fixing": return <span className="rb-fix"><svg {...s} className="gear"><circle cx="12" cy="12" r="3.2" /><path d="M12 2.8v3M12 18.2v3M2.8 12h3M18.2 12h3M5.5 5.5l2.1 2.1M16.4 16.4l2.1 2.1M18.5 5.5l-2.1 2.1M7.6 16.4l-2.1 2.1" /></svg><svg {...s} className="wr"><path d="M14.5 6.5a4.2 4.2 0 0 1 5.6-4L17.6 5l1.5 3 3.4.4a4.2 4.2 0 0 1-5.5 3.9L7.4 21.9a2.1 2.1 0 0 1-3-3l9.6-9.6a4.2 4.2 0 0 1 .5-2.8Z" fill="rgba(63,201,174,.15)" /></svg></span>;
    case "Done": return <svg {...s} className="rb-done2"><circle className="ring" cx="12" cy="12" r="10" stroke="#22c55e" /><path className="ck" d="m7.5 12.5 3 3 6-6.5" stroke="#22c55e" strokeWidth="2.6" /></svg>;
    default: return <span className="rb-radar" />;
  }
}

/** One animated status line for the work happening right now. */
export function StatusLine({ label }: { label: string }) {
  const { kind, text } = runStatus(label);
  return (
    <div className="rb-status rb-in" role="status" aria-label={text}>
      <style>{RUNBAR_CSS}</style>
      <span className="rb-ic" aria-hidden="true"><RunIcon kind={kind} /></span>
      <span className="rb-shimmer">{text}</span>
    </div>
  );
}

/** Completed steps, ticked, like the video. */
export function TickSteps({ steps }: { steps: string[] }) {
  if (!steps.length) return null;
  return (
    <div className="rb-ticks rb-in">
      <style>{RUNBAR_CSS}</style>
      {steps.map((s, i) => (
        <div key={`${s}-${i}`}><span className="rb-tick" style={{ animationDelay: `${i * 0.12}s` }} aria-hidden="true">✓</span>{s}</div>
      ))}
    </div>
  );
}

/**
 * "Needs your OK" card (approved demo): the action in plain words, one
 * primary button named for the action (Send it / Schedule it / Delete it),
 * and Review first — which opens the exact detail and the Decline button.
 * Nothing runs until the owner taps the primary button.
 */
export function NeedsOkCard({ title, sub, detail, warn, busy, onApprove, onDecline }: {
  title: string; sub?: string; detail?: string; warn?: string; busy?: boolean;
  onApprove: () => void; onDecline: () => void;
}) {
  const [review, setReview] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    let scroller: HTMLElement | null = el.parentElement;
    while (scroller && getComputedStyle(scroller).overflowY !== "auto" && getComputedStyle(scroller).overflowY !== "scroll") scroller = scroller.parentElement;
    if (scroller && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > 480) return;
    el.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, []);
  return (
    <div ref={rootRef} className="rb-ok rb-in scroll-mb-6 pt-4" role="alertdialog" aria-label="Needs your OK">
      <style>{RUNBAR_CSS}</style>
      <small>Needs your OK</small>
      <b>{title}</b>
      {sub ? <span>{sub}</span> : null}
      {warn ? <span style={{ color: "#fbbf24" }}>{warn}</span> : null}
      {review && detail ? <div className="rb-ok-detail">{detail}</div> : null}
      <div className="rb-btns">
        <button type="button" className="rb-send press" disabled={busy} onClick={onApprove}>{approvalPrimary(`${title} ${sub ?? ""}`)}</button>
        {review
          ? <button type="button" className="rb-decline press" disabled={busy} onClick={onDecline}>Decline</button>
          : <button type="button" className="rb-review press" disabled={busy} onClick={() => setReview(true)}>Review first</button>}
      </div>
    </div>
  );
}

export default function RunBar({
  work, venusRun, codeRun,
}: {
  work?: { label: string; startedAt: number; owner: string; steps?: string[] } | null;
  venusRun: unknown | null;
  codeRun: unknown | null;
}) {
  void venusRun; void codeRun;
  const rootRef = useRef<HTMLDivElement>(null);
  const agentShown = useAgentShown();
  const label = work?.label ?? "Thinking";

  // while the status line is on screen the agent avatars show the "working" look
  useEffect(() => beginActivity(), []);

  // it lives at the end of the chat: bring it into view when it appears or
  // changes, unless the reader has scrolled up into older messages
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    let scroller: HTMLElement | null = el.parentElement;
    while (scroller && getComputedStyle(scroller).overflowY !== "auto" && getComputedStyle(scroller).overflowY !== "scroll") scroller = scroller.parentElement;
    if (scroller && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > 320) return;
    el.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [label]);

  // the background agent shows its own status line; never show it twice
  if (agentShown) return null;

  const ticks = tickSteps(work?.steps, label);
  return (
    <div ref={rootRef} className="scroll-mb-6 space-y-2.5 pt-4">
      {ticks.length ? <TickSteps steps={ticks} /> : null}
      <StatusLine label={label} />
    </div>
  );
}
