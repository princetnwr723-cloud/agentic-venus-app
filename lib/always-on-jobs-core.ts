// Always-on background jobs — pure helpers shared by chat card, Settings and tests.
// The work itself runs in the Supabase postman runner (POST /jobs) only for
// users with a saved key; this file only shapes what the owner sees.

export type JobStatus =
  | "queued" | "running" | "waiting_approval" | "waiting_you"
  | "done" | "stopped" | "error";

export type PublicJob = {
  id: string; kind: string; title: string; status: JobStatus | string;
  step: number; maxSteps: number; progress: string; result: string;
  pending: { kind: string; summary: string } | null;
  createdAt: number; updatedAt: number; finishedAt: number; chatId: string;
};

export const JOB_STATUS_LABEL: Record<string, string> = {
  queued: "Queued — starting in the background",
  running: "Working — you can close the app",
  waiting_approval: "Waiting for your approval",
  waiting_you: "Waiting for your answer",
  done: "Done",
  stopped: "Stopped",
  error: "Stopped with a problem",
};

export const isLiveJob = (status: string) =>
  ["queued", "running", "waiting_approval", "waiting_you"].includes(status);

/** ```venus-job {"jobId":"job_…"}``` blocks in chat become live job cards. */
export function extractJobCards(text: string): { text: string; jobIds: string[] } {
  const jobIds: string[] = [];
  const clean = String(text ?? "").replace(
    /```venus-job\s*\n?([\s\S]*?)```/g,
    (_m, body: string) => {
      try {
        const j = JSON.parse(body.trim());
        if (typeof j?.jobId === "string" && /^job_[A-Za-z0-9]{4,40}$/.test(j.jobId)) {
          jobIds.push(j.jobId);
          return "";
        }
      } catch { /* not a job card: keep the text */ }
      return _m;
    },
  );
  return { text: clean.replace(/\n{3,}/g, "\n\n").trim(), jobIds };
}

export function jobProgressLine(job: PublicJob): string {
  const parts = [JOB_STATUS_LABEL[job.status] ?? job.status];
  if (isLiveJob(job.status) && job.step > 0) parts.push(`step ${job.step} of ${job.maxSteps}`);
  if (job.progress && job.status !== "done") parts.push(job.progress);
  return parts.join(" · ");
}

/** Always-on wording (English UI). No switch exists (Prince, 31 Dec):
 * the agent is always-on by itself once an API key is saved. */
export const ALWAYS_ON_COPY = {
  title: "Always-on agent",
  headline: "Your agent finishes work even when the app is closed",
  bullets: [
    "Routines and long tasks run in the background and the result comes to your chat with a notification.",
    "Your saved API key is stored encrypted on our server and opened only while your work runs. It is never shown, logged or shared.",
    "Anything that sends, changes or deletes still asks for your approval first. The agent never pays.",
  ],
  onNote: "Always-on is on by itself. Routines and background tasks finish even with the app closed.",
};
