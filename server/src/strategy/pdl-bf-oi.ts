/**
 * Open-interest reading of a breakdown failure. A breakdown failure is a trap: sellers push the premium
 * below the level, then must buy back when it recovers. OI shows whether that buy-back happened.
 *
 * For the traded option (CE or PE), from the breakdown to the confirmation:
 *   - price up, OI down  → SHORT_COVERING  (trapped sellers buying back: the strongest case)
 *   - price up, OI up    → LONG_BUILDUP    (fresh buyers)
 *   - OI rose during the dip and kept rising on the recovery → WRITERS_ADDING (sellers still adding: weak)
 *   - OI change within ± the threshold → FLAT
 * The opposite option at the same strike (PE for a CE) should see writers adding while its price falls
 * (WRITING). If both premiums rose, it is a volatility spike, not a direction (ivSpike).
 *
 * Verdict: SUPPORTS (short covering / long buildup, no IV spike), AGAINST (writers adding or IV spike),
 * NEUTRAL, or NO_DATA. In ADVISORY mode the verdict is recorded only; REQUIRED needs SUPPORTS to enter.
 */

export type OiPoint = { at: number; oi: number; price: number | null };
export type OiPattern = "SHORT_COVERING" | "LONG_BUILDUP" | "WRITERS_ADDING" | "FLAT" | "NO_DATA";
export type OppositePattern = "WRITING" | "UNWINDING" | "FLAT" | "NO_DATA";
export type OiVerdict = "SUPPORTS" | "NEUTRAL" | "AGAINST" | "NO_DATA";
export type OiMode = "OFF" | "ADVISORY" | "REQUIRED";

export type OiReading = {
  verdict: OiVerdict;
  pattern: OiPattern;
  /** OI change of the traded option from the breakdown to the confirmation close, percent. */
  oiChangePct: number | null;
  /** OI change during the dip (breakdown → lowest candle), percent; null when the dip and recovery are one candle. */
  dipOiChangePct: number | null;
  /** OI change during the recovery (lowest candle → confirmation close), percent. */
  recoveryOiChangePct: number | null;
  oiAtBreakdown: number | null;
  oiAtConfirmation: number | null;
  opposite: { symbol: string; pattern: OppositePattern; oiChangePct: number | null; priceChangePct: number | null } | null;
  ivSpike: boolean;
  /** Short text for cards, alerts and the journal, e.g. "Short covering · CE OI −4.2% · PE OI +6.0% (writing)". */
  label: string;
  computedAt: number;
};

const round1 = (value: number) => Math.round(value * 10) / 10;
const pct = (from: number | null, to: number | null) => (from !== null && to !== null && from > 0 ? round1(((to - from) / from) * 100) : null);
const signed = (value: number | null) => (value === null ? "--" : `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value).toFixed(1)}%`);

/** The point at or just before `at` (within `toleranceMs`), else the first one just after it. */
export function pointAt(series: OiPoint[], at: number, toleranceMs: number): OiPoint | null {
  let before: OiPoint | null = null;
  let after: OiPoint | null = null;
  for (const point of series) {
    if (!(point.oi > 0)) continue;
    if (point.at <= at) { if (!before || point.at > before.at) before = point; }
    else if (!after || point.at < after.at) after = point;
  }
  if (before && at - before.at <= toleranceMs) return before;
  if (after && after.at - at <= toleranceMs) return after;
  return null;
}

export function readOi(input: {
  optionType: "CE" | "PE";
  series: OiPoint[];
  opposite?: { symbol: string; optionType: "CE" | "PE"; series: OiPoint[] } | null;
  /** Start of the breakdown candle; end of the lowest candle; end of the confirmation candle (epoch ms). */
  breakdownAt: number; lowAt: number | null; confirmAt: number;
  thresholdPct: number;
  toleranceMs: number;
  now: number;
}): OiReading {
  const { series, breakdownAt, confirmAt, thresholdPct, toleranceMs } = input;
  const start = pointAt(series, breakdownAt, toleranceMs);
  const end = pointAt(series, confirmAt, toleranceMs);
  const lowAt = input.lowAt !== null && input.lowAt > breakdownAt && input.lowAt < confirmAt ? input.lowAt : null;
  const low = lowAt === null ? null : pointAt(series, lowAt, toleranceMs);
  const oiChangePct = pct(start?.oi ?? null, end?.oi ?? null);
  const dipOiChangePct = low && start ? pct(start.oi, low.oi) : null;
  const recoveryOiChangePct = low && end ? pct(low.oi, end.oi) : oiChangePct;

  let pattern: OiPattern = "NO_DATA";
  if (oiChangePct !== null && recoveryOiChangePct !== null) {
    if (recoveryOiChangePct <= -thresholdPct) pattern = "SHORT_COVERING";
    else if (recoveryOiChangePct >= thresholdPct && dipOiChangePct !== null && dipOiChangePct >= thresholdPct) pattern = "WRITERS_ADDING";
    else if (recoveryOiChangePct >= thresholdPct) pattern = "LONG_BUILDUP";
    else pattern = "FLAT";
  }

  let opposite: OiReading["opposite"] = null;
  let ivSpike = false;
  if (input.opposite) {
    const os = pointAt(input.opposite.series, breakdownAt, toleranceMs);
    const oe = pointAt(input.opposite.series, confirmAt, toleranceMs);
    const oiChange = pct(os?.oi ?? null, oe?.oi ?? null);
    const priceChange = pct(os?.price ?? null, oe?.price ?? null);
    let oppositePattern: OppositePattern = "NO_DATA";
    if (oiChange !== null) {
      if (oiChange >= thresholdPct && (priceChange === null || priceChange <= 0)) oppositePattern = "WRITING";
      else if (oiChange <= -thresholdPct) oppositePattern = "UNWINDING";
      else oppositePattern = "FLAT";
    }
    // Both premiums up by more than the threshold over the same window: volatility, not direction.
    ivSpike = priceChange !== null && priceChange >= Math.max(3, thresholdPct);
    opposite = { symbol: input.opposite.symbol, pattern: oppositePattern, oiChangePct: oiChange, priceChangePct: priceChange };
  }

  const verdict: OiVerdict = pattern === "NO_DATA" ? "NO_DATA"
    : pattern === "WRITERS_ADDING" || ivSpike ? "AGAINST"
    : pattern === "SHORT_COVERING" || pattern === "LONG_BUILDUP" ? "SUPPORTS"
    : "NEUTRAL";

  const names: Record<OiPattern, string> = { SHORT_COVERING: "Short covering", LONG_BUILDUP: "Long buildup", WRITERS_ADDING: "Writers still adding", FLAT: "OI flat", NO_DATA: "OI not available" };
  const other = input.opposite?.optionType ?? (input.optionType === "CE" ? "PE" : "CE");
  const parts = [names[pattern]];
  if (pattern !== "NO_DATA") parts.push(`${input.optionType} OI ${signed(oiChangePct)}`);
  if (opposite && opposite.pattern !== "NO_DATA") parts.push(`${other} OI ${signed(opposite.oiChangePct)}${opposite.pattern === "WRITING" ? " (writing)" : opposite.pattern === "UNWINDING" ? " (unwinding)" : ""}`);
  if (ivSpike) parts.push(`IV spike: ${other} premium ${signed(opposite?.priceChangePct ?? null)} too`);

  return {
    verdict, pattern, oiChangePct, dipOiChangePct, recoveryOiChangePct: pattern === "NO_DATA" ? null : recoveryOiChangePct,
    oiAtBreakdown: start?.oi ?? null, oiAtConfirmation: end?.oi ?? null, opposite, ivSpike, label: parts.join(" · "), computedAt: input.now,
  };
}

/**
 * OI history of one contract kept from the option chain (sampled every `everyMs`), for today only.
 * Candles that carry OI (Groww's 7th candle column, when present) are merged in as well.
 */
export class OiRecorder {
  private series = new Map<string, OiPoint[]>();
  constructor(private everyMs = 15_000, private max = 2_000) {}
  record(symbol: string, at: number, oi: number, price: number | null) {
    if (!(oi > 0)) return;
    const list = this.series.get(symbol) ?? [];
    const last = list.at(-1);
    if (last && at - last.at < this.everyMs) { if (at >= last.at) { last.oi = oi; last.price = price; } return; }
    list.push({ at, oi, price });
    if (list.length > this.max) list.splice(0, list.length - this.max);
    this.series.set(symbol, list);
  }
  /** Snapshots plus candle OI (taken at each candle's close), oldest first. */
  get(symbol: string, candles: Array<{ time: number; close: number; oi?: number }> = [], intervalMs = 0): OiPoint[] {
    const fromCandles = candles.filter((candle) => Number(candle.oi) > 0).map((candle) => ({ at: candle.time + intervalMs, oi: Number(candle.oi), price: candle.close }));
    return [...fromCandles, ...(this.series.get(symbol) ?? [])].sort((a, b) => a.at - b.at);
  }
  clear() { this.series.clear(); }
}
