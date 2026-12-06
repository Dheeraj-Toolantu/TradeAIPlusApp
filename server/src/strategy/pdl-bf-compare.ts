import {
  evaluateContract, istDateOf, istMinutesOf, normaliseCandles, optionCharges, previousDayLevels, referencesFor, sameCandleAllowed,
  type PdlBfCandle, type PdlBfConfig, type PdlBfContractInfo, type ReferenceLevel,
} from "./pdl-bf-engine";
import { simulateExit } from "./pdl-bf-backtest";

/**
 * Side-by-side test of 1-minute entry rules on the same contracts and days (Journal → Replay → Compare).
 *
 *  ONE_CANDLE      today's trade 2 rule: a 1-minute candle closes back above the level (with the
 *                  confirmation-candle checks in Settings); SL = that candle's low.
 *  TWO_CANDLE_HIGH after the breakdown, a GREEN 1-minute candle closes above the level, and the very next
 *                  candle closes above that green candle's HIGH; SL = the lower low of the two.
 *  TWO_CANDLE_CLOSE the same, but the next candle only has to close above the green candle's CLOSE.
 *
 * If the candle after the green one does not close above it, the pattern resets (that candle, if itself
 * a green close above the level, becomes the new first candle). Every rule enters at the open of the
 * candle after its confirmation and exits the same way: fixed stop, target at the level's R:R (PDL 1:2,
 * 4H low 1:1.5), stop assumed first when one candle touches both, square-off 15:30. One lot per trade, one
 * setup per contract and level per day, and every signal is counted on its own (no one-position-at-a-time
 * rule), so the rules are compared on equal terms.
 */
export type CompareRule = "ONE_CANDLE" | "TWO_CANDLE_HIGH" | "TWO_CANDLE_CLOSE";
export const COMPARE_RULES: Array<{ key: CompareRule; name: string; description: string }> = [
  { key: "ONE_CANDLE", name: "Current: 1 candle", description: "A 1-minute candle closes back above the level (with the confirmation-candle checks in Settings)" },
  { key: "TWO_CANDLE_HIGH", name: "2 candles: above the green high", description: "A green 1-minute candle closes above the level, then the next candle closes above that green candle's high" },
  { key: "TWO_CANDLE_CLOSE", name: "2 candles: above the green close", description: "A green 1-minute candle closes above the level, then the next candle closes above that green candle's close" },
];

export type CompareTrade = {
  date: string; symbol: string; optionType: "CE" | "PE"; strike: number; level: "PDL" | "P4HL"; levelPrice: number;
  breakdownTime: string; signalTime: string; entryTime: string; entry: number; stop: number; target: number;
  exitTime: string; exit: number; exitReason: string; netPnl: number; rMultiple: number;
};
export type CompareStats = { trades: number; wins: number; losses: number; winRate: number; netPnl: number; averageR: number; profitFactor: number | null; best: number; worst: number };
export type CompareResult = {
  days: string[];
  contracts: number;
  rules: Array<{ key: CompareRule; name: string; description: string; signals: number; skipped: Record<string, number>; stats: CompareStats; trades: CompareTrade[] }>;
  assumptions: string[];
};
export type CompareContract = { contract: PdlBfContractInfo; fiveMinute: PdlBfCandle[]; oneMinute: PdlBfCandle[] };

const MIN1 = 60_000;
const round2 = (value: number) => Math.round(value * 100) / 100;
const tickDown = (value: number, tick: number) => round2(Math.floor(value / tick + 1e-9) * tick);
const iso = (ms: number) => new Date(ms).toISOString();

type Signal = { breakdownAt: number; confirmAt: number; confirmClose: number; stop: number; entryIndex: number };

/** The 2-candle pattern on one day's 1-minute candles for one level; null when it never completes. */
export function twoCandleSignal(candles: PdlBfCandle[], reference: ReferenceLevel, config: PdlBfConfig, underlying: string, mode: "HIGH" | "CLOSE", tick = 0.05): Signal | null {
  const level = reference.level;
  const green = (candle: PdlBfCandle) => candle.close > candle.open && candle.close > level;
  let breakdownAt: number | null = null;
  let lowest = Infinity;
  let first: PdlBfCandle | null = null;
  for (let index = 0; index < candles.length; index += 1) {
    const candle = candles[index];
    if (candle.time < reference.from) continue;
    if (breakdownAt === null) {
      if (candle.time >= reference.until) return null;
      if (!(candle.low < level)) continue;
      breakdownAt = candle.time;
      lowest = candle.low;
      if (((level - lowest) / level) * 100 > config.maxBreakdownDepthPct) return null;
      // The breakdown candle itself may be the green candle (a sweep), when same-candle confirmation is on.
      if (sameCandleAllowed(config, underlying) && green(candle)) first = candle;
      continue;
    }
    lowest = Math.min(lowest, candle.low);
    if (((level - lowest) / level) * 100 > config.maxBreakdownDepthPct) return null;
    if (first) {
      const passed = mode === "HIGH" ? candle.close > first.high : candle.close > first.close;
      if (passed) return { breakdownAt, confirmAt: candle.time, confirmClose: candle.close, stop: tickDown(Math.min(first.low, candle.low), tick), entryIndex: index + 1 };
      first = null;
    }
    if (green(candle)) first = candle;
    else if (config.setupTimeoutCandles > 0 && Math.round((candle.time - breakdownAt) / MIN1) >= config.setupTimeoutCandles) return null;
  }
  return null;
}

function stats(trades: CompareTrade[]): CompareStats {
  const wins = trades.filter((trade) => trade.netPnl > 0);
  const grossWin = wins.reduce((sum, trade) => sum + trade.netPnl, 0);
  const grossLoss = -trades.filter((trade) => trade.netPnl <= 0).reduce((sum, trade) => sum + trade.netPnl, 0);
  return {
    trades: trades.length, wins: wins.length, losses: trades.length - wins.length,
    winRate: trades.length ? round2((wins.length / trades.length) * 100) : 0,
    netPnl: round2(trades.reduce((sum, trade) => sum + trade.netPnl, 0)),
    averageR: trades.length ? round2(trades.reduce((sum, trade) => sum + trade.rMultiple, 0) / trades.length) : 0,
    profitFactor: grossLoss > 0 ? round2(grossWin / grossLoss) : wins.length ? null : 0,
    best: trades.length ? round2(Math.max(...trades.map((trade) => trade.netPnl))) : 0,
    worst: trades.length ? round2(Math.min(...trades.map((trade) => trade.netPnl))) : 0,
  };
}

export function compareEntryRules(input: { contracts: CompareContract[]; config: PdlBfConfig }): CompareResult {
  const { config } = input;
  const config1m: PdlBfConfig = { ...config, timeframeMinutes: 1 };
  const slip = config.slippagePct / 100;
  const prepared = input.contracts.map((item) => ({ ...item, fiveMinute: normaliseCandles(item.fiveMinute), oneMinute: normaliseCandles(item.oneMinute) }));
  const fiveDays = [...new Set(prepared.flatMap((item) => item.fiveMinute.map((candle) => istDateOf(candle.time))))].sort();
  const oneDays = [...new Set(prepared.flatMap((item) => item.oneMinute.map((candle) => istDateOf(candle.time))))].sort();
  // A day needs its previous session (5-minute candles) for the levels.
  const days = oneDays.filter((day) => fiveDays.some((date) => date < day));
  const out = new Map<CompareRule, { signals: number; skipped: Record<string, number>; trades: CompareTrade[] }>(COMPARE_RULES.map((rule) => [rule.key, { signals: 0, skipped: {}, trades: [] }]));
  const skip = (rule: CompareRule, reason: string) => { const bucket = out.get(rule)!.skipped; bucket[reason] = (bucket[reason] ?? 0) + 1; };

  for (const day of days) {
    const sessionPrev = fiveDays.filter((date) => date < day).at(-1);
    for (const item of prepared) {
      if (item.contract.expiry && item.contract.expiry < day) continue;
      const today = item.oneMinute.filter((candle) => istDateOf(candle.time) === day);
      if (today.length < 2) continue;
      const fiveUpTo = item.fiveMinute.filter((candle) => istDateOf(candle.time) <= day);
      const levels = previousDayLevels(fiveUpTo, day, config, sessionPrev);
      if (!levels.ok) continue;
      const dayEnd = today.at(-1)!.time + MIN1;
      const oneUpTo = item.oneMinute.filter((candle) => istDateOf(candle.time) <= day);
      for (const reference of referencesFor(fiveUpTo, levels.levels, dayEnd, config)) {
        const signals: Array<[CompareRule, Signal | null]> = [];
        const setup = evaluateContract({ contract: item.contract, levels: levels.levels, candles: oneUpTo, now: dayEnd, config: config1m, reference, idSuffix: "1M" }).find((candidate) => candidate.confirmation);
        signals.push(["ONE_CANDLE", setup && setup.confirmation && setup.breakdownTime !== null && setup.stopLoss !== null
          ? { breakdownAt: setup.breakdownTime, confirmAt: setup.confirmation.time, confirmClose: setup.confirmation.close, stop: setup.stopLoss, entryIndex: today.findIndex((candle) => candle.time === setup.entryWindowStart) }
          : null]);
        signals.push(["TWO_CANDLE_HIGH", twoCandleSignal(today, reference, config, item.contract.underlying, "HIGH", item.contract.tickSize || 0.05)]);
        signals.push(["TWO_CANDLE_CLOSE", twoCandleSignal(today, reference, config, item.contract.underlying, "CLOSE", item.contract.tickSize || 0.05)]);
        for (const [rule, signal] of signals) {
          if (!signal) continue;
          out.get(rule)!.signals += 1;
          const entryCandle = signal.entryIndex >= 0 ? today[signal.entryIndex] : undefined;
          if (!entryCandle) { skip(rule, "NO_ENTRY_CANDLE"); continue; }
          const minutes = istMinutesOf(entryCandle.time);
          if (minutes < config.entryStartMinutes || minutes >= config.entryEndMinutes) { skip(rule, "OUTSIDE_TRADING_WINDOW"); continue; }
          if ((entryCandle.open - signal.confirmClose) / signal.confirmClose * 100 > config.maxEntryGapPct) { skip(rule, "ENTRY_GAP_TOO_LARGE"); continue; }
          const fill = round2(entryCandle.open * (1 + slip));
          if (fill <= signal.stop) { skip(rule, "ENTRY_AT_OR_BELOW_STOP"); continue; }
          const risk = fill - signal.stop;
          const target = round2(fill + reference.riskReward * risk);
          const exit = simulateExit(today, signal.entryIndex, fill, signal.stop, target, slip, MIN1);
          const quantity = item.contract.lotSize;
          const exitPrice = round2(exit.price);
          const net = round2((exitPrice - fill) * quantity - optionCharges(fill, exitPrice, quantity, item.contract.underlying === "SENSEX" ? "BSE" : "NSE"));
          out.get(rule)!.trades.push({
            date: day, symbol: item.contract.symbol, optionType: item.contract.optionType, strike: item.contract.strike, level: reference.kind, levelPrice: reference.level,
            breakdownTime: iso(signal.breakdownAt), signalTime: iso(signal.confirmAt), entryTime: iso(entryCandle.time), entry: fill, stop: signal.stop, target,
            exitTime: iso(exit.time), exit: exitPrice, exitReason: exit.reason, netPnl: net, rMultiple: round2(net / (risk * quantity)),
          });
        }
      }
    }
  }
  return {
    days, contracts: prepared.length,
    rules: COMPARE_RULES.map((rule) => {
      const result = out.get(rule.key)!;
      const trades = result.trades.sort((a, b) => a.entryTime.localeCompare(b.entryTime));
      return { ...rule, signals: result.signals, skipped: result.skipped, stats: stats(trades), trades };
    }),
    assumptions: [
      "Same contracts, days, levels and exits for every rule: entry at the open of the candle after the signal (plus slippage), fixed stop, target at the level's R:R, square-off 15:30.",
      "One lot per trade; every signal counted on its own (no one-position-at-a-time or daily limits), one setup per contract and level per day.",
      "When one candle touches both the stop and the target, the stop is assumed first. Charges and slippage included.",
      "Recent days of the currently listed contracts only (strikes around today's spot): a sanity check, not a long-term backtest.",
    ],
  };
}
