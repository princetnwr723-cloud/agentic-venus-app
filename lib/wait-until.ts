// Local-app replacement for @vercel/functions waitUntil: the PC/Android app
// process stays alive (tray/background), so fire-and-forget work simply runs
// in-process. No Vercel dependency anywhere in the app.
export function waitUntil(p: Promise<unknown>): void {
  void Promise.resolve(p).catch(() => undefined);
}
