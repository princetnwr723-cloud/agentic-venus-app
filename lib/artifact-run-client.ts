"use client";
// Browser side of the cloud run (app/api/artifacts-run): starts a project or a video render in the owner's cloud computer and follows its
// progress (the phases the run bar shows). The computer's id is remembered in this browser so the next run is instant.
import { useCallback, useEffect, useRef, useState } from "react";
import type { ArtifactFile } from "@/lib/artifacts";
import { isNativeShell } from "@/lib/app-home";
import { cloudFetch } from "@/lib/postman-client";

/**
 * Native app cloud run: no /api/artifacts-run in the app, so the project is
 * written to the cloud computer (postman /cloud fs) and started as a shell
 * job there. Web projects get a preview URL on the sandbox port; programs
 * that print run as CLI. Video render needs the server's render setup, so
 * the app says that plainly instead of faking it.
 */
async function cloudCall(body: Record<string, unknown>): Promise<Record<string, any>> {
  const res = await cloudFetch(body);
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(d?.error || "The cloud computer could not do that. Please try again."), { status: res.status });
  return d;
}

async function nativeApi<T = Record<string, any>>(body: Record<string, unknown>): Promise<T> {
  const action = String(body.action ?? "");
  if (action === "render")
    throw new Error("Video rendering runs on a computer for now. Open AgenticVenus on a computer to render this video.");
  if (action === "start") {
    const files = (Array.isArray(body.files) ? body.files : []) as ArtifactFile[];
    if (!files.length) throw new Error("This project has no files to run.");
    const wake = await cloudCall({ action: "wake", sandboxId: body.sandboxId });
    const sandboxId = String(wake.sandboxId ?? body.sandboxId ?? "");
    const dir = `venus-artifacts/${String(body.id ?? "project").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 60) || "project"}`;
    for (const f of files.slice(0, 80)) {
      const rel = f.path.replace(/^\.\//, "").split("/").filter((p) => p && p !== ".." && !p.startsWith("."));
      if (!rel.length) continue;
      const name = rel.pop() as string;
      const bytes = new TextEncoder().encode(String(f.content ?? ""));
      let bin = "";
      for (let i = 0; i < bytes.length; i += 32768) bin += String.fromCharCode(...bytes.subarray(i, i + 32768));
      await cloudCall({ action: "fs", op: "put", sandboxId, path: [dir, ...rel].join("/"), name, data: btoa(bin) });
    }
    const plan = artifactRunPlan(files);
    const job = await cloudCall({ action: "shell", op: "start", sandboxId, command: `cd ~/${dir} && ${plan.command}`, waitMs: 500 });
    return { sandboxId, jobId: job.jobId, port: plan.port, mode: plan.mode, label: plan.label, command: plan.command } as T;
  }
  if (action === "status") {
    const sandboxId = String(body.sandboxId ?? "");
    const job = await cloudCall({ action: "shell", op: "check", sandboxId, jobId: body.jobId, waitMs: 500 });
    const mode = String(body.mode ?? "web");
    const port = Number(body.port) || 3000;
    let up = false;
    if (mode === "web" && !job.done) {
      const probe = await cloudCall({ action: "command", sandboxId, command: `curl -fsS -m 3 -o /dev/null http://127.0.0.1:${port}/ && echo up || echo down`, timeoutMs: 8000 }).catch(() => null);
      up = /up/.test(String(probe?.stdout ?? ""));
    }
    const exit = job.done ? String(job.exitCode ?? 0) : "";
    const phase = job.done && !(mode === "web" && up) ? (exit === "0" && mode === "cli" ? "ready" : "failed") : up ? "ready" : "tools";
    return {
      phase, exit, log: String(job.output ?? ""), appLog: String(job.output ?? ""), progress: "",
      url: mode === "web" && sandboxId ? `https://${port}-${sandboxId}.e2b.app` : "", up,
    } as T;
  }
  if (action === "stop") {
    await cloudCall({ action: "shell", op: "stop", sandboxId: body.sandboxId, jobId: body.jobId }).catch(() => {});
    return { ok: true } as T;
  }
  throw new Error("Unknown action.");
}


export type { CloudMode } from "@/lib/artifact-run-plan";
import { artifactRunPlan, type CloudMode } from "@/lib/artifact-run-plan";
export { artifactRunPlan } from "@/lib/artifact-run-plan";
export type CloudState = {
  status: "idle" | "running" | "ready" | "done" | "failed" | "stopped";
  phase: string;
  mode: CloudMode | "";
  label: string;
  command: string;
  url: string;
  log: string;
  appLog: string;
  progress: string;
  error: string;
  startedAt: number;
  port: number;
  exit: string;
};
export const CLOUD_IDLE: CloudState = { status: "idle", phase: "idle", mode: "", label: "", command: "", url: "", log: "", appLog: "", progress: "", error: "", startedAt: 0, port: 0, exit: "" };

const BOX_KEY = "venus:preview-box";
const MAX_MS = 15 * 60 * 1000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const readBox = () => { try { return localStorage.getItem(BOX_KEY) || undefined; } catch { return undefined; } };
const saveBox = (id: string) => { try { localStorage.setItem(BOX_KEY, id); } catch { /* private mode */ } };
const dropBox = () => { try { localStorage.removeItem(BOX_KEY); } catch { /* private mode */ } };

async function api<T = Record<string, any>>(body: Record<string, unknown>): Promise<T> {
  if (isNativeShell()) return nativeApi<T>(body);
  const res = await fetch("/api/artifacts-run", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(d?.error || `The cloud computer failed (HTTP ${res.status}).`), { status: res.status });
  return d as T;
}

/** "37/120 frames" -> { n: 37, of: 120 } */
export function parseProgress(p: string): { n: number; of: number } | null {
  const m = /^(\d+)\/(\d+)/.exec(p.trim());
  return m ? { n: Number(m[1]), of: Math.max(1, Number(m[2])) } : null;
}

export function useCloudRun() {
  const [state, setState] = useState<CloudState>(CLOUD_IDLE);
  const run = useRef(0);                       // a new start / stop makes older polling loops end
  const meta = useRef<{ sandboxId: string; jobId: string; port: number; mode: CloudMode } | null>(null);
  useEffect(() => () => { run.current++; }, []);

  const follow = useCallback(async (token: number) => {
    const t0 = Date.now();
    while (run.current === token) {
      await sleep(1400);
      if (run.current !== token) return;
      const m = meta.current;
      if (!m) return;
      try {
        const r = await api<{ phase: string; exit: string; log: string; appLog: string; progress: string; url: string; up: boolean }>({ action: "status", sandboxId: m.sandboxId, jobId: m.jobId, port: m.port, mode: m.mode });
        if (run.current !== token) return;
        const phase = r.phase || "tools";
        const failed = phase === "failed" || (m.mode === "web" && r.exit !== "" && phase !== "ready") || (m.mode === "video" && r.exit !== "" && r.exit !== "0" && phase !== "ready") || (m.mode === "cli" && r.exit !== "" && r.exit !== "0");
        const finished = (m.mode === "web" && phase === "ready" && r.up && Boolean(r.url)) || (m.mode === "video" && phase === "ready" && Boolean(r.url)) || (m.mode === "cli" && r.exit === "0");
        const tail = (r.appLog || r.log).split("\n").filter(Boolean).slice(-6).join("\n");
        setState((s) => ({ ...s, phase: failed ? "failed" : m.mode === "cli" && finished ? "done" : phase, status: failed ? "failed" : finished ? (m.mode === "cli" ? "done" : "ready") : "running", url: r.url || s.url, log: r.log, appLog: r.appLog, progress: r.progress, exit: r.exit, error: failed ? (tail || "The run stopped.") : "" }));
        if (failed || finished) return;
        if (Date.now() - t0 > MAX_MS) { setState((s) => ({ ...s, status: "failed", phase: "failed", error: "It took too long. Press Run again." })); return; }
      } catch (e) {
        if (run.current !== token) return;
        const status = (e as { status?: number }).status;
        if (status === 410 || status === 403) dropBox();
        setState((s) => ({ ...s, status: "failed", phase: "failed", error: e instanceof Error ? e.message : "Lost the connection." }));
        return;
      }
    }
  }, []);

  type Started = { sandboxId: string; jobId: string; port?: number; label?: string; command?: string; mode?: CloudMode };
  const begin = useCallback(async (mode: CloudMode, call: () => Promise<Started>) => {
    const token = ++run.current;
    setState({ ...CLOUD_IDLE, status: "running", phase: "box", mode, startedAt: Date.now() });
    try {
      const r = await call();
      if (run.current !== token) return;
      const m = r.mode ?? mode;                  // for a code project the server decides: a web app or a program that prints
      saveBox(r.sandboxId);
      meta.current = { sandboxId: r.sandboxId, jobId: r.jobId, port: r.port ?? 0, mode: m };
      setState((s) => ({ ...s, phase: "tools", mode: m, label: r.label ?? "", command: r.command ?? "", port: r.port ?? 0 }));
      void follow(token);
    } catch (e) {
      if (run.current !== token) return;
      setState((s) => ({ ...s, status: "failed", phase: "failed", error: e instanceof Error ? e.message : "Could not start." }));
    }
  }, [follow]);

  /** Runs a code project (force = also when the browser could run it). */
  const start = useCallback((a: { id: string; files: ArtifactFile[]; force?: boolean }) =>
    begin("web", () => api<Started>({ action: "start", sandboxId: readBox(), id: a.id, files: a.files, force: Boolean(a.force) })), [begin]);

  const render = useCallback((a: { id: string; content: string }) =>
    begin("video", () => api<{ sandboxId: string; jobId: string }>({ action: "render", sandboxId: readBox(), id: a.id, content: a.content })), [begin]);

  const stop = useCallback(async () => {
    const m = meta.current;
    run.current++;
    setState((s) => ({ ...s, status: "stopped", phase: "stopped" }));
    if (m) { try { await api({ action: "stop", sandboxId: m.sandboxId, jobId: m.jobId }); } catch { /* it is gone already */ } }
  }, []);

  const reset = useCallback(() => { run.current++; meta.current = null; setState(CLOUD_IDLE); }, []);

  return { state, start, render, stop, reset };
}
