import {
  evaluate, indicators, istDateOf, istMinutesOf, istTimeLabel, manageUnderlyingStop, minutesToHhmm, normaliseCandles, round2,
  type Candidate, type Candle, type Direction, type SweepConfig, type SweepIndex,
} from "./sweep-reversal-engine";
import { optionCharges } from "../pdl-bf-engine";

/**
 * Sweep Reversal backtest on the index's own 5-minute candles (NIFTY, BANKNIFTY or SENSEX).
 *
 * The live engine (evaluate) is replayed one completed candle at a time, exactly as the runner calls it
 * a few seconds after each 5-minute close, so a backtest setup is a live setup. Without a live price the
 * entry is the trigger (or the trigger candle's open if it gapped through), as the engine itself computes.
 * The trade is then managed on the index like the live runner: structural stop, breakeven at +1R and
 * the ATR trail from +1.5R on completed closes (tighten only), the target, and the strategy's end-of-day
 * exit. Within a candle that touches both the stop and the target, the stop is assumed first.
 *
 * Results are in index points and R (exact for these rules). The ₹ figure is an estimate: one option lot
 * at the selector's target |delta| (premium change = delta x index move), an assumed entry premium, the
 * selector's slippage and NSE / BSE charges, no theta or IV change. The daily limits (trades, consecutive
 * losses, cooldown, ₹ daily loss on that estimate) and one position at a time apply as live.
 */

export type SweepBacktestTrade = {
  date: string; family: string; families: string[]; direction: Direction; confluence: boolean; level: number;
  entryTime: string; entry: number; stop: number; initialStop: number; target: number | null; rewardRisk: number | null;
  exitTime: string; exit: number; exitReason: string; stage: string; points: number; r: number; pnl: number; charges: number;
};
export type SweepBacktestStats = { trades: number; wins: number; losses: number; winRate: number; points: number; totalR: number; avgR: number; pnl: number; profitFactor: number | null; maxDrawdown: number; bestR: number; worstR: number };
export type SweepBacktestResult = {
  underlying: SweepIndex; from: string | null; to: string | null; days: number; tradingDays: number;
  stats: SweepBacktestStats; byFamily: Record<string, SweepBacktestStats>; byDirection: Record<Direction, SweepBacktestStats>;
  trades: SweepBacktestTrade[];
  daily: Array<{ date: string; trades: number; pnl: number; r: number }>;
  equity: Array<{ date: string; equity: number }>;
  /** Why setups did not trade (final state of every sweep that started), by reason code. */
  rejections: Array<{ code: string; count: number }>;
  setupsSeen: number;
  assumptions: string[];
};
export type SweepBacktestInput = {
  underlying: SweepIndex; candles: Array<Partial<Candle>>; config: SweepConfig;
  lotSize: number; delta: number; slippagePct: number; exchange: "NSE" | "BSE";
  /** Assumed entry premium as a share of the index (the delta-band ITM option). */
  premiumPct?: number;
  /** Only days on or after this date are traded (earlier days warm up the indicators). */
  fromDate?: string;
};

const FIVE_MIN = 5 * 60_000;
const FAMILIES = ["CALL-PDL", "CALL-4H-L", "PUT-PDH", "PUT-4H-H"];
/** Previous sessions handed to the engine with each day (levels, 4H references, SMA50 / ATR / RVOL warm-up). */
const LOOKBACK_SESSIONS = 3;

export function statsOf(trades: SweepBacktestTrade[]): SweepBacktestStats {
  const wins = trades.filter((trade) => trade.pnl > 0);
  const grossWin = wins.reduce((sum, trade) => sum + trade.pnl, 0);
  const grossLoss = trades.filter((trade) => trade.pnl <= 0).reduce((sum, trade) => sum + trade.pnl, 0);
  let equity = 0, peak = 0, drawdown = 0;
  for (const trade of trades) { equity += trade.pnl; peak = Math.max(peak, equity); drawdown = Math.max(drawdown, peak - equity); }
  const totalR = trades.reduce((sum, trade) => sum + trade.r, 0);
  return {
    trades: trades.length, wins: wins.length, losses: trades.length - wins.length, winRate: trades.length ? round2((wins.length / trades.length) * 100) : 0,
    points: round2(trades.reduce((sum, trade) => sum + trade.points, 0)), totalR: round2(totalR), avgR: trades.length ? round2(totalR / trades.length) : 0,
    pnl: round2(equity), profitFactor: grossLoss < 0 ? round2(grossWin / -grossLoss) : null, maxDrawdown: round2(drawdown),
    bestR: trades.length ? round2(Math.max(...trades.map((trade) => trade.r))) : 0, worstR: trades.length ? round2(Math.min(...trades.map((trade) => trade.r))) : 0,
  };
}

type Open = { candidate: Candidate; entryAt: number; entry: number; stop: number; initialStop: number; target: number | null; stage: string; premium: number };

export function backtestSweepReversal(input: SweepBacktestInput): SweepBacktestResult {
  const { config, underlying } = input;
  const all = normaliseCandles(input.candles);
  const dates = [...new Set(all.map((candle) => istDateOf(candle.time)))].sort();
  const byDate = new Map<string, Candle[]>();
  for (const candle of all) { const date = istDateOf(candle.time); byDate.set(date, [...(byDate.get(date) ?? []), candle]); }
  const trades: SweepBacktestTrade[] = [];
  const rejections = new Map<string, number>();
  let setupsSeen = 0;
  let tradingDays = 0;
  const premiumPct = input.premiumPct ?? 0.008;
  const slip = input.slippagePct / 100;

  // Live management of an open trade on one completed candle: returns the exit, or null.
  const exitOn = (open: Open, candle: Candle, call: boolean): { price: number; reason: string } | null => {
    const stopHit = call ? candle.low <= open.stop : candle.high >= open.stop;
    if (stopHit) {
      // A gap through the stop fills at the open.
      const price = call ? Math.min(open.stop, candle.open) : Math.max(open.stop, candle.open);
      return { price, reason: open.stage === "TRAILING" ? "UNDERLYING_TRAIL_STOP" : open.stage === "BREAKEVEN" ? "UNDERLYING_BREAKEVEN_STOP" : "UNDERLYING_STOP" };
    }
    if (open.target !== null && open.target > 0 && (call ? candle.high >= open.target : candle.low <= open.target)) {
      return { price: call ? Math.max(open.target, candle.open) : Math.min(open.target, candle.open), reason: "UNDERLYING_TARGET" };
    }
    if (istMinutesOf(candle.time + FIVE_MIN) >= config.exitMinutes) return { price: candle.close, reason: `EOD_EXIT_${minutesToHhmm(config.exitMinutes).replace(":", "_")}` };
    return null;
  };

  for (let dayIndex = 0; dayIndex < dates.length; dayIndex += 1) {
    const date = dates[dayIndex];
    if (dayIndex < 1 || (input.fromDate && date < input.fromDate)) continue;
    const today = byDate.get(date) ?? [];
    if (today.length < 10) continue;
    tradingDays += 1;
    const history = dates.slice(Math.max(0, dayIndex - LOOKBACK_SESSIONS), dayIndex).flatMap((day) => byDate.get(day) ?? []);
    const window = [...history, ...today];
    const rows = indicators(window, config);
    const traded: Record<string, { exitAt: number | null }> = {};
    let open: Open | null = null;
    let dayTrades = 0, consecutiveLosses = 0, dayPnl = 0;
    let lastExitAt: number | null = null;
    let lastEvaluation: ReturnType<typeof evaluate> | null = null;

    const close = (position: Open, at: number, price: number, reason: string) => {
      const call = position.candidate.direction === "CALL";
      const points = round2(call ? price - position.entry : position.entry - price);
      const risk = Math.abs(position.entry - position.initialStop);
      const quantity = input.lotSize;
      const buy = position.premium * (1 + slip);
      const sell = Math.max((position.premium + input.delta * points) * (1 - slip), 0.05);
      const charges = round2(optionCharges(buy, sell, quantity, input.exchange));
      const pnl = round2((sell - buy) * quantity - charges);
      const plan = position.candidate;
      trades.push({
        date, family: plan.families.join(" + "), families: plan.families, direction: plan.direction, confluence: plan.confluence, level: plan.setup.reference.level,
        entryTime: istTimeLabel(position.entryAt), entry: position.entry, stop: position.stop, initialStop: position.initialStop, target: position.target, rewardRisk: plan.feasibility.rewardRisk,
        exitTime: istTimeLabel(at), exit: round2(price), exitReason: reason, stage: position.stage, points, r: risk > 0 ? round2(points / risk) : 0, pnl, charges,
      });
      for (const id of plan.setupIds) traded[id] = { exitAt: at };
      dayTrades += 1; dayPnl += pnl;
      consecutiveLosses = pnl < 0 ? consecutiveLosses + 1 : 0;
      lastExitAt = at;
    };

    for (let index = 0; index < today.length; index += 1) {
      const candle = today[index];
      const completedAt = candle.time + FIVE_MIN;
      // 1. The open trade, on this completed candle (exits first, then the stop moves for the next candle).
      if (open) {
        const call = open.candidate.direction === "CALL";
        const exit = exitOn(open, candle, call);
        if (exit) { close(open, completedAt, exit.price, exit.reason); open = null; }
        else {
          const since = today.filter((item) => item.time >= Math.floor(open!.entryAt / FIVE_MIN) * FIVE_MIN && item.time <= candle.time);
          const rowIndex = history.length + index;
          const managed = manageUnderlyingStop({ direction: open.candidate.direction, entry: open.entry, initialStop: open.initialStop, currentStop: open.stop, candlesSinceEntry: since, atr: rows[rowIndex]?.atr ?? null, config });
          open.stop = managed.stop;
          if (managed.stage !== "INITIAL") open.stage = managed.stage;
        }
      }
      // 2. The engine, a few seconds after this candle closed.
      const now = completedAt + 5_000;
      const evaluation = evaluate({ candles: window.slice(0, history.length + index + 1), now, config, ltp: null, traded });
      lastEvaluation = evaluation;
      if (open || !evaluation.ok) continue;
      const minutes = istMinutesOf(now);
      if (minutes < config.entryStartMinutes || minutes >= config.entryEndMinutes) continue;
      if (dayTrades >= config.maxTradesPerDay || consecutiveLosses >= config.maxConsecutiveLosses || dayPnl <= -config.maxDailyLoss) continue;
      if (lastExitAt !== null && now - lastExitAt < config.cooldownMinutes * 60_000) continue;
      const ready = evaluation.candidates.filter((item) => item.feasibility.ok).sort((a, b) => (b.feasibility.rewardRisk ?? 0) - (a.feasibility.rewardRisk ?? 0));
      const pick = ready[0];
      if (!pick) continue;
      const feas = pick.feasibility;
      // Entered during the trigger candle: that same candle may already have reached the stop / target.
      open = { candidate: pick, entryAt: candle.time, entry: feas.entry, stop: feas.stop, initialStop: feas.stop, target: config.exitAtTarget ? feas.target : null, stage: "INITIAL", premium: round2(feas.entry * premiumPct) };
      for (const id of pick.setupIds) traded[id] = { exitAt: null };
      const call = pick.direction === "CALL";
      const touchedStop = call ? candle.low <= open.stop : candle.high >= open.stop;
      if (touchedStop) { close(open, completedAt, open.stop, "UNDERLYING_STOP"); open = null; }
    }
    if (open) { const last = today.at(-1)!; close(open, last.time + FIVE_MIN, last.close, "SESSION_END"); open = null; }
    for (const setup of lastEvaluation?.setups ?? []) {
      if (setup.state === "IDLE") continue;
      setupsSeen += 1;
      if (["POSITION_OPEN", "COOLDOWN"].includes(setup.state)) continue;
      const code = setup.code ?? setup.state;
      rejections.set(code, (rejections.get(code) ?? 0) + 1);
    }
  }

  const daily = new Map<string, { date: string; trades: number; pnl: number; r: number }>();
  for (const trade of trades) {
    const day = daily.get(trade.date) ?? { date: trade.date, trades: 0, pnl: 0, r: 0 };
    day.trades += 1; day.pnl = round2(day.pnl + trade.pnl); day.r = round2(day.r + trade.r);
    daily.set(trade.date, day);
  }
  let equity = 0;
  const traded = dates.filter((date) => !input.fromDate || date >= input.fromDate).slice(input.fromDate ? 0 : 1);
  const curve = traded.map((date) => { equity = round2(equity + (daily.get(date)?.pnl ?? 0)); return { date, equity }; });
  return {
    underlying, from: traded[0] ?? null, to: traded.at(-1) ?? null, days: dates.length, tradingDays,
    stats: statsOf(trades),
    byFamily: Object.fromEntries(FAMILIES.map((family) => [family, statsOf(trades.filter((trade) => trade.families.includes(family)))])),
    byDirection: { CALL: statsOf(trades.filter((trade) => trade.direction === "CALL")), PUT: statsOf(trades.filter((trade) => trade.direction === "PUT")) },
    trades, daily: [...daily.values()], equity: curve,
    rejections: [...rejections.entries()].map(([code, count]) => ({ code, count })).sort((a, b) => b.count - a.count),
    setupsSeen,
    assumptions: [
      `${underlying} 5-minute index candles; the live engine replayed one completed candle at a time (config ${config.version}).`,
      "Entry at the trigger (or the trigger candle's open on a gap); no live-price entries between candle closes.",
      "Stop, breakeven (+1R) and ATR trail (+1.5R) on completed closes; a candle touching stop and target counts as the stop.",
      `₹ estimate: 1 lot (${input.lotSize}) of an option at |delta| ${input.delta}, entry premium ≈ ${round2(premiumPct * 100)}% of the index, ${input.slippagePct}% slippage per side, ${input.exchange} charges; no theta / IV change.`,
      "Daily limits (trades, consecutive losses, cooldown, ₹ daily loss on the estimate) and one position at a time, as live. No strike-selection (VIX / Greeks) filter: historical chains are not available.",
    ],
  };
}
