"use client";
// Live background-job card in chat: progress while the app is open, Stop, and
// Approve / No / answer when the runner pauses for the owner. State comes
// straight from Firestore (users/{uid}/alwaysJobs/{id}, read-only for owner);
// decisions go through the postman, which enforces everything server-side.
import { useEffect, useState } from "react";
import { doc, onSnapshot } from "firebase/firestore";
import { CheckCircle2, CircleAlert, Hand, LoaderCircle, Moon, Square, X } from "lucide-react";
import { db } from "@/lib/firebase";
import { useAuth } from "@/lib/auth-context";
import { isLiveJob, jobProgressLine, type PublicJob } from "@/lib/always-on-jobs-core";
import { decideBackgroundJob, stopBackgroundJob } from "@/lib/always-on-client";
import { friendlyErrorText } from "@/lib/friendly-error";

export default function JobCard({ jobId }: { jobId: string }) {
  const { user } = useAuth();
  const [job, setJob] = useState<PublicJob | null>(null);
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState("");
  const [error, setError] = useState("");
  const [reviewing, setReviewing] = useState(false);

  useEffect(() => {
    if (!user) return;
    return onSnapshot(
      doc(db, "users", user.uid, "alwaysJobs", jobId),
      (snap) => {
        const d = snap.data();
        if (!d) return;
        setJob({
          id: jobId, kind: String(d.kind ?? ""), title: String(d.title ?? "Background work"),
          status: String(d.status ?? "queued"), step: Number(d.step ?? 0),
          maxSteps: Number(d.maxSteps ?? 60), progress: String(d.progress ?? ""),
          result: String(d.result ?? ""),
          pending: d.pending ? { kind: String(d.pending.kind ?? ""), summary: String(d.pending.summary ?? "") } : null,
          createdAt: Number(d.createdAt ?? 0), updatedAt: Number(d.updatedAt ?? 0),
          finishedAt: Number(d.finishedAt ?? 0), chatId: String(d.chatId ?? ""),
        });
      },
      () => { /* rules not deployed yet: card stays quiet, result still arrives as chat text */ },
    );
  }, [user, jobId]);

  if (!job) return null;
  const live = isLiveJob(job.status);
  const waiting = job.status === "waiting_approval" || job.status === "waiting_you";

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true); setError("");
    try { await fn(); }
    catch (e) { setError(friendlyErrorText(e, "That did not go through. Try again.")); }
    finally { setBusy(false); }
  };

  return (
    <div className="w-fit min-w-[260px] max-w-[94%] rounded-[22px] border border-line bg-panel px-4 py-3 shadow-panel sm:max-w-[88%]">
      <div className="flex items-center gap-2 text-[13px] font-semibold text-ink">
        {job.status === "done" ? <CheckCircle2 size={15} className="text-emerald-500" />
          : job.status === "error" ? <CircleAlert size={15} className="text-red-400" />
          : waiting ? <Hand size={15} className="text-gold" />
          : live ? <LoaderCircle size={15} className="animate-spin text-gold" />
          : <Moon size={15} className="text-muted" />}
        <span className="min-w-0 truncate">{job.title}</span>
      </div>
      <p className="mt-1 text-xs leading-relaxed text-muted">{jobProgressLine(job)}</p>

      {waiting && job.pending && (
        <div className="mt-2.5 rounded-xl border border-gold/40 bg-bg px-3 py-2.5">
          <p className="text-xs font-semibold text-ink">Needs your OK</p>
          <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-ink">{job.pending.summary}</p>
          <p className="mt-1 text-[11px] text-faint">This card never expires. Nothing happens until you decide.</p>
          {job.pending.kind === "ask" ? (
            <div className="mt-2 flex gap-2">
              <input
                value={answer} onChange={(e) => setAnswer(e.target.value)}
                placeholder="Your answer" aria-label="Your answer"
                className="min-w-0 flex-1 rounded-lg border border-line bg-panel px-2.5 py-1.5 text-sm text-ink placeholder:text-faint focus:border-gold focus:outline-none"
              />
              <button type="button" disabled={busy || !answer.trim()}
                onClick={() => act(async () => { await decideBackgroundJob(jobId, true, answer); setAnswer(""); })}
                className="rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50">
                Continue
              </button>
            </div>
          ) : (
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" disabled={busy}
                onClick={() => act(() => decideBackgroundJob(jobId, true))}
                className="rounded-lg bg-accent px-3.5 py-1.5 text-sm font-medium text-white disabled:opacity-50">
                Send it
              </button>
              {!reviewing ? (
                <button type="button" disabled={busy} onClick={() => setReviewing(true)}
                  className="rounded-lg border border-line px-3.5 py-1.5 text-sm text-ink disabled:opacity-50">
                  Review first
                </button>
              ) : (
                <button type="button" disabled={busy}
                  onClick={() => act(() => decideBackgroundJob(jobId, false))}
                  className="flex items-center gap-1 rounded-lg border border-line px-3.5 py-1.5 text-sm text-ink disabled:opacity-50">
                  <X size={14} /> No, do not do it
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {live && (
        <button type="button" disabled={busy}
          onClick={() => act(() => stopBackgroundJob(jobId))}
          className="mt-2.5 flex items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-xs font-medium text-ink disabled:opacity-50">
          <Square size={12} /> Stop
        </button>
      )}
      {error && <p className="mt-2 text-xs text-red-400">{error}</p>}
    </div>
  );
}
