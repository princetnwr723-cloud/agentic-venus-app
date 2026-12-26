// Pure scheduler helpers. No imports: node-testable.

/** True when this build has no real server address for the alarm plugin
 *  (Capacitor serves the bundle from https://localhost). Pure, for tests. */
export function isBundledOrigin(origin: string): boolean {
  try {
    const u = new URL(origin);
    return u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.protocol === "capacitor:";
  } catch { return true; }
}

/** Routines that are due now (enabled, next run passed). Pure, for tests. */
export function dueRoutines<T extends { enabled?: boolean; nextRunAt?: number }>(list: T[], now = Date.now()): T[] {
  return list.filter((r) => r.enabled && typeof r.nextRunAt === "number" && r.nextRunAt > 0 && r.nextRunAt <= now);
}
