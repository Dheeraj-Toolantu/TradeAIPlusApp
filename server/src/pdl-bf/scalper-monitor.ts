import { engineAllowed } from "../lib/engine-gate";
import type { ScalperBar, ScalperContract } from "../paper/smart-scalper";
import { getScalper } from "../lib/scalper-instance";
import { optionQuote } from "../groww/market-data";
import { emitLive } from "../lib/live-bus";
import { indexSpot } from "../groww/index-data";

/**
 * Server-side exit monitor for the paper Smart Scalper, ported from TradePlusAI
 * apps/web/lib/scalper-monitor.ts. Every 5 seconds it fetches the live premium of each open leg and
 * calls SmartScalper.manage(): PDL-BF's fixed stop / target, trade 2's T1 / T2 / trailing ladder, the
 * hard max loss and the 15:30 square-off, with or without a phone looking at the app.
 *
 * PDL-BF exits use only the premium (no index level, momentum or time exit), so the 1-minute tape the
 * web monitor also fetched is not needed here. Sweep Reversal exits on the INDEX level: for an index
 * with an open Sweep Reversal position the index spot is fetched too.
 */
export type MonitorDeps = {
  optionQuote(symbol: string, underlying: string): Promise<number | null>;
  spot(underlying: string): Promise<number | null>;
  bars(underlying: string): Promise<ScalperBar[]>;
  now(): number;
};
type MonitorState = { timer: ReturnType<typeof setInterval> | null; busy: boolean; ticks: number; lastTickAt: string | null; lastError: string | null; managed: number; exits: number; deps: MonitorDeps | null };

export const SCALPER_MONITOR_MS = 5_000;
const holder = globalThis as typeof globalThis & { __tradeaiScalperMonitor?: MonitorState };
const state = (holder.__tradeaiScalperMonitor ??= { timer: null, busy: false, ticks: 0, lastTickAt: null, lastError: null, managed: 0, exits: 0, deps: null });

function defaultDeps(): MonitorDeps {
  return { optionQuote, spot: indexSpot, bars: async () => [], now: () => Date.now() };
}

function quoteContract(symbol: string, premium: number): ScalperContract {
  return { symbol, contract: /PE$/.test(symbol.replace(/[^a-zA-Z0-9]/g, "").toUpperCase()) ? "PUT" : "CALL", expiry: "", strike: 0, premium, bid: premium, ask: premium, openInterest: 0, volume: 0, iv: 0, delta: 0, theta: 0, lotSize: 0, tickSize: 0.05 };
}

/** One pass over every underlying with open scalper positions. Public for tests. */
export async function scalperMonitorTick(deps: MonitorDeps = state.deps ?? defaultDeps()) {
  if (state.busy || !engineAllowed()) return { skipped: true as const };
  state.busy = true;
  try {
    state.ticks += 1;
    state.lastTickAt = new Date(deps.now()).toISOString();
    const scalper = getScalper();
    const book = await scalper.openBook();
    const sweeping = new Set((await scalper.snapshot()).positions.filter((position) => position.status === "OPEN" && position.trail?.rule === "SWEEP_REV").map((position) => position.underlying));
    state.managed = book.reduce((sum, item) => sum + item.symbols.length, 0);
    let exits = 0;
    for (const { underlying, symbols } of book) {
      const [spot, bars, quotes] = await Promise.all([
        sweeping.has(underlying) ? deps.spot(underlying).catch(() => null) : Promise.resolve(null),
        deps.bars(underlying).catch(() => [] as ScalperBar[]),
        Promise.all(symbols.map(async (symbol) => [symbol, await deps.optionQuote(symbol, underlying).catch(() => null)] as const)),
      ]);
      const contracts = quotes.filter(([, price]) => price !== null && price > 0).map(([symbol, price]) => quoteContract(symbol, price!));
      // Without a fresh option quote nothing is marked; the square-off still runs.
      const result = await scalper.manage({ symbol: underlying, spot: spot ?? 0, bars, contracts });
      exits += result.exited.length;
    }
    state.exits += exits;
    state.lastError = null;
    // Open positions were re-marked (P&L) or exited: push them to the apps watching live.
    if (book.length) emitLive(exits ? "exit" : "positions");
    return { skipped: false as const, underlyings: book.length, exits };
  } catch (error) {
    state.lastError = error instanceof Error ? error.message : String(error);
    return { skipped: false as const, error: state.lastError };
  } finally {
    state.busy = false;
  }
}

/** Start the monitor once per server process (idempotent). */
export function ensureScalperMonitor(deps?: MonitorDeps) {
  if (deps) state.deps = deps;
  if (state.timer || (process.env.VITEST && !deps) || process.env.ENGINE === "off") return;
  state.timer = setInterval(() => { void scalperMonitorTick(); }, SCALPER_MONITOR_MS);
  state.timer.unref?.();
}

export function scalperMonitorStatus() {
  return { running: Boolean(state.timer), intervalMs: SCALPER_MONITOR_MS, ticks: state.ticks, lastTickAt: state.lastTickAt, lastError: state.lastError, managedLegs: state.managed, exits: state.exits };
}

/** Tests only. */
export function stopScalperMonitor() {
  if (state.timer) clearInterval(state.timer);
  Object.assign(state, { timer: null, busy: false, ticks: 0, lastTickAt: null, lastError: null, managed: 0, exits: 0, deps: null });
}
