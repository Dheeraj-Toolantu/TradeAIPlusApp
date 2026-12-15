import { KeepAwake } from "@capacitor-community/keep-awake";

/**
 * While trading is on and this phone is the engine, keep the screen on: Android pauses the app's
 * timers when the screen turns off or the app goes to the background, and exits would stop.
 */
let on = false;
export async function keepScreenOn(next: boolean) {
  if (next === on) return;
  on = next;
  try { if (next) await KeepAwake.keepAwake(); else await KeepAwake.allowSleep(); } catch { on = !next; }
}
