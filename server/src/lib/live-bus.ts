/**
 * Real-time updates: the engine calls emitLive() whenever something the app shows has changed (a scan
 * finished, a position was marked or exited, a switch or the config changed). Listeners (the server's
 * WebSocket hub, or the Android app's own screen) rebuild the dashboard and push it, so nobody has to
 * press "Scan now" or wait for a poll.
 *
 * Viewers: while at least one app is subscribed, the engine keeps scanning every index by itself
 * (see pdlAutoScanTick), even with the Auto-scan switch off.
 *
 * No Node built-ins: the Android app bundles this file too.
 */
type Listener = (reason: string) => void;
type Bus = { listeners: Set<Listener>; viewers: number };
const holder = globalThis as typeof globalThis & { __tradeaiLiveBus?: Bus };
const bus = (holder.__tradeaiLiveBus ??= { listeners: new Set(), viewers: 0 });

export function emitLive(reason: string) {
  for (const listener of [...bus.listeners]) {
    try { listener(reason); } catch { /* one bad listener never stops the engine */ }
  }
}

/** Subscribes to changes; returns the unsubscribe function. */
export function onLive(listener: Listener) {
  bus.listeners.add(listener);
  return () => { bus.listeners.delete(listener); };
}

/** Counts an app that is watching live; the returned function stops counting it (idempotent). */
export function addLiveViewer() {
  bus.viewers += 1;
  let done = false;
  return () => { if (!done) { done = true; bus.viewers = Math.max(0, bus.viewers - 1); } };
}
export const liveViewers = () => bus.viewers;

/**
 * Collapses bursts of events (three indices finishing their scans together) into one push: `push` runs
 * at most once per `minGapMs`, and always after the last event.
 */
export function throttled(push: () => Promise<void> | void, minGapMs = 750) {
  let last = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let again = false;
  const fire = async () => {
    timer = null;
    if (running) { again = true; return; }
    running = true;
    last = Date.now();
    try { await push(); } catch { /* the next event retries */ } finally {
      running = false;
      if (again) { again = false; request(); }
    }
  };
  const request = () => {
    if (timer) return;
    timer = setTimeout(() => { void fire(); }, Math.max(0, last + minGapMs - Date.now()));
  };
  const cancel = () => { if (timer) clearTimeout(timer); timer = null; };
  return Object.assign(request, { cancel });
}
