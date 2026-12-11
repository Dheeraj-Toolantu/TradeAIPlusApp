import {
  istDateOf, istMinutesOf, minutesToHhmm, normaliseCandles, optionCharges, previousDayLevels, scoreStrikes, selectStrikes,
  type PdlBfCandle,
} from "../strategy/pdl-bf-engine";
import { BB_MODULE_NAMES, BB_MODULES, evaluateBbReversal, istHhmm, premiumStop, roomToTarget, type BbReversalConfig, type BbSetup, type RelativeStrength } from "../strategy/bb-reversal";
import type { PdlBfJournalEntry } from "../strategy/pdl-bf-journal";
import { valueOption, type PositionView, type ScalperPlan } from "../paper/smart-scalper";
import { readSafeModeState } from "../lib/safe-mode";
import { getScalper } from "../lib/scalper-instance";
import { emitLive } from "../lib/live-bus";
import { indexFutureHistory, optionChain, optionHistory } from "../groww/market-data";
import { ensureScalperMonitor } from "./scalper-monitor";
import * as store from "./journal-store";
import { loadPdlBfConfig, pdlBfAlert, registerPdlBfTrade, type ChainRow, type ChainSnapshot, type RunResult } from "./runner";

/*
 * Live runner of the index PDL / PDH Bollinger reversal strategy (strategy/bb-reversal.ts), paper only.
 *
 * Each pass (after every 1-minute close, with the PDL-BF auto-trader): read the near-month future's 5-minute
 * candles (signal) and, while a setup waits for its trigger, its 1-minute candles (trigger); evaluate both
 * sides; and, when a 1-minute candle has just broken the confirmation high (CE) / low (PE), buy the best
 * liquid CE / PE by strike score. Stop: the index stop translated through |delta|, capped by the hard
 * premium loss; target: riskReward × R. The trade goes on the paper Smart Scalper under the PDL-BF rule
 * (fixed stop / target, its daily trade cap and loss limit) and into the PDL-BF journal (levelKind BB_PDL / BB_PDH).
 *
 * Off by default: bbReversal.enabled. Nothing is fetched or placed while it is off.
 */

export type BbSignal = {
  setupId: string; underlying: string; side: "CE" | "PE"; levelKind: "PDL" | "PDH"; level: number; state: BbSetup["state"];
  futureSymbol: string; sweepTime: string | null; sweepExtreme: number | null; sweepDepth: number | null;
  confirmation: { time: string; open: number; high: number; low: number; close: number; volume: number } | null;
  triggerLevel: number | null; triggerDeadline: string | null; trigger: { time: string; price: number } | null; indexStop: number | null;
  verdict: string | null; score: number | null; scoreLabel: string | null; label: string | null;
  r1: boolean | null; r2: string | null; r3: boolean | null; r4: boolean | null;
  bands: { middle: number; upper: number; lower: number; percentB: number | null; bandwidth: number | null; bandwidthChange: number | null } | null;
  modules: Array<{ key: string; name: string; mode: string; pass: boolean | null; detail: string }>;
  eligible: boolean; blockReasons: string[]; note: string; validation: string; updatedAt: string;
  order: { symbol: string; entry: number; stop: number; target: number; lots: number; quantity: number; room: string } | null;
};

export type BbDeps = {
  chain(underlying: string): Promise<ChainSnapshot | null>;
  /** Index (near-month future) candles of the timeframe, oldest first, with the future's trading symbol. */
  indexCandles(underlying: string, timeframeMinutes: number): Promise<{ symbol: string; candles: PdlBfCandle[] }>;
  /** Premium candles of an option (CE/PE relative strength). */
  optionCandles(symbol: string): Promise<PdlBfCandle[]>;
  now(): number;
  safety(): { blocked: string | null };
  availableFunds(): number;
};

type State = {
  deps: BbDeps | null; date: string;
  candles: Map<string, { bucket: number; symbol: string; candles: PdlBfCandle[] }>;
  signals: Map<string, BbSignal>; lastStates: Map<string, string>; placed: Map<string, string>; validation: Map<string, string>;
  lastScanAt: Map<string, number>; lastSummary: Map<string, string>;
};
const holder = globalThis as typeof globalThis & { __tradeaiBbRunner?: State };
const fresh = (): State => ({ deps: null, date: "", candles: new Map(), signals: new Map(), lastStates: new Map(), placed: new Map(), validation: new Map(), lastScanAt: new Map(), lastSummary: new Map() });
const state = (holder.__tradeaiBbRunner ??= fresh());
const round2 = (value: number) => Math.round(value * 100) / 100;
const iso = (ms: number | null | undefined) => (ms == null || !Number.isFinite(ms) ? null : new Date(ms).toISOString());
const optionTypeOf = (row: ChainRow): "CE" | "PE" => (row.contract === "PUT" ? "PE" : "CE");
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function defaultDeps(): BbDeps {
  return {
    chain: async (underlying) => {
      const body = await optionChain(underlying).catch(() => null);
      if (!body || !Array.isArray(body.contracts) || !(Number(body.spot) > 0)) return null;
      return { spot: Number(body.spot), expiry: String(body.expiry ?? ""), contracts: body.contracts.map((row) => ({ ...row, expiry: row.expiry || String(body.expiry ?? "") })), updatedAt: Date.parse(String(body.updatedAt ?? "")) || Date.now() };
    },
    indexCandles: (underlying, minutes) => indexFutureHistory(underlying, `${minutes}m`, minutes === 1 ? 1 : 7),
    optionCandles: (symbol) => optionHistory(symbol, "5m", 1).catch(() => [] as PdlBfCandle[]),
    now: () => Date.now(),
    safety: () => { const safety = readSafeModeState(); return { blocked: safety.killSwitch ? `KILL_SWITCH_ACTIVE: ${safety.killSwitchReason}` : safety.safeMode ? `SAFE_MODE_ACTIVE: ${safety.safeModeReason}` : null }; },
    availableFunds: () => Number(process.env.PAPER_CAPITAL ?? 100_000),
  };
}
const deps = () => (state.deps ??= defaultDeps());

function rollDay(now: number) {
  const today = istDateOf(now);
  if (state.date === today) return;
  state.date = today;
  state.candles.clear(); state.signals.clear(); state.lastStates.clear(); state.validation.clear(); state.lastSummary.clear();
  for (const setupId of [...state.placed.keys()]) if (!setupId.includes(`:${today}:`)) state.placed.delete(setupId);
}

/** Candles re-read only once a new candle of the timeframe has completed. */
async function cached(key: string, minutes: number, now: number, load: () => Promise<{ symbol: string; candles: PdlBfCandle[] }>) {
  const interval = minutes * 60_000;
  const lastCompletedStart = Math.floor((now + 330 * 60_000) / interval) * interval - 330 * 60_000 - interval;
  const hit = state.candles.get(key);
  if (hit && hit.bucket >= lastCompletedStart) return hit;
  const result = await load().catch(() => null);
  const candles = normaliseCandles(result?.candles ?? []);
  if (!candles.length) return hit ?? { bucket: -Infinity, symbol: result?.symbol ?? "", candles: [] };
  const entry = { bucket: candles.some((candle) => candle.time >= lastCompletedStart) ? lastCompletedStart : -Infinity, symbol: result!.symbol, candles };
  state.candles.set(key, entry);
  return entry;
}

/** CE and PE premium change (percent) from before the sweep to the confirmation close, at the ATM strike. */
async function relativeStrengthReader(chain: ChainSnapshot | null, now: number): Promise<((from: number, to: number) => RelativeStrength) | undefined> {
  if (!chain) return undefined;
  const strikes = [...new Set(chain.contracts.map((row) => row.strike))];
  if (!strikes.length) return undefined;
  const atm = strikes.reduce((best, strike) => (Math.abs(strike - chain.spot) < Math.abs(best - chain.spot) ? strike : best), strikes[0]);
  const ce = chain.contracts.find((row) => row.strike === atm && optionTypeOf(row) === "CE");
  const pe = chain.contracts.find((row) => row.strike === atm && optionTypeOf(row) === "PE");
  if (!ce || !pe) return undefined;
  const [ceCandles, peCandles] = await Promise.all([ce, pe].map(async (row) => (await cached(`OPT:${row.symbol}`, 5, now, async () => ({ symbol: row.symbol, candles: await deps().optionCandles(row.symbol) }))).candles));
  const change = (candles: PdlBfCandle[], from: number, to: number) => {
    const before = candles.filter((candle) => candle.time < from).at(-1);
    const after = candles.filter((candle) => candle.time + 5 * 60_000 <= to).at(-1);
    return before && after && before.close > 0 ? round2(((after.close - before.close) / before.close) * 100) : null;
  };
  return (from, to) => {
    const cePct = change(ceCandles, from, to);
    const pePct = change(peCandles, from, to);
    return cePct === null || pePct === null ? null : { cePct, pePct };
  };
}

function signalOf(setup: BbSetup, futureSymbol: string, now: number): BbSignal {
  const previous = state.signals.get(setup.setupId);
  const reading = setup.reading;
  const c = setup.confirmation;
  return {
    setupId: setup.setupId, underlying: setup.underlying, side: setup.side, levelKind: setup.levelKind, level: setup.level, state: setup.state, futureSymbol,
    sweepTime: iso(setup.sweepTime), sweepExtreme: setup.sweepExtreme, sweepDepth: setup.sweepDepth,
    confirmation: c ? { time: new Date(c.time).toISOString(), open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume } : null,
    triggerLevel: setup.triggerLevel, triggerDeadline: iso(setup.triggerDeadline), trigger: setup.trigger ? { time: new Date(setup.trigger.time).toISOString(), price: setup.trigger.price } : null, indexStop: setup.indexStop,
    verdict: reading?.verdict ?? null, score: reading?.score ?? null, scoreLabel: reading?.scoreLabel ?? null, label: reading?.label ?? null,
    r1: reading?.r1 ?? null, r2: reading ? (reading.r2.strong ? "STRONG" : reading.r2.flag ? "FLAG" : "NONE") : null, r3: reading?.r3 ?? null, r4: reading?.r4 ?? null,
    bands: reading?.bands ?? null,
    modules: reading ? BB_MODULES.map((key) => ({ key, name: BB_MODULE_NAMES[key], ...reading.modules[key] })) : [],
    eligible: setup.eligible, blockReasons: setup.blockReasons, note: setup.events.at(-1)?.text ?? "",
    validation: state.validation.get(setup.setupId) ?? previous?.validation ?? (setup.state === "CONFIRMED" ? "Waiting for the trigger" : ""),
    updatedAt: new Date(now).toISOString(), order: previous?.order ?? null,
  };
}

function note(setup: BbSetup, text: string, level: "INFO" | "WARN" = "WARN") {
  if (state.validation.get(setup.setupId) === text) return;
  state.validation.set(setup.setupId, text);
  const signal = state.signals.get(setup.setupId);
  if (signal) state.signals.set(setup.setupId, { ...signal, validation: text });
  pdlBfAlert({ level, type: level === "INFO" ? "BB_ENTRY" : "BB_SKIPPED", underlying: setup.underlying, optionType: setup.side, pdl: setup.level, state: setup.state, text: `Bollinger reversal ${setup.side} (${setup.levelKind}): ${text}` });
}

function trackTransitions(setup: BbSetup) {
  if (!setup.setupId || state.lastStates.get(setup.setupId) === setup.state) return;
  state.lastStates.set(setup.setupId, setup.state);
  const text = setup.events.at(-1)?.text ?? setup.state;
  const level = setup.state === "INVALIDATED" || setup.state === "EXPIRED" || setup.state === "BLOCKED" ? "WARN" : "INFO";
  pdlBfAlert({ level, type: `BB_${setup.state}`, underlying: setup.underlying, optionType: setup.side, pdl: setup.level, state: setup.state, text: `Bollinger reversal ${setup.underlying} ${setup.side} (${setup.levelKind} ${setup.level}): ${text}` });
}

/** One pass for an index: evaluate both sides and, with `place`, enter a freshly triggered setup. */
export async function runPdlBb(underlying: string, options: { place: boolean } = { place: true }): Promise<RunResult> {
  try { return await runOnce(underlying.toUpperCase(), options); } finally { emitLive(`bb:${underlying.toUpperCase()}`); }
}

async function runOnce(underlying: string, options: { place: boolean }): Promise<RunResult> {
  const full = await loadPdlBfConfig();
  const config = full.bbReversal;
  if (!config.enabled) return { placed: false, waiting: true, summary: "Bollinger reversal: off" };
  if (!config.underlyings.includes(underlying)) return { placed: false, waiting: true, summary: `Bollinger reversal: ${underlying} is not in its index list (${config.underlyings.join(", ")})` };
  const now = deps().now();
  rollDay(now);
  state.lastScanAt.set(underlying, now);
  const five = await cached(`IDX5:${underlying}`, 5, now, () => deps().indexCandles(underlying, 5));
  if (!five.candles.length) return { placed: false, waiting: false, error: `Bollinger reversal ${underlying}: no index future candles`, summary: "" };
  const levelsResult = previousDayLevels(five.candles, state.date, full);
  if (!levelsResult.ok) return { placed: false, waiting: false, error: `Bollinger reversal ${underlying}: ${levelsResult.reason}`, summary: "" };
  const levels = { tradingDate: state.date, previousSessionDate: levelsResult.levels.previousSessionDate, previousDayLow: levelsResult.levels.previousDayLow, previousDayHigh: levelsResult.levels.previousDayHigh, previousDayClose: levelsResult.levels.previousDayClose };
  const needChain = options.place || config.modes.relativeStrength !== "OFF";
  const chain = needChain ? await deps().chain(underlying).catch(() => null) : null;
  const relative = config.modes.relativeStrength !== "OFF" ? await relativeStrengthReader(chain, now) : undefined;
  const base = { underlying, candles: five.candles, levels, now, config, relativeStrength: relative };
  let setups = evaluateBbReversal(base);
  // A setup waiting for its trigger: the 1-minute future candles fire it inside the 5-minute bar.
  if (setups.some((setup) => setup.state === "CONFIRMED" || setup.state === "TRIGGERED")) {
    const minute = await cached(`IDX1:${underlying}`, 1, now, () => deps().indexCandles(underlying, 1));
    if (minute.candles.length) setups = evaluateBbReversal({ ...base, triggerCandles: minute.candles, triggerIntervalMs: 60_000 });
  }
  for (const setup of setups) {
    trackTransitions(setup);
    if (setup.setupId) state.signals.set(setup.setupId, signalOf(setup, five.symbol, now));
  }
  const latest = setups.filter((setup) => setup.setupId).map((setup) => `${setup.side} ${setup.state.toLowerCase()}`);
  const summary = `Bollinger reversal ${underlying}: PDL ${levels.previousDayLow} / PDH ${levels.previousDayHigh}${latest.length ? `; ${latest.join(", ")}` : "; no sweep yet today"}`;
  state.lastSummary.set(underlying, summary);
  // Fresh triggers only: the trigger candle is the latest completed 1-minute candle (a missed trigger is not chased).
  const fresh = setups.filter((setup) => setup.state === "TRIGGERED" && setup.trigger && now - (setup.trigger.time + 60_000) < 2 * 60_000 && !state.placed.has(setup.setupId));
  if (!fresh.length) return { placed: false, waiting: true, summary };
  if (!options.place) return { placed: false, waiting: true, summary: `${summary}; ${fresh.length} triggered (auto-execute is off)` };
  const results: string[] = [];
  for (const setup of fresh) {
    const result = await place(setup, chain, full, config, now, levels);
    if (result.placed) return result;
    results.push(result.error ?? "not placed");
  }
  return { placed: false, waiting: false, error: results.join("; "), summary: "" };
}

type IndexLevels = { previousSessionDate: string; previousDayLow: number; previousDayHigh: number; previousDayClose: number };
async function place(setup: BbSetup, chain: ChainSnapshot | null, full: Awaited<ReturnType<typeof loadPdlBfConfig>>, config: BbReversalConfig, now: number, levels: IndexLevels): Promise<RunResult> {
  const fail = (text: string): RunResult => { note(setup, `Entry skipped: ${text}`); return { placed: false, waiting: false, error: text, summary: "" }; };
  const underlying = setup.underlying;
  const minutes = istMinutesOf(now);
  if (minutes < full.entryStartMinutes || minutes >= full.entryEndMinutes) return fail(`OUTSIDE_TRADING_WINDOW ${minutesToHhmm(full.entryStartMinutes)}-${minutesToHhmm(full.entryEndMinutes)}`);
  const blocked = deps().safety().blocked;
  if (blocked) return fail(blocked);
  if (!chain || now - chain.updatedAt > full.maxQuoteAgeSeconds * 1000 || !chain.contracts.length) return fail("STALE_MARKET_DATA: option chain unavailable");
  const scalper = getScalper();
  const other = await scalper.currentEngineTrade((position) => position.trail?.rule !== "PDL_BF");
  if (other) return { ...fail(`a trade is already open (${other.label})`), blockedByOpenTrade: true };
  const pdlOpen = (await scalper.snapshot()).positions.filter((position) => position.status === "OPEN" && position.trail?.rule === "PDL_BF");
  if (pdlOpen.some((position) => position.underlying === underlying)) return { ...fail(`${underlying} already has an open PDL-BF trade`), blockedByOpenTrade: true };
  const stats = await scalper.ruleStats("PDL_BF");
  if (stats.trades >= full.maxTradesPerDay) return fail(`MAX_TRADES_PER_DAY (${stats.trades}/${full.maxTradesPerDay})`);
  if (stats.realized <= -full.maxDailyLoss) return fail(`MAX_DAILY_LOSS (₹${full.maxDailyLoss})`);

  // Contract selection: liquid strikes around ATM of the setup's side, best delta / gamma / theta score.
  const rows = chain.contracts.filter((row) => row.symbol && row.strike > 0 && (!row.expiry || row.expiry >= state.date) && optionTypeOf(row) === setup.side);
  const near = selectStrikes(rows.map((row) => ({ row, strike: row.strike, optionType: optionTypeOf(row) })), chain.spot, { strikesAroundAtm: full.strikesAroundAtm, optionTypes: [setup.side] }).map((item) => item.row);
  const spreadPct = (row: ChainRow) => (row.ask > 0 && row.bid > 0 && row.premium > 0 ? ((row.ask - row.bid) / row.premium) * 100 : 0);
  const liquid = near.filter((row) => row.premium >= full.minPremium && row.premium <= full.maxPremium && row.volume >= full.minVolume && row.openInterest >= full.minOpenInterest && spreadPct(row) <= full.maxSpreadPct);
  if (!liquid.length) return fail(`NO_LIQUID_CONTRACT: no ${setup.side} within ₹${full.minPremium}-₹${full.maxPremium}, volume ≥ ${full.minVolume}, spread ≤ ${full.maxSpreadPct}%`);
  const scores = scoreStrikes(liquid.map((row) => ({ symbol: row.symbol, optionType: setup.side, strike: row.strike, premium: row.premium, delta: row.delta, gamma: row.gamma, theta: row.theta, iv: row.iv, expiry: row.expiry })), chain.spot, state.date, full);
  const best = scores.find((score) => score.eligible);
  if (!best) return fail(`NO_CONTRACT_IN_DELTA_BAND ${full.minDelta}-${full.maxDelta}`);
  const row = liquid.find((item) => item.symbol === best.symbol)!;
  const tick = row.tickSize || 0.05;
  const entry = round2(row.ask > 0 ? row.ask : row.premium);
  const delta = Math.abs(row.delta) > 0.01 ? Math.abs(row.delta) : best.delta;
  const stop = premiumStop({ entry, delta, indexEntry: setup.trigger!.price, indexStop: setup.indexStop!, maxPremiumLossPct: config.maxPremiumLossPct, tick });
  const risk = round2(entry - stop);
  if (!(risk > 0)) return fail("ENTRY_NOT_ABOVE_STOP");
  const target = round2(Math.ceil((entry + config.riskReward * risk) / tick - 1e-9) * tick);
  const lot = row.lotSize;
  if (!(lot > 0)) return fail("NO_LOT_SIZE");
  let lots = Math.min(config.lots, Math.floor(full.maxRiskPerTrade / (risk * lot)));
  if (row.freezeQuantity && row.freezeQuantity > 0) lots = Math.min(lots, Math.floor(row.freezeQuantity / lot));
  if (lots < 1) return fail(`RISK_EXCEEDS_LIMIT: one lot risks ₹${round2(risk * lot)} > ₹${full.maxRiskPerTrade}`);
  lots = Math.min(lots, Math.floor(deps().availableFunds() / (entry * lot)));
  if (lots < 1) return fail("INSUFFICIENT_FUNDS");
  const quantity = lots * lot;
  const room = setup.reading?.bands ? roomToTarget({ side: setup.side, indexPrice: setup.trigger!.price, bands: setup.reading.bands, delta, entry, stop, riskReward: config.riskReward }) : null;
  const exchange = underlying === "SENSEX" ? "BSE" : "NSE";
  const reading = setup.reading!;
  const reason = `Bollinger reversal ${setup.side}: index swept ${setup.levelKind} ${setup.level} (extreme ${setup.sweepExtreme}), closed back at ${istHhmm(setup.confirmation!.time)}, broke the confirmation ${setup.side === "CE" ? "high" : "low"} ${setup.triggerLevel}; ${reading.label}; index stop ${setup.indexStop} → SL ₹${stop} (Δ ${round2(delta)}, max ${config.maxPremiumLossPct}% of premium); target 1:${config.riskReward}${room ? `; ${room.label}` : ""}`;
  const plan: ScalperPlan = {
    kind: "SCALP", side: setup.side,
    legs: [{ symbol: row.symbol, contract: row.contract, strike: row.strike, side: "BUY", price: entry, valuation: valueOption(row, chain.spot) }],
    lots, quantity, entry, stop, target, riskPerLot: round2(risk * lot), rewardPerLot: round2((target - entry) * lot), riskReward: config.riskReward,
    spot: { entry: chain.spot, stop: 0, target: 0 }, reason,
    trail: { rule: "PDL_BF", costPerUnit: round2(optionCharges(entry, entry, quantity, exchange) / quantity) },
    risk: { maxEntry: round2(Math.floor(entry * (1 + full.maxEntryGapPct / 100) / tick + 1e-9) * tick), maxTarget: 0, minRiskReward: round2(config.riskReward - 0.01), stopGap: tick * 2, feesAtStopPerLot: optionCharges(entry, stop, lot, exchange), lotSize: lot, fixedLots: lots },
  };
  pdlBfAlert({ level: "INFO", type: "ORDER_SUBMITTED", underlying, symbol: row.symbol, optionType: setup.side, strike: row.strike, expiry: row.expiry, pdl: setup.level, price: entry, state: "ENTRY_PENDING", text: `Bollinger reversal entry (paper): BUY ${quantity} ${row.symbol} near ₹${entry} · SL ₹${stop} · T ₹${target}` });
  const result = await scalper.place(underlying, plan, chain.contracts, {
    setupId: setup.setupId,
    settings: { maxLossPerTrade: full.maxRiskPerTrade, maxDailyLoss: full.maxDailyLoss, maxTrades: 20, lots: full.maxLots, smartTrail: false, runPastTarget: false },
    ruleLimits: { maxTrades: full.maxTradesPerDay, maxConsecutiveLosses: 99 },
  });
  if (!result.placed || !("position" in result) || !result.position) {
    const error = String((result as { error?: string }).error ?? "refused");
    return { ...fail(`order rejected: ${error}`), blockedByOpenTrade: Boolean((result as { blockedByOpenTrade?: boolean }).blockedByOpenTrade) };
  }
  const position: PositionView = result.position;
  ensureScalperMonitor();
  state.placed.set(setup.setupId, position.id);
  const fillEntry = position.entry;
  const fillStop = position.stop ?? stop;
  const fillTarget = position.target ?? target;
  const riskPerUnit = round2(fillEntry - fillStop);
  const c = setup.confirmation!;
  const journal: PdlBfJournalEntry = {
    tradeId: position.id, setupId: setup.setupId, strategy: "PDL_BF", mode: "PAPER", status: "OPEN",
    tradingDate: state.date, weekday: WEEKDAYS[new Date(`${state.date}T00:00:00Z`).getUTCDay()],
    underlying, symbol: row.symbol, optionType: setup.side, strike: row.strike, expiry: row.expiry, lotSize: lot,
    // Index (future) values for the level, sweep and confirmation; premiums for the entry and exit.
    previousSessionDate: levels.previousSessionDate, previousDayHigh: levels.previousDayHigh, previousDayLow: levels.previousDayLow, previousDayClose: levels.previousDayClose,
    levelKind: setup.side === "CE" ? "BB_PDL" : "BB_PDH", referenceLevel: setup.level, referenceSource: `index future ${state.signals.get(setup.setupId)?.futureSymbol ?? ""}`,
    breakdownTime: iso(setup.sweepTime), breakdownPrice: setup.level, lowestAfterBreakdown: setup.sweepExtreme, breakdownDepth: setup.sweepDepth, breakdownDepthPct: setup.sweepDepth !== null ? round2((setup.sweepDepth / setup.level) * 100) : null,
    confirmationTime: iso(c.time), confirmationOpen: c.open, confirmationHigh: c.high, confirmationLow: c.low, confirmationClose: c.close, confirmationVolume: c.volume,
    recoveryCandles: null, recoveryBodyPct: null, recoveryLowerWickPct: null, recoveryClosePositionPct: null, recoveryRelativeVolume: reading.volumeRatio,
    entryReferencePrice: entry, entryTime: position.openedAt || new Date(now).toISOString(), entryPrice: fillEntry, entrySlippage: round2(fillEntry - entry),
    lots: Math.round(position.quantity / lot), quantity: position.quantity, stopLoss: fillStop, target: fillTarget, riskPerUnit,
    riskReward: riskPerUnit > 0 ? round2((fillTarget - fillEntry) / riskPerUnit) : 0, plannedRisk: round2(riskPerUnit * position.quantity),
    exitTime: null, exitPrice: null, exitReason: null, outcome: null, highestPremium: fillEntry, lowestPremium: fillEntry, holdingMinutes: null,
    grossPnl: null, charges: null, netPnl: null, rMultiple: null, tradeType: "5M",
    bbMode: config.modes.bollinger, bbVerdict: reading.verdict, bbScore: reading.score, bbLabel: reading.label,
    notes: `${reason}; trigger ${setup.trigger!.price} at ${istHhmm(setup.trigger!.time)}; modules: ${BB_MODULES.map((key) => `${key} ${reading.modules[key].mode.toLowerCase()} ${reading.modules[key].pass === null ? "n/a" : reading.modules[key].pass ? "pass" : "fail"}`).join(", ")}; ${best.note}`,
    updatedAt: new Date(now).toISOString(),
  };
  registerPdlBfTrade(journal);
  void store.saveJournalEntry(journal).catch((error: unknown) => console.warn("Bollinger reversal journal write failed:", error instanceof Error ? error.message : error));
  const summary = `Bollinger reversal ${underlying} ${setup.side}: BUY ${row.symbol} × ${position.quantity} @ ₹${fillEntry} · SL ₹${fillStop} · T ₹${fillTarget} (1:${config.riskReward}) · ${setup.levelKind} ${setup.level}`;
  const signal = state.signals.get(setup.setupId);
  if (signal) state.signals.set(setup.setupId, { ...signal, order: { symbol: row.symbol, entry: fillEntry, stop: fillStop, target: fillTarget, lots: journal.lots, quantity: position.quantity, room: room?.label ?? "" } });
  note(setup, `Placed: ${summary}`, "INFO");
  pdlBfAlert({ level: "INFO", type: "ORDER_FILLED", underlying, symbol: row.symbol, optionType: setup.side, strike: row.strike, expiry: row.expiry, pdl: setup.level, price: fillEntry, state: "POSITION_OPEN", text: `Entry filled (paper): ${summary}` });
  return { placed: true, waiting: false, summary, position };
}

/** The dashboard block: switch state, today's signals (newest first) and the last summary per index. */
export async function bbDashboard() {
  const config = (await loadPdlBfConfig()).bbReversal;
  return {
    enabled: config.enabled,
    underlyings: config.underlyings,
    signals: [...state.signals.values()].filter((signal) => signal.sweepTime?.slice(0, 10) === state.date || istDateOf(Date.parse(signal.updatedAt)) === state.date).sort((a, b) => String(b.sweepTime).localeCompare(String(a.sweepTime))),
    lastScanAt: Object.fromEntries([...state.lastScanAt].map(([key, value]) => [key, new Date(value).toISOString()])),
    summary: Object.fromEntries(state.lastSummary),
  };
}

export function lastBbScanAt(underlying: string) { return state.lastScanAt.get(underlying.toUpperCase()) ?? null; }
export function configureBbRunner(input: { deps?: BbDeps }) { if (input.deps) state.deps = input.deps; }
/** Tests only. */
export function resetBbRunner() { Object.assign(state, fresh()); }
