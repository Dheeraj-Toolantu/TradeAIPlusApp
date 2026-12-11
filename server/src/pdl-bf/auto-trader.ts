import { engineAllowed } from "../lib/engine-gate";
import { doc, getDoc, setDoc } from "firebase/firestore";
import { db } from "../lib/firebase";
import { entryOpen, entryWindowLabel } from "../lib/underlyings";
import { pdlBfConfigNow, runPdlBf, type RunResult } from "./runner";
import { runPdlBb } from "./bb-runner";
import { growwConfigured, marketOpenIst } from "../groww/groww-transport";
import { emitLive, liveViewers } from "../lib/live-bus";

/**
 * Auto-execution of PDL-BF onto the paper Smart Scalper (TradePlusAI apps/web/lib/vwap-auto-trader.ts,
 * PDL-BF path). When it is on, the server runs PDL-BF a few seconds after every 1-minute close for each
 * index in the strategy's list and places a confirmed setup in its entry candle, with no phone open.
 * Off: setups are scanned and shown, not placed.
 *
 * Everything runPdlBf() enforces still applies: the kill switch / safe mode, the entry window, the daily
 * trade cap and loss limit, one strike per index, FIRST_CONFIRMED / ALL, and the 15:30 square-off.
 *
 * The switch is saved in Firestore (settings/pdlBfMobileAutoTrader), separate from the web app's
 * auto-trader switch so the two servers never both place the same setup.
 */
export type AutoEvent = { at: string; index: string; status: "PLACED" | "WAITING" | "BLOCKED" | "IN_TRADE" | "ERROR"; text: string };
export type AutoDeps = {
  run(index: string): Promise<RunResult>;
  now(): number;
  load(): Promise<{ enabled?: boolean; autoScan?: boolean; updatedAt?: string | null } | null>;
  save(config: { enabled: boolean; autoScan: boolean; updatedAt: string }): Promise<void>;
  /** Auto-scan: a read-only scan of one index (never places). Defaults to runPdlBf(index, { place: false }). */
  scan?(index: string): Promise<unknown>;
  /** Auto-scan runs only while this is true (market open and Groww configured). */
  scanAllowed?(now: number): boolean;
  /** The index Bollinger reversal strategy (when bbReversal.enabled). Defaults to runPdlBb. */
  runBb?(index: string, options: { place: boolean }): Promise<RunResult>;
};
type State = { autoScan: boolean; scanTimer: ReturnType<typeof setInterval> | null; scanning: Set<string>; lastAutoScanAt: string | null; autoScans: number; enabled: boolean; updatedAt: string | null; loaded: boolean; timer: ReturnType<typeof setTimeout> | null; busy: boolean; deps: AutoDeps | null; lastRunAt: string | null; nextRunAt: string | null; lastPlacedAt: string | null; events: AutoEvent[]; lastByIndex: Record<string, AutoEvent> };

const CONFIG_DOC = ["settings", "pdlBfMobileAutoTrader"] as const;
/** Auto-scan cadence: the scanner refreshes every index this often in market hours. */
export const AUTO_SCAN_MS = 5_000;
/** Seconds after each minute's close: the 1-minute candle has to be complete in the feed. */
const AFTER_CLOSE_MS = 6_000;
const holder = globalThis as typeof globalThis & { __tradeaiPdlAutoTrader?: State };
const fresh = (): State => ({ autoScan: false, scanTimer: null, scanning: new Set(), lastAutoScanAt: null, autoScans: 0, enabled: false, updatedAt: null, loaded: false, timer: null, busy: false, deps: null, lastRunAt: null, nextRunAt: null, lastPlacedAt: null, events: [], lastByIndex: {} });
const state = (holder.__tradeaiPdlAutoTrader ??= fresh());

function defaultDeps(): AutoDeps {
  return {
    run: (index) => runPdlBf(index, { place: true }),
    now: () => Date.now(),
    load: async () => { const snapshot = await getDoc(doc(db, ...CONFIG_DOC)); return snapshot.exists() ? snapshot.data() as { enabled?: boolean } : null; },
    save: async (config) => { await setDoc(doc(db, ...CONFIG_DOC), config); },
    scan: (index) => runPdlBf(index, { place: false }),
    runBb: (index, options) => runPdlBb(index, options),
    scanAllowed: () => marketOpenIst() && growwConfigured(),
  };
}
const deps = () => (state.deps ??= defaultDeps());

function record(event: Omit<AutoEvent, "at">) {
  const full = { ...event, at: new Date(deps().now()).toISOString() };
  state.lastByIndex[event.index] = full;
  const last = state.events[0];
  if (!(last && last.index === full.index && last.status === full.status && last.text === full.text)) { state.events = [full, ...state.events].slice(0, 30); emitLive("auto"); }
}

async function ensureLoaded() {
  if (state.loaded) return;
  state.loaded = true;
  try { const saved = await deps().load(); state.enabled = Boolean(saved?.enabled); state.autoScan = Boolean(saved?.autoScan); state.updatedAt = saved?.updatedAt ?? null; } catch { state.enabled = false; }
}

/** One pass: every index of the strategy's list inside its entry window. Public for tests. */
export async function pdlAutoTraderTick() {
  if (state.busy) return { skipped: "busy" as const };
  state.busy = true;
  try {
    await ensureLoaded();
    state.lastRunAt = new Date(deps().now()).toISOString();
    if (!state.enabled) return { skipped: "off" as const };
    if (!engineAllowed()) return { skipped: "viewer" as const };
    const now = deps().now();
    const indices = pdlBfConfigNow().underlyings;
    const tradable = indices.filter((index) => entryOpen(index, now));
    for (const index of indices.filter((item) => !tradable.includes(item))) record({ index, status: "BLOCKED", text: `Market closed for new entries (${entryWindowLabel(index)} on trading days)` });
    if (!tradable.length) return { skipped: "hours" as const };
    let placed: string | null = null;
    // PDL-BF runs one strike per index side by side (or only the first-confirmed index; the runner decides).
    for (const index of tradable) {
      const result = await deps().run(index).catch((error: unknown) => ({ placed: false, waiting: false, error: error instanceof Error ? error.message : "run failed", summary: "" }) as RunResult);
      if (result.placed) { state.lastPlacedAt = new Date(deps().now()).toISOString(); placed ??= index; record({ index, status: "PLACED", text: result.summary }); continue; }
      if (result.waiting) { record({ index, status: "WAITING", text: result.summary || "PDL-BF: waiting for a confirmed setup" }); continue; }
      record({ index, status: result.blockedByOpenTrade ? "IN_TRADE" : "BLOCKED", text: result.error ?? "Not placed" });
    }
    // The index Bollinger reversal strategy: its own on / off switch and index list.
    const bb = pdlBfConfigNow().bbReversal;
    if (bb?.enabled && deps().runBb) {
      for (const index of bb.underlyings.filter((item) => entryOpen(item, now))) {
        const label = `BB ${index}`;
        const result = await deps().runBb!(index, { place: true }).catch((error: unknown) => ({ placed: false, waiting: false, error: error instanceof Error ? error.message : "run failed", summary: "" }) as RunResult);
        if (result.placed) { state.lastPlacedAt = new Date(deps().now()).toISOString(); placed ??= label; record({ index: label, status: "PLACED", text: result.summary }); continue; }
        record({ index: label, status: result.waiting ? "WAITING" : result.blockedByOpenTrade ? "IN_TRADE" : "BLOCKED", text: result.waiting ? result.summary : result.error ?? "Not placed" });
      }
    }
    return { placed };
  } finally {
    state.busy = false;
  }
}

/**
 * One auto-scan pass (every AUTO_SCAN_MS): a read-only scan of every index that is not already being
 * scanned. It runs while the Auto-scan switch is on, and also whenever an app is watching live
 * (WebSocket / the phone's own screen), so the scanner updates by itself without a "Scan now". It steps aside while the entry pass runs, and for the first 20 s of each minute while
 * auto-enter is on, so the minute's placement pass gets Groww's request budget first.
 */
export async function pdlAutoScanTick() {
  await ensureLoaded();
  const now = deps().now();
  if (!(state.autoScan || liveViewers() > 0) || !engineAllowed() || state.busy) return { skipped: true as const };
  if (!(deps().scanAllowed?.(now) ?? true)) return { skipped: true as const };
  if (state.enabled && now % 60_000 < 20_000) return { skipped: true as const };
  const scan = deps().scan ?? ((index: string) => runPdlBf(index, { place: false }));
  const started: string[] = [];
  for (const index of pdlBfConfigNow().underlyings) {
    if (state.scanning.has(index)) continue;
    state.scanning.add(index);
    started.push(index);
    void scan(index).catch(() => null).finally(() => state.scanning.delete(index));
  }
  const bb = pdlBfConfigNow().bbReversal;
  if (bb?.enabled && deps().runBb) for (const index of bb.underlyings) {
    const key = `BB:${index}`;
    if (state.scanning.has(key)) continue;
    state.scanning.add(key);
    started.push(key);
    void deps().runBb!(index, { place: false }).catch(() => null).finally(() => state.scanning.delete(key));
  }
  if (started.length) { state.autoScans += 1; state.lastAutoScanAt = new Date(now).toISOString(); }
  return { skipped: false as const, started };
}

function startAutoScan() {
  if (state.scanTimer) return;
  state.scanTimer = setInterval(() => { void pdlAutoScanTick(); }, AUTO_SCAN_MS);
  state.scanTimer.unref?.();
}

export async function setPdlAutoScan(on: boolean) {
  await ensureLoaded();
  state.autoScan = on;
  state.updatedAt = new Date(deps().now()).toISOString();
  record({ index: "ALL", status: on ? "WAITING" : "BLOCKED", text: on ? `Auto-scan on: every index is scanned every ${AUTO_SCAN_MS / 1000} s in market hours, app open or not` : "Auto-scan off: the scanner updates live while the app is open, and every minute when auto-enter is on" });
  await deps().save({ enabled: state.enabled, autoScan: on, updatedAt: state.updatedAt }).catch(() => undefined);
  return pdlAutoTraderStatus();
}

function schedule() {
  if (state.timer) clearTimeout(state.timer);
  const now = deps().now();
  const next = Math.ceil((now - AFTER_CLOSE_MS) / 60_000) * 60_000 + AFTER_CLOSE_MS;
  const at = next > now ? next : next + 60_000;
  state.nextRunAt = new Date(at).toISOString();
  state.timer = setTimeout(() => { void pdlAutoTraderTick().finally(schedule); }, at - now);
  state.timer.unref?.();
}

/** Start once per server process (idempotent): loads the saved switch and runs after every 1m close. */
export function ensurePdlAutoTrader(injected?: AutoDeps) {
  if (injected) state.deps = injected;
  if (state.timer || (process.env.VITEST && !injected) || process.env.ENGINE === "off") return;
  void ensureLoaded();
  schedule();
  startAutoScan();
}

export async function setPdlAutoTrader(enabled: boolean) {
  await ensureLoaded();
  state.enabled = enabled;
  state.updatedAt = new Date(deps().now()).toISOString();
  record({ index: "ALL", status: enabled ? "WAITING" : "BLOCKED", text: enabled ? `Auto-execution on: confirmed PDL-BF setups on ${pdlBfConfigNow().underlyings.join(", ")} are placed on the paper Smart Scalper` : "Auto-execution off: setups are scanned and shown, not placed" });
  await deps().save({ enabled, autoScan: state.autoScan, updatedAt: state.updatedAt }).catch(() => undefined);
  return pdlAutoTraderStatus();
}

export async function pdlAutoTraderStatus() {
  await ensureLoaded();
  return { enabled: state.enabled, autoScan: state.autoScan, autoScanEveryMs: AUTO_SCAN_MS, lastAutoScanAt: state.lastAutoScanAt, autoScans: state.autoScans, updatedAt: state.updatedAt, running: Boolean(state.timer), lastRunAt: state.lastRunAt, nextRunAt: state.nextRunAt, lastPlacedAt: state.lastPlacedAt, lastByIndex: state.lastByIndex, events: state.events.slice(0, 15) };
}

/** Tests only. */
export function resetPdlAutoTrader() {
  if (state.timer) clearTimeout(state.timer);
  if (state.scanTimer) clearInterval(state.scanTimer);
  Object.assign(state, fresh());
}
