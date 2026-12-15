import { backtestPdlBf } from "./strategy/pdl-bf-backtest";
import { compareEntryRules } from "./strategy/pdl-bf-compare";
import { istDateOf, selectStrikes, type PdlBfContractInfo } from "./strategy/pdl-bf-engine";
import { journalCsv, type PdlBfJournalEntry } from "./strategy/pdl-bf-journal";
import { lastPdlBfScanAt, pdlBfConfigNow, pdlBfDashboard, pdlBfJournalRows, runPdlBf, setPdlBfConfig } from "./pdl-bf/runner";
import { scalperMonitorStatus } from "./pdl-bf/scalper-monitor";
import { pdlAutoTraderStatus, setPdlAutoScan, setPdlAutoTrader } from "./pdl-bf/auto-trader";
import { getScalper } from "./lib/scalper-instance";
import { getActiveOrdersFromFirestore } from "./lib/firestore-orders";
import { readSafeModeState } from "./lib/safe-mode";
import { growwConfigured, marketOpenIst } from "./groww/groww-transport";
import { emitLive, liveViewers } from "./lib/live-bus";
import { optionChain, optionHistory, safeMarketDataError } from "./groww/market-data";
import { indexCandles } from "./groww/index-data";
import { derivativesFor, nearestOptionExpiry } from "./groww/underlying-catalog";
import { isSweepIndex, istDateOf as sweepIstDate } from "./strategy/sweep-reversal/sweep-reversal-engine";
import { backtestSweepReversal } from "./strategy/sweep-reversal/sweep-backtest";
import { runSweepReversal, setSweepReversalConfig, sweepConfigFor, sweepReversalDashboard, sweepSettingsLoaded } from "./sweep/runner";

/**
 * The PDL-BF app API as plain functions, shared by the Express server (server.ts) and the Android app,
 * which runs this same engine on the phone (client/src/engine). Same data, same actions.
 */
export class ApiError extends Error { constructor(readonly status: number, message: string) { super(message); } }

const SCAN_EVERY_MS = 60_000;
const scanning = new Set<string>();
const round2 = (value: number) => Math.round(value * 100) / 100;

/** ENGINE=off: open PDL-BF positions straight from the shared orders collection. */
async function viewerPositions() {
  const orders = await getActiveOrdersFromFirestore().catch(() => []);
  return orders.filter((order) => order.trailRule === "PDL_BF" && ["OPEN", "FILLED"].includes(order.status)).map((order) => {
    const value = Number(order.currentPrice ?? order.price);
    const quantity = Number(order.quantity);
    const stage = String(order.trailStage ?? "INITIAL");
    return {
      id: order.referenceId ?? order.id, label: order.symbol, underlying: order.underlying ?? "", status: "OPEN", side: /PE$/.test(order.symbol) ? "PE" : "CE",
      legs: [{ symbol: order.symbol, quantity, entry: Number(order.price), ltp: value }], entry: Number(order.price), value, quantity,
      pnl: round2((value - Number(order.price)) * quantity), stop: order.stopLoss ?? null, target: order.target ?? null, ladder: order.ladder ?? null,
      highWater: order.highWaterMark ?? Number(order.price), openedAt: order.createdAt, reason: order.source ?? "", trail: { rule: "PDL_BF", stage },
      state: stage === "TRAILING" ? "TRAILING" : stage === "BREAKEVEN" ? "BREAKEVEN_PROTECTED" : "OPEN_INITIAL",
    };
  });
}

/** Today's P&L for the scanner's P&L card: net realised (journal, incl. booked T1 / T2 slices) + live unrealised. */
function dayBook(journal: PdlBfJournalEntry[], positions: Array<{ pnl: number }>) {
  const today = istDateOf(Date.now());
  const rows = journal.filter((entry) => entry.tradingDate === today);
  const closed = rows.filter((entry) => entry.status === "CLOSED");
  const realized = round2(rows.reduce((sum, entry) => sum + (entry.status === "CLOSED" ? Number(entry.netPnl ?? 0) : (entry.scaleOuts ?? []).reduce((total, slice) => total + slice.netPnl, 0)), 0));
  const unrealized = round2(positions.reduce((sum, position) => sum + Number(position.pnl ?? 0), 0));
  const wins = closed.filter((entry) => Number(entry.netPnl ?? 0) > 0).length;
  return { date: today, realized, unrealized, total: round2(realized + unrealized), trades: rows.length, open: rows.filter((entry) => entry.status === "OPEN").length, wins, losses: closed.length - wins, winRate: closed.length ? round2((wins / closed.length) * 100) : 0 };
}

/** The whole dashboard: scanner, signals, positions + P&L, journal, alerts, config, auto-execute, health. */
export async function pdlBfDashboardPayload(options: { engineOn: boolean; scan: boolean }) {
  const auto = await pdlAutoTraderStatus();
  // Keep the scanner fresh while someone is looking, even with auto-execution off (read-only),
  // in the BACKGROUND and only in market hours: the app gets the last results at once.
  // (Not needed while auto-scan runs, or while an app watches live: every index is scanned every 5 s.)
  if (options.scan && !(options.engineOn && (auto.autoScan || liveViewers() > 0)) && marketOpenIst() && growwConfigured()) {
    for (const index of pdlBfConfigNow().underlyings) {
      if (options.engineOn && auto.enabled) continue; // the auto-trader already scans every index every minute
      if (Date.now() - (lastPdlBfScanAt(index) ?? 0) <= SCAN_EVERY_MS || scanning.has(index)) continue;
      scanning.add(index);
      void runPdlBf(index, { place: false }).catch(() => null).finally(() => scanning.delete(index));
    }
  }
  const dashboard = await pdlBfDashboard();
  const positions = options.engineOn ? dashboard.positions : await viewerPositions();
  const safety = readSafeModeState();
  return {
    ...dashboard, positions, autoTrader: auto, book: dayBook(dashboard.journal, positions as Array<{ pnl: number }>),
    engine: options.engineOn ? "on" as const : "off" as const, groww: growwConfigured(), marketOpen: marketOpenIst(), monitor: scalperMonitorStatus(),
    safety: safety.killSwitch ? `Kill switch: ${safety.killSwitchReason}` : safety.safeMode ? `Safe mode: ${safety.safeModeReason}` : null,
    serverTime: new Date().toISOString(),
  };
}

export async function pdlBfJournalCsv() { return journalCsv(await pdlBfJournalRows()); }

/** POST actions: config | scan | backtest | auto | exit | exitAll. Throws ApiError for client errors. */
export async function pdlBfAction(body: Record<string, unknown>, options: { engineOn: boolean }): Promise<Record<string, unknown>> {
  const action = String(body.action ?? "");
  try {
    if (action.startsWith("sweep")) return await sweepAction(action, body, options);
    if (action === "config") return { config: await setPdlBfConfig((body.config && typeof body.config === "object" ? body.config : {}) as Record<string, unknown>) };
    if (action === "scan") return await runPdlBf(String(body.underlying ?? "NIFTY"), { place: false }) as unknown as Record<string, unknown>;
    if (action === "backtest") return await recentBacktest(String(body.underlying ?? "NIFTY").toUpperCase());
    if (action === "compare") return await compareRules(String(body.underlying ?? "NIFTY").toUpperCase());
    if (!options.engineOn && ["auto", "autoScan", "exit", "exitAll"].includes(action)) throw new ApiError(409, "This app runs as a viewer: auto-execution and exits are handled by the trading engine.");
    if (action === "autoScan") return await setPdlAutoScan(body.enabled === true) as unknown as Record<string, unknown>;
    if (action === "auto") return await setPdlAutoTrader(body.enabled === true) as unknown as Record<string, unknown>;
    if (action === "exit" || action === "exitAll") {
      const scalper = getScalper();
      const open = (await scalper.snapshot()).positions.filter((position) => position.trail?.rule === "PDL_BF");
      const ids = action === "exitAll" ? open.map((position) => position.id) : open.filter((position) => position.id === String(body.id ?? "")).map((position) => position.id);
      if (!ids.length) throw new ApiError(404, "That position is not open any more.");
      const result = await scalper.exit(String(open.find((position) => ids.includes(position.id))?.underlying ?? "NIFTY"), ids);
      emitLive("exit");
      return { summary: result.summary };
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(503, safeMarketDataError(error, error instanceof Error ? error.message : "PDL-BF request failed"));
  }
  throw new ApiError(400, "Unknown action");
}

/**
 * Entry-rule comparison on 1-minute candles (pdl-bf-compare): today's 1-candle rule against the
 * 2-candle rules, on the current expiry's ATM ± N contracts over the recent days Groww returns.
 */
async function compareRules(underlying: string) {
  const config = pdlBfConfigNow();
  const chain = await optionChain(underlying);
  if (!chain.contracts.length || !(chain.spot > 0)) throw new Error(`No option chain for ${underlying}.`);
  const rows = selectStrikes(chain.contracts.map((row) => ({ row, strike: row.strike, optionType: (row.contract === "PUT" ? "PE" : "CE") as "CE" | "PE" })), chain.spot, config).map((item) => item.row);
  // Groww may cap the 1-minute range: ask for 7 days, then fewer.
  const minuteHistory = async (symbol: string) => {
    for (const days of [7, 3, 1]) {
      const candles = await optionHistory(symbol, "1m", days).catch(() => []);
      if (candles.length) return candles;
    }
    return [];
  };
  const contracts = await Promise.all(rows.map(async (row) => {
    const [fiveMinute, oneMinute] = await Promise.all([optionHistory(row.symbol, "5m", 10).catch(() => []), minuteHistory(row.symbol)]);
    const contract: PdlBfContractInfo = { symbol: row.symbol, underlying, optionType: row.contract === "PUT" ? "PE" : "CE", strike: row.strike, expiry: row.expiry || chain.expiry, lotSize: row.lotSize, tickSize: row.tickSize || 0.05, freezeQuantity: row.freezeQuantity };
    return { contract, fiveMinute, oneMinute };
  }));
  if (!contracts.some((item) => item.oneMinute.length)) throw new Error(`Groww returned no 1-minute candles for ${underlying}.`);
  return { underlying, ...compareEntryRules({ contracts, config }) };
}

/**
 * Replay of the recent days on the current expiry's ATM ± N contracts (as TradePlusAI): a sanity
 * check, not a 6-12 month evaluation (only currently listed contracts; strikes around TODAY's spot).
 */
async function recentBacktest(underlying: string) {
  const config = pdlBfConfigNow();
  const chain = await optionChain(underlying);
  if (!chain.contracts.length || !(chain.spot > 0)) throw new Error(`No option chain for ${underlying}.`);
  const rows = selectStrikes(chain.contracts.map((row) => ({ row, strike: row.strike, optionType: (row.contract === "PUT" ? "PE" : "CE") as "CE" | "PE" })), chain.spot, config).map((item) => item.row);
  const contracts = await Promise.all(rows.map(async (row) => {
    const candles = await optionHistory(row.symbol, `${config.timeframeMinutes}m`, 10).catch(() => []);
    const contract: PdlBfContractInfo = { symbol: row.symbol, underlying, optionType: row.contract === "PUT" ? "PE" : "CE", strike: row.strike, expiry: row.expiry || chain.expiry, lotSize: row.lotSize, tickSize: row.tickSize || 0.05, freezeQuantity: row.freezeQuantity };
    return { contract, candles };
  }));
  const result = backtestPdlBf({ contracts, config, capital: Number(process.env.PAPER_CAPITAL ?? 100_000) });
  return { underlying, contracts: contracts.length, ...result, assumptions: [...result.assumptions, "Recent-days replay of currently listed contracts only (survivorship bias); not a substitute for a 6-12 month evaluation."] };
}

// ---- Sweep Reversal (scalper strategy) ---------------------------------------------------------------
const DAY_MS = 86_400_000;

/** sweep | sweepConfig | sweepScan | sweepBacktest | sweepExit | sweepExitAll */
async function sweepAction(action: string, body: Record<string, unknown>, options: { engineOn: boolean }): Promise<Record<string, unknown>> {
  if (action === "sweep") return await sweepReversalDashboard() as unknown as Record<string, unknown>;
  if (action === "sweepConfig") {
    const input = (body.config && typeof body.config === "object" ? body.config : {}) as Record<string, unknown>;
    try { return { settings: await setSweepReversalConfig(input as Parameters<typeof setSweepReversalConfig>[0]) }; } catch (error) { throw new ApiError(409, error instanceof Error ? error.message : "Not saved"); }
  }
  const underlying = String(body.underlying ?? "NIFTY").toUpperCase();
  if (action === "sweepScan") return await runSweepReversal(underlying, { place: false }) as unknown as Record<string, unknown>;
  if (action === "sweepBacktest") return await sweepBacktest(underlying, Number(body.days));
  if (action === "sweepExit" || action === "sweepExitAll") {
    if (!options.engineOn) throw new ApiError(409, "This app runs as a viewer: exits are handled by the trading engine.");
    const scalper = getScalper();
    const open = (await scalper.snapshot()).positions.filter((position) => position.status === "OPEN" && position.trail?.rule === "SWEEP_REV");
    const chosen = action === "sweepExitAll" ? open : open.filter((position) => position.id === String(body.id ?? ""));
    if (!chosen.length) throw new ApiError(404, "That position is not open any more.");
    const summaries: string[] = [];
    for (const index of [...new Set(chosen.map((position) => position.underlying))]) {
      const result = await scalper.exit(index, chosen.filter((position) => position.underlying === index).map((position) => position.id));
      summaries.push(result.summary);
    }
    emitLive("exit");
    return { summary: summaries.join(" · ") };
  }
  throw new ApiError(400, "Unknown action");
}

/**
 * Sweep Reversal backtest on NIFTY, BANKNIFTY or SENSEX: the index's 5-minute candles for the last
 * `days` calendar days (plus a week of warm-up) from Groww, replayed through the live engine.
 */
async function sweepBacktest(underlying: string, daysInput: number) {
  if (!isSweepIndex(underlying)) throw new ApiError(400, "Backtest NIFTY, BANKNIFTY or SENSEX.");
  const days = Math.min(90, Math.max(5, Math.round(Number.isFinite(daysInput) ? daysInput : 30)));
  const settings = await sweepSettingsLoaded();
  const config = sweepConfigFor(underlying, settings);
  const now = Date.now();
  const history = await indexCandles(underlying, now - (days + 7) * DAY_MS, now, "backtest");
  if (!history.candles.length) throw new Error(`Groww returned no ${underlying} 5-minute candles.`);
  const derivatives = await derivativesFor(underlying).catch(() => null);
  const expiry = derivatives ? nearestOptionExpiry(derivatives) : null;
  const lotSize = Number(derivatives?.options.find((item) => item.expiryDate === expiry)?.lotSize ?? 0) || ({ NIFTY: 65, BANKNIFTY: 30, SENSEX: 20 } as const)[underlying];
  const result = backtestSweepReversal({
    underlying, candles: history.candles, config, lotSize, delta: settings.selector.deltaTarget, slippagePct: settings.selector.slippagePct,
    exchange: underlying === "SENSEX" ? "BSE" : "NSE", fromDate: sweepIstDate(now - days * DAY_MS),
  });
  return {
    ...result, requestedDays: days, lotSize, volumeSource: history.volumeSource, candles: history.candles.length,
    assumptions: [...result.assumptions, history.volumeSource ? `Volume: ${history.volumeSource.replace(/^LISTED_FUTURES:/, "listed futures ")} (expired contracts are not in Groww's list).` : "No futures volume: the relative-volume gate could not be checked (VWAP unavailable) — expect few or no setups."],
  };
}
