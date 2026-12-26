"use client";
// The phone's own alarm clock. HONEST STATE (bundled app): there is no server
// inside the app, so an alarm cannot run a routine by itself — the old code
// handed the plugin location.origin ("https://localhost" in Capacitor) and
// its HTTP calls went nowhere. Now: no fake configure, no refresh token given
// to the plugin for a dead address. A due routine runs when the app is opened
// (dashboard due check); exact-time background runs need a computer/server.
// iPhone: same app-open rule.
import { Capacitor, registerPlugin } from "@capacitor/core";
import { auth } from "@/lib/firebase";
import { isBundledOrigin } from "@/lib/routine-due-core";
export { dueRoutines, isBundledOrigin } from "@/lib/routine-due-core";

export type SchedulerLog = { t: number; name: string; status: string; lateMs: number };
export type SchedulerStatus = {
  platform: "android" | "ios" | "web";
  configured: boolean;
  authLost?: boolean;
  exactAlarm: boolean;
  batteryUnrestricted: boolean;
  notifications: boolean;
  needsAutostart: boolean;
  manufacturer?: string;
  model?: string;
  sdk?: number;
  armed: number;
  nextAt: number;
  lastSync: number;
  log: SchedulerLog[];
  /** this app build has no phone scheduler inside (an old APK): install the newest one */
  unavailable?: boolean;
  /** bundled app: routines run on app open, not by a background alarm */
  appOpenOnly?: boolean;
};

type Api = {
  configure(o: { appUrl: string; apiKey: string; refreshToken: string }): Promise<{ armed: number }>;
  sync(): Promise<{ armed: number }>;
  status(): Promise<Omit<SchedulerStatus, "log"> & { log?: SchedulerLog[] }>;
  test(o: { seconds: number }): Promise<void>;
  clear(): Promise<void>;
  requestExactAlarm(): Promise<void>;
  requestBatteryUnrestricted(): Promise<void>;
  openAutostart(): Promise<{ opened: boolean }>;
  openAppSettings(): Promise<void>;
};

let api: Api | null = null;
const plugin = () => (api ??= registerPlugin<Api>("VenusScheduler"));
const isAndroid = () => { try { return Capacitor.isNativePlatform() && Capacitor.getPlatform() === "android"; } catch { return false; } };


export const ROUTINE_APP_NOTE =
  "In the phone app, a routine runs when you open the app after its time. It does not run by itself in the background here; exact-time runs need AgenticVenus on a computer.";

/** Bundled app: never configure the plugin with a dead localhost address.
 *  Clear any old arming/login the plugin holds, then stop. A real https
 *  origin (website-served app) keeps the old exact-alarm behaviour. */
export async function setupScheduler(): Promise<number> {
  if (!isAndroid()) return 0;
  if (isBundledOrigin(location.origin)) {
    await plugin().clear().catch(() => undefined);
    return 0;
  }
  const user = auth.currentUser;
  const apiKey = auth.app.options.apiKey;
  if (!user || !apiKey) return 0;
  const r = await plugin().configure({ appUrl: location.origin, apiKey, refreshToken: user.refreshToken });
  return r.armed;
}

/** Re-arm alarms after a routine change. Bundled app: nothing to arm. */
export async function resyncScheduler(): Promise<number> {
  if (!isAndroid() || isBundledOrigin(location.origin)) return 0;
  try { return (await plugin().sync()).armed; } catch { return 0; }
}

export async function schedulerStatus(): Promise<SchedulerStatus> {
  if (!isAndroid()) {
    const ios = (() => { try { return Capacitor.getPlatform() === "ios"; } catch { return false; } })();
    return { platform: ios ? "ios" : "web", configured: false, exactAlarm: true, batteryUnrestricted: true, notifications: true, needsAutostart: false, armed: 0, nextAt: 0, lastSync: 0, log: [] };
  }
  try {
    const s = await plugin().status();
    return { ...s, log: s.log ?? [], appOpenOnly: isBundledOrigin(location.origin) };
  } catch {
    // an older APK does not contain the scheduler: say so instead of failing
    return { platform: "android", configured: false, exactAlarm: false, batteryUnrestricted: false, notifications: true, needsAutostart: false, armed: 0, nextAt: 0, lastSync: 0, log: [], unavailable: true };
  }
}

export const testAlarm = (seconds = 15) => (isAndroid() ? plugin().test({ seconds }) : Promise.resolve());
export const askExactAlarm = () => (isAndroid() ? plugin().requestExactAlarm() : Promise.resolve());
export const askBatteryUnrestricted = () => (isAndroid() ? plugin().requestBatteryUnrestricted() : Promise.resolve());
export const openAutostart = () => (isAndroid() ? plugin().openAutostart() : Promise.resolve({ opened: false }));
export const openAppSettings = () => (isAndroid() ? plugin().openAppSettings() : Promise.resolve());
export const clearScheduler = () => (isAndroid() ? plugin().clear().catch(() => undefined) : Promise.resolve());

/** 0-100 and the things still to switch on. */
export function reliability(s: SchedulerStatus): { score: number; todo: Array<"exact" | "battery" | "autostart" | "notifications" | "login"> } {
  if (s.platform !== "android") return { score: 100, todo: [] };
  if (s.unavailable) return { score: 0, todo: ["login"] };
  const todo: Array<"exact" | "battery" | "autostart" | "notifications" | "login"> = [];
  if (!s.configured || s.authLost) todo.push("login");
  if (!s.exactAlarm) todo.push("exact");
  if (!s.batteryUnrestricted) todo.push("battery");
  if (!s.notifications) todo.push("notifications");
  if (s.needsAutostart) todo.push("autostart"); // cannot be detected, so it always stays as a hint on those phones
  const weights = { login: 40, exact: 30, battery: 20, notifications: 5, autostart: 5 } as const;
  return { score: Math.max(0, 100 - todo.reduce((a, k) => a + weights[k], 0)), todo };
}
