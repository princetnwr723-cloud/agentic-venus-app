"use client";
// The phone's own alarm clock (Part 3). The Android plugin is configured
// with the POSTMAN address (real https), arms an alarm-clock alarm per
// routine, and at the exact second calls postman /api/device/run, which
// claims the run and pushes this phone. The agent work itself runs in the
// app with the user's key when the app opens (tap the notification) —
// postman never holds the user key, so a closed-app completion is never
// faked. PC app open: the dashboard due timer runs it in the background.
// iPhone: app-open + push (no exact-alarm plugin).
import { Capacitor, registerPlugin } from "@capacitor/core";
import { auth } from "@/lib/firebase";
import { isBundledOrigin } from "@/lib/routine-due-core";
import { postmanUrl } from "@/lib/postman-client";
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
  "Exact time: your phone alarm fires on the second, the run is claimed and you get a notification — tap it and the routine runs in the app with your key. If the app is already open (phone or PC), it runs by itself. A fully closed app cannot finish agent work alone, so nothing is faked.";

/** Bundled app: never configure the plugin with a dead localhost address.
 *  Clear any old arming/login the plugin holds, then stop. A real https
 *  origin (website-served app) keeps the old exact-alarm behaviour. */
export async function setupScheduler(): Promise<number> {
  if (!isAndroid()) return 0;
  const user = auth.currentUser;
  const apiKey = auth.app.options.apiKey;
  if (!user || !apiKey) return 0;
  // Bundled app: the plugin talks to the postman (real https), which serves
  // /api/device/plan and /api/device/run. Website-served app: same origin.
  const appUrl = isBundledOrigin(location.origin) ? postmanUrl() : location.origin;
  if (!appUrl) { await plugin().clear().catch(() => undefined); return 0; }
  const r = await plugin().configure({ appUrl, apiKey, refreshToken: user.refreshToken });
  return r.armed;
}

/** Re-arm alarms after a routine change. Bundled app: nothing to arm. */
export async function resyncScheduler(): Promise<number> {
  if (!isAndroid()) return 0;
  if (isBundledOrigin(location.origin) && !postmanUrl()) return 0;
  try { return (await plugin().sync()).armed; } catch { return 0; }
}

export async function schedulerStatus(): Promise<SchedulerStatus> {
  if (!isAndroid()) {
    const ios = (() => { try { return Capacitor.getPlatform() === "ios"; } catch { return false; } })();
    return { platform: ios ? "ios" : "web", configured: false, exactAlarm: true, batteryUnrestricted: true, notifications: true, needsAutostart: false, armed: 0, nextAt: 0, lastSync: 0, log: [] };
  }
  try {
    const s = await plugin().status();
    return { ...s, log: s.log ?? [], appOpenOnly: isBundledOrigin(location.origin) && !postmanUrl() };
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
