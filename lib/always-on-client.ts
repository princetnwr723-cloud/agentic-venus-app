"use client";
// App -> postman /jobs (always-on background agent). The user's key is sent
// ONCE, only when they tap "Switch on always-on", over https with their
// Firebase token; the postman seals it immediately and never returns it.
import { postmanFetch } from "@/lib/postman-client";
import type { PublicJob } from "@/lib/always-on-jobs-core";
import { friendlyErrorText } from "@/lib/friendly-error";

// Launch decision (Prince, 27 Dec): no always-on server at the start.
// The routine-suggestion system replaces it. Code stays for later, but
// nothing here may run: no sealed key ever leaves the device.
export const ALWAYS_ON_ENABLED = false;

export type AlwaysOnState = {
  enabled: boolean; provider: string; model: string; jobs: PublicJob[];
};

async function call(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (!ALWAYS_ON_ENABLED) throw new Error("Background work is not on yet. Routines run when you open the app.");
  const res = await postmanFetch("/jobs", body);
  const d = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || d.ok === false)
    throw new Error(friendlyErrorText(new Error(String(d.error || "Background work could not do that just now."))));
  return d;
}

export async function alwaysOnState(): Promise<AlwaysOnState> {
  const d = await call({ action: "state" });
  return {
    enabled: d.enabled === true,
    provider: String(d.provider ?? ""),
    model: String(d.model ?? ""),
    jobs: Array.isArray(d.jobs) ? (d.jobs as PublicJob[]) : [],
  };
}

export const enableAlwaysOn = (provider: string, model: string, key: string) =>
  call({ action: "enable", provider, model, key });

export const disableAlwaysOn = () => call({ action: "disable" });

export const createBackgroundJob = (goal: string, chatId: string, allowWrites = false) =>
  call({ action: "create", kind: "chat", goal, chatId, allowWrites });

export const stopBackgroundJob = (jobId: string) => call({ action: "stop", jobId });

export const decideBackgroundJob = (jobId: string, approve: boolean, answer?: string) =>
  call({ action: "decide", jobId, approve, ...(answer ? { answer } : {}) });

/** After a routine change, tell the runner when the next one is due. */
export const syncAlwaysOnSchedule = () =>
  ALWAYS_ON_ENABLED ? call({ action: "sync_schedule" }).catch(() => null) : Promise.resolve(null);
