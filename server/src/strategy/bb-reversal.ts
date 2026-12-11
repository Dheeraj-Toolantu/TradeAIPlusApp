import { adxDi, bollinger, candleRatios, ema, percentileRank, pivots, rsi, sessionVwap, volumeRatio, type BandPoint, type IndexCandle } from "./bb-indicators";

/**
 * NIFTY PDL false breakdown / PDH failed rally with Bollinger Bands
 * (NIFTY_PDL_False_Breakdown_Bollinger_Reversal_Strategy v1.0). Pure rules shared by the live runner and tests.
 *
 *   SIGNAL DATA  index candles (the near-month future: it carries volume for VWAP and the volume ratio), 5-minute, completed only
 *   CE SETUP     an index candle trades below the previous-day low (PDL) → a completed close back at or above it
 *   PE SETUP     an index candle trades above the previous-day high (PDH) → a completed close back at or below it
 *   READING      at the confirmation candle: R1-R5 and the other modules (RSI, VWAP, EMA, ADX/DI, volume, candle,
 *                CE/PE relative strength), each OFF / ADVISORY / REQUIRED; a 100-point score; a verdict
 *   TRIGGER      index trades above the confirmation high (CE) / below its low (PE) within N bars; cancelled if the
 *                level is lost again (a completed close back beyond it) or the trigger expires
 *   STOP         index: beyond the sweep extreme ± buffer; premium: delta-translated, capped by a hard premium loss %
 *   TARGET       entry + riskReward × R on the option premium
 *
 * The Bollinger reading (readReversal) is also offered as a filter on the premium PDL-BF setups (premiumFilter).
 */

export type ModuleMode = "OFF" | "ADVISORY" | "REQUIRED";
export const MODULE_MODES: ModuleMode[] = ["OFF", "ADVISORY", "REQUIRED"];
export type BbModule = "bollinger" | "rsi" | "vwap" | "ema" | "adx" | "volume" | "candle" | "relativeStrength";
export const BB_MODULES: BbModule[] = ["bollinger", "rsi", "vwap", "ema", "adx", "volume", "candle", "relativeStrength"];
export const BB_MODULE_NAMES: Record<BbModule, string> = {
  bollinger: "Bollinger Bands (R1-R4)", rsi: "RSI divergence", vwap: "VWAP", ema: "EMA 9/21", adx: "ADX / DI", volume: "Volume", candle: "Candle rejection", relativeStrength: "CE/PE relative strength",
};

export type BbReversalConfig = {
  /** The whole strategy on / off (off: nothing is scanned or placed). */
  enabled: boolean;
  underlyings: string[];
  /** CE = PDL false breakdown, PE = PDH failed rally. */
  sides: Array<"CE" | "PE">;
  /** Bollinger Bands: 20-period SMA of close, population SD, 2 SD. */
  period: number;
  stdDev: number;
  /** R2: closes outside the band in the rolling window that flag a band walk, the window, and the bandwidth expansion (percent over the window). */
  bandWalkCount: number;
  bandWalkWindow: number;
  bbwExpansionPct: number;
  /** R4: bandwidth before the break at or below this percentile of the previous `squeezeLookback` values. */
  squeezePercentile: number;
  squeezeLookback: number;
  rsiPeriod: number;
  emaFast: number;
  emaSlow: number;
  adxPeriod: number;
  /** ADX at or above this, rising, with the opposing DI on top, is a continuation clue for R2. */
  adxTrendLevel: number;
  volumeLookback: number;
  /** Volume module: confirmation volume ≥ this × the mean of the previous `volumeLookback` candles. */
  minVolumeRatio: number;
  /** Candle module: rejection wick (lower for CE, upper for PE) ≥ this share of the range, close in the favourable part (≥ minCloseLocation). */
  minRejectionWick: number;
  minCloseLocation: number;
  /** Swing pivots: completed bars each side; divergence compares with a pivot at most this many bars before the sweep. */
  pivotBars: number;
  divergenceLookback: number;
  /** The reclaim close must come within this many completed bars after the sweep candle (0 = any time today). */
  reclaimWithinBars: number;
  /** Entry trigger: index beyond the confirmation high / low by this many points, within this many 5-minute bars. */
  triggerBufferPoints: number;
  triggerExpiryBars: number;
  /** Index stop: this many points beyond the sweep extreme. */
  stopBufferPoints: number;
  /** Premium target = entry + riskReward × (entry − stop). */
  riskReward: number;
  /** Hard premium stop: never more than this percent of the entry premium. */
  maxPremiumLossPct: number;
  lots: number;
  /** New setups per side per day (a traded setup ends that side's day). */
  maxCyclesPerSide: number;
  /** Optional score gate (0 = off): a setup below it is not eligible. */
  minScore: number;
  /** Each module's mode. OFF: not used; ADVISORY: recorded only; REQUIRED: must pass (missing data fails). */
  modes: Record<BbModule, ModuleMode>;
  /** The Bollinger reading as a filter on the premium PDL-BF setups (the existing strategy). */
  premiumFilter: ModuleMode;
};

export const DEFAULT_BB_REVERSAL_CONFIG: BbReversalConfig = {
  enabled: false,
  underlyings: ["NIFTY"],
  sides: ["CE", "PE"],
  period: 20,
  stdDev: 2,
  bandWalkCount: 3,
  bandWalkWindow: 5,
  bbwExpansionPct: 30,
  squeezePercentile: 20,
  squeezeLookback: 100,
  rsiPeriod: 14,
  emaFast: 9,
  emaSlow: 21,
  adxPeriod: 14,
  adxTrendLevel: 25,
  volumeLookback: 20,
  minVolumeRatio: 1,
  minRejectionWick: 0.25,
  minCloseLocation: 0.5,
  pivotBars: 2,
  divergenceLookback: 60,
  reclaimWithinBars: 6,
  triggerBufferPoints: 0,
  triggerExpiryBars: 3,
  stopBufferPoints: 5,
  riskReward: 2,
  maxPremiumLossPct: 30,
  lots: 1,
  maxCyclesPerSide: 2,
  minScore: 0,
  // Section 18: every module ADVISORY until it has been validated.
  modes: { bollinger: "ADVISORY", rsi: "ADVISORY", vwap: "ADVISORY", ema: "ADVISORY", adx: "ADVISORY", volume: "ADVISORY", candle: "ADVISORY", relativeStrength: "ADVISORY" },
  premiumFilter: "OFF",
};

const clamp = (value: unknown, low: number, high: number, fallback: number) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.min(high, Math.max(low, parsed)) : fallback;
};
const modeOf = (value: unknown, fallback: ModuleMode): ModuleMode => {
  const text = String(value ?? "").toUpperCase();
  return (MODULE_MODES as string[]).includes(text) ? text as ModuleMode : fallback;
};

/** A saved / posted config made safe: unknown keys dropped, numbers clamped, defaults for anything missing. */
export function bbReversalConfig(input: unknown): BbReversalConfig {
  const raw = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const d = DEFAULT_BB_REVERSAL_CONFIG;
  const savedModes = (raw.modes && typeof raw.modes === "object" ? raw.modes : {}) as Record<string, unknown>;
  const underlyings = Array.isArray(raw.underlyings) ? [...new Set(raw.underlyings.map((item) => String(item).toUpperCase()).filter((item) => ["NIFTY", "BANKNIFTY", "SENSEX"].includes(item)))] : d.underlyings;
  const sides = Array.isArray(raw.sides) ? [...new Set(raw.sides.map((item) => String(item).toUpperCase()).filter((item): item is "CE" | "PE" => item === "CE" || item === "PE"))] : d.sides;
  return {
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : d.enabled,
    underlyings: underlyings.length ? underlyings : d.underlyings,
    sides: sides.length ? sides : d.sides,
    period: Math.round(clamp(raw.period, 5, 100, d.period)),
    stdDev: clamp(raw.stdDev, 0.5, 5, d.stdDev),
    bandWalkCount: Math.round(clamp(raw.bandWalkCount, 1, 20, d.bandWalkCount)),
    bandWalkWindow: Math.round(clamp(raw.bandWalkWindow, 2, 20, d.bandWalkWindow)),
    bbwExpansionPct: clamp(raw.bbwExpansionPct, 0, 500, d.bbwExpansionPct),
    squeezePercentile: clamp(raw.squeezePercentile, 1, 99, d.squeezePercentile),
    squeezeLookback: Math.round(clamp(raw.squeezeLookback, 20, 500, d.squeezeLookback)),
    rsiPeriod: Math.round(clamp(raw.rsiPeriod, 2, 50, d.rsiPeriod)),
    emaFast: Math.round(clamp(raw.emaFast, 2, 100, d.emaFast)),
    emaSlow: Math.round(clamp(raw.emaSlow, 3, 200, d.emaSlow)),
    adxPeriod: Math.round(clamp(raw.adxPeriod, 2, 50, d.adxPeriod)),
    adxTrendLevel: clamp(raw.adxTrendLevel, 5, 80, d.adxTrendLevel),
    volumeLookback: Math.round(clamp(raw.volumeLookback, 2, 100, d.volumeLookback)),
    minVolumeRatio: clamp(raw.minVolumeRatio, 0, 10, d.minVolumeRatio),
    minRejectionWick: clamp(raw.minRejectionWick, 0, 1, d.minRejectionWick),
    minCloseLocation: clamp(raw.minCloseLocation, 0, 1, d.minCloseLocation),
    pivotBars: Math.round(clamp(raw.pivotBars, 1, 10, d.pivotBars)),
    divergenceLookback: Math.round(clamp(raw.divergenceLookback, 5, 500, d.divergenceLookback)),
    reclaimWithinBars: Math.round(clamp(raw.reclaimWithinBars, 0, 100, d.reclaimWithinBars)),
    triggerBufferPoints: clamp(raw.triggerBufferPoints, 0, 500, d.triggerBufferPoints),
    triggerExpiryBars: Math.round(clamp(raw.triggerExpiryBars, 1, 50, d.triggerExpiryBars)),
    stopBufferPoints: clamp(raw.stopBufferPoints, 0, 1000, d.stopBufferPoints),
    riskReward: clamp(raw.riskReward, 0.5, 10, d.riskReward),
    maxPremiumLossPct: clamp(raw.maxPremiumLossPct, 1, 90, d.maxPremiumLossPct),
    lots: Math.round(clamp(raw.lots, 1, 50, d.lots)),
    maxCyclesPerSide: Math.round(clamp(raw.maxCyclesPerSide, 1, 10, d.maxCyclesPerSide)),
    minScore: clamp(raw.minScore, 0, 100, d.minScore),
    modes: Object.fromEntries(BB_MODULES.map((module) => [module, modeOf(savedModes[module], d.modes[module])])) as Record<BbModule, ModuleMode>,
    premiumFilter: modeOf(raw.premiumFilter, d.premiumFilter),
  };
}

// ---- indicators over one candle series -----------------------------------------------------------
export type IndicatorSet = {
  candles: IndexCandle[];
  bands: Array<BandPoint | null>;
  rsi: Array<number | null>;
  emaFast: Array<number | null>;
  emaSlow: Array<number | null>;
  vwap: Array<number | null>;
  adx: ReturnType<typeof adxDi>;
  lows: ReturnType<typeof pivots>;
  highs: ReturnType<typeof pivots>;
};
export function indicatorSet(candles: IndexCandle[], config: BbReversalConfig): IndicatorSet {
  const closes = candles.map((candle) => candle.close);
  return {
    candles,
    bands: bollinger(closes, config.period, config.stdDev),
    rsi: rsi(closes, config.rsiPeriod),
    emaFast: ema(closes, config.emaFast),
    emaSlow: ema(closes, config.emaSlow),
    vwap: sessionVwap(candles),
    adx: adxDi(candles, config.adxPeriod),
    lows: pivots(candles, "LOW", config.pivotBars),
    highs: pivots(candles, "HIGH", config.pivotBars),
  };
}

// ---- the reading at a confirmation candle ---------------------------------------------------------
export type ModuleResult = { mode: ModuleMode; pass: boolean | null; detail: string };
export type BbVerdict = "SUPPORTS" | "NEUTRAL" | "AGAINST" | "NO_DATA";
export type BbReading = {
  side: "CE" | "PE";
  verdict: BbVerdict;
  score: number | null;
  scoreLabel: string;
  /** Bands of the confirmation candle (its own, contemporaneous bands). */
  bands: { middle: number; upper: number; lower: number; percentB: number | null; bandwidth: number | null; bandwidthChange: number | null } | null;
  r1: boolean | null;
  r2: { outsideCount: number; flag: boolean; bbwExpansion: boolean | null; adxContinuation: boolean | null; strong: boolean };
  r3: boolean | null;
  r4: boolean | null;
  rsi: number | null;
  rsiDivergence: boolean | null;
  vwap: number | null;
  emaFast: number | null;
  emaSlow: number | null;
  adx: number | null;
  plusDi: number | null;
  minusDi: number | null;
  volumeRatio: number | null;
  modules: Record<BbModule, ModuleResult>;
  /** The modules set to REQUIRED that did not pass (missing data fails closed). */
  requiredFailed: BbModule[];
  reasonCodes: string[];
  /** One line for cards, alerts and the journal. */
  label: string;
};

export type RelativeStrength = { cePct: number; pePct: number } | null;

const r2 = (value: number) => Math.round(value * 100) / 100;

export function scoreLabel(score: number | null) {
  if (score === null) return "No data";
  if (score >= 90) return "Very strong confluence";
  if (score >= 80) return "Strong setup";
  if (score >= 70) return "Potential setup";
  if (score >= 60) return "Watch";
  if (score >= 40) return "Low confidence";
  return "Weak";
}

/**
 * The reading of a sweep that ran from candle `start` to the confirmation candle `confirm` (indices into
 * `set.candles`, both completed). Uses only candles 0..confirm.
 */
export function readReversal(set: IndicatorSet, side: "CE" | "PE", start: number, confirm: number, config: BbReversalConfig, relative: RelativeStrength = null): BbReading {
  const bull = side === "CE";
  const { candles, bands } = set;
  const band = bands[confirm] ?? null;
  const reasons: string[] = [];
  // R1: a close beyond its own band between the breakdown and the confirmation; the confirmation back inside.
  let r1: boolean | null = null;
  if (band && bands.slice(start, confirm).every((point) => point !== null)) {
    const stretched = candles.slice(start, confirm).some((candle, offset) => {
      const point = bands[start + offset]!;
      return bull ? candle.close < point.lower : candle.close > point.upper;
    });
    const back = bull ? candles[confirm].close >= band.lower : candles[confirm].close <= band.upper;
    r1 = stretched && back;
    reasons.push(r1 ? "R1_BAND_REENTRY" : stretched ? "R1_NOT_BACK_INSIDE" : "R1_NO_STRETCH");
  }
  // R2: band walk in the rolling window ending at the confirmation, with bandwidth / ADX continuation clues.
  const windowStart = Math.max(0, confirm - config.bandWalkWindow + 1);
  const outsideCount = candles.slice(windowStart, confirm + 1).filter((candle, offset) => {
    const point = bands[windowStart + offset];
    return point ? (bull ? candle.close < point.lower : candle.close > point.upper) : false;
  }).length;
  const before = bands[confirm - config.bandWalkWindow] ?? null;
  const bandwidthChange = band?.bandwidth != null && before?.bandwidth ? (100 * (band.bandwidth - before.bandwidth)) / before.bandwidth : null;
  const bbwExpansion = bandwidthChange === null ? null : bandwidthChange >= config.bbwExpansionPct;
  const adxNow = set.adx[confirm];
  const adxThen = set.adx[confirm - config.bandWalkWindow];
  const adxContinuation = adxNow?.adx != null && adxThen?.adx != null
    ? adxNow.adx >= config.adxTrendLevel && adxNow.adx > adxThen.adx && (bull ? adxNow.minusDi > adxNow.plusDi : adxNow.plusDi > adxNow.minusDi)
    : null;
  const flag = outsideCount >= config.bandWalkCount;
  // A strong continuation veto needs more than one clue: the band walk plus expansion or a strengthening opposing trend.
  const strong = flag && (bbwExpansion === true || adxContinuation === true);
  if (flag) reasons.push(strong ? "R2_STRONG_CONTINUATION" : "R2_BAND_WALK_FLAG");
  // R3 / RSI divergence: the sweep extreme against the latest confirmed pivot before the sweep.
  let extreme = start;
  for (let i = start; i <= confirm; i += 1) if (bull ? candles[i].low < candles[extreme].low : candles[i].high > candles[extreme].high) extreme = i;
  const pivotList = bull ? set.lows : set.highs;
  const prior = [...pivotList].reverse().find((pivot) => pivot.confirmedAt < start && pivot.index >= start - config.divergenceLookback) ?? null;
  const priceBeyond = prior ? (bull ? candles[extreme].low < prior.price : candles[extreme].high > prior.price) : false;
  const pbNow = bands[extreme]?.percentB ?? null;
  const pbThen = prior ? bands[prior.index]?.percentB ?? null : null;
  const r3 = prior && pbNow !== null && pbThen !== null ? priceBeyond && (bull ? pbNow > pbThen : pbNow < pbThen) : null;
  if (r3) reasons.push("R3_PERCENT_B_DIVERGENCE");
  const rsiNow = set.rsi[extreme];
  const rsiThen = prior ? set.rsi[prior.index] : null;
  const rsiDivergence = prior && rsiNow != null && rsiThen != null ? priceBeyond && (bull ? rsiNow > rsiThen : rsiNow < rsiThen) : null;
  if (rsiDivergence) reasons.push("RSI_DIVERGENCE");
  // R4: squeeze before the break (context only).
  const pre = start - 1;
  const bbwBefore = bands[pre]?.bandwidth ?? null;
  const history = bands.slice(Math.max(0, pre - config.squeezeLookback), pre).map((point) => point?.bandwidth).filter((value): value is number => value != null);
  const rank = bbwBefore === null ? null : percentileRank(bbwBefore, history, config.squeezeLookback);
  const r4 = rank === null ? null : rank <= config.squeezePercentile;
  if (r4) reasons.push("R4_PRE_BREAK_SQUEEZE");

  const candle = candles[confirm];
  const vwap = set.vwap[confirm];
  const emaFast = set.emaFast[confirm];
  const emaSlow = set.emaSlow[confirm];
  const ratio = volumeRatio(candles, confirm, config.volumeLookback);
  const startDi = set.adx[start];
  const verdict: BbVerdict = !band || r1 === null ? "NO_DATA" : strong ? "AGAINST" : r1 || r3 ? "SUPPORTS" : "NEUTRAL";
  const rejection = [candles[extreme], candle].some((item) => {
    const ratios = candleRatios(item);
    if (!ratios) return false;
    return bull ? ratios.lowerWick >= config.minRejectionWick && ratios.closeLocation >= config.minCloseLocation : ratios.upperWick >= config.minRejectionWick && ratios.closeLocation <= 1 - config.minCloseLocation;
  });
  const pressureEased = adxNow && startDi ? (bull ? adxNow.minusDi - adxNow.plusDi < startDi.minusDi - startDi.plusDi : adxNow.plusDi - adxNow.minusDi < startDi.plusDi - startDi.minusDi) : null;
  const opposingTrend = adxNow?.adx != null ? adxNow.adx >= config.adxTrendLevel && (bull ? adxNow.minusDi > adxNow.plusDi : adxNow.plusDi > adxNow.minusDi) : null;
  const fmt = (value: number | null | undefined) => (value == null ? "--" : String(r2(value)));
  const result = (module: BbModule, pass: boolean | null, detail: string): ModuleResult => ({ mode: config.modes[module], pass: config.modes[module] === "OFF" ? null : pass, detail: config.modes[module] === "OFF" ? "off" : detail });
  const modules: Record<BbModule, ModuleResult> = {
    bollinger: result("bollinger", verdict === "NO_DATA" ? null : verdict === "SUPPORTS", `${verdict.toLowerCase().replace("_", " ")}: R1 ${r1 ?? "--"}, R2 ${outsideCount}/${config.bandWalkWindow} outside${strong ? " (strong)" : ""}, R3 ${r3 ?? "--"}, R4 ${r4 ?? "--"}`),
    rsi: result("rsi", rsiDivergence, `RSI ${fmt(rsiNow)} vs ${fmt(rsiThen)} at the previous swing ${bull ? "low" : "high"}`),
    vwap: result("vwap", vwap == null ? null : bull ? candle.close > vwap : candle.close < vwap, `close ${fmt(candle.close)} vs VWAP ${fmt(vwap)}`),
    ema: result("ema", emaFast == null ? null : bull ? candle.close > emaFast : candle.close < emaFast, `close vs EMA${config.emaFast} ${fmt(emaFast)}; EMA${config.emaSlow} ${fmt(emaSlow)}${emaFast != null && emaSlow != null && (bull ? emaFast > emaSlow : emaFast < emaSlow) ? " (aligned)" : ""}`),
    adx: result("adx", pressureEased, `ADX ${fmt(adxNow?.adx)} · +DI ${fmt(adxNow?.plusDi)} · −DI ${fmt(adxNow?.minusDi)}`),
    volume: result("volume", ratio === null ? null : ratio >= config.minVolumeRatio, `${fmt(ratio)}× the ${config.volumeLookback}-candle mean (min ${config.minVolumeRatio}×)`),
    candle: result("candle", rejection, `${bull ? "lower" : "upper"} wick ≥ ${config.minRejectionWick * 100}% with the close in the ${bull ? "upper" : "lower"} part (sweep or confirmation candle)`),
    relativeStrength: result("relativeStrength", relative ? (bull ? relative.cePct > 0 && relative.pePct < 0 : relative.pePct > 0 && relative.cePct < 0) : null, relative ? `CE ${fmt(relative.cePct)}% · PE ${fmt(relative.pePct)}% over the recovery` : "no synchronized CE/PE candles"),
  };
  const requiredFailed = BB_MODULES.filter((module) => modules[module].mode === "REQUIRED" && modules[module].pass !== true);
  // Section 11 research score (only with valid data).
  // The score reads the evidence itself, whatever each module's mode.
  const vwapOk = vwap != null && (bull ? candle.close > vwap : candle.close < vwap);
  const emaOk = emaFast != null && (bull ? candle.close > emaFast : candle.close < emaFast);
  const volumeOk = ratio !== null && ratio >= config.minVolumeRatio;
  const score = verdict === "NO_DATA" ? null
    : 20 + (r1 ? 15 : 0) + (vwapOk ? 15 : 0) + (r3 || rsiDivergence ? 15 : 0) + (volumeOk ? 10 : 0) + (emaOk ? 10 : 0) + (rejection ? 10 : 0) + (opposingTrend === false ? 5 : 0);
  const pb = band?.percentB;
  return {
    side, verdict, score, scoreLabel: scoreLabel(score),
    bands: band ? { middle: r2(band.middle), upper: r2(band.upper), lower: r2(band.lower), percentB: pb == null ? null : r2(pb), bandwidth: band.bandwidth == null ? null : Math.round(band.bandwidth * 1000) / 1000, bandwidthChange: bandwidthChange === null ? null : r2(bandwidthChange) } : null,
    r1, r2: { outsideCount, flag, bbwExpansion, adxContinuation, strong }, r3, r4,
    rsi: rsiNow == null ? null : r2(rsiNow), rsiDivergence, vwap: vwap == null ? null : r2(vwap), emaFast: emaFast == null ? null : r2(emaFast), emaSlow: emaSlow == null ? null : r2(emaSlow),
    adx: adxNow?.adx == null ? null : r2(adxNow.adx), plusDi: adxNow ? r2(adxNow.plusDi) : null, minusDi: adxNow ? r2(adxNow.minusDi) : null, volumeRatio: ratio === null ? null : r2(ratio),
    modules, requiredFailed, reasonCodes: reasons,
    label: verdict === "NO_DATA" ? "Bollinger: no data (warm-up or missing candles)" : `Bollinger ${verdict.toLowerCase()} · %B ${pb == null ? "--" : r2(pb)} · ${[r1 && "R1 re-entry", strong ? "R2 strong walk" : flag && "R2 walk flag", r3 && "R3 %B divergence", r4 && "R4 squeeze"].filter(Boolean).join(", ") || "no band signal"} · score ${score ?? "--"}`,
  };
}

// ---- R5: room to target -----------------------------------------------------------------------------
export type RoomToTarget = { roomToMiddle: number; roomToOpposite: number; targetDistance: number; beyondOpposite: boolean; beyondMiddle: boolean; label: string };
/**
 * Premium room ≈ |delta| × index distance, in the trade's favourable direction only (a first-order guide:
 * gamma, vega, theta and fills are ignored). A target beyond the opposite band is flagged for review, never rejected.
 */
export function roomToTarget(input: { side: "CE" | "PE"; indexPrice: number; bands: { middle: number; upper: number; lower: number }; delta: number; entry: number; stop: number; riskReward: number }): RoomToTarget {
  const delta = Math.abs(input.delta);
  const toMiddle = Math.max(0, input.side === "CE" ? input.bands.middle - input.indexPrice : input.indexPrice - input.bands.middle);
  const toOpposite = Math.max(0, input.side === "CE" ? input.bands.upper - input.indexPrice : input.indexPrice - input.bands.lower);
  const roomToMiddle = r2(delta * toMiddle);
  const roomToOpposite = r2(delta * toOpposite);
  const targetDistance = r2(input.riskReward * (input.entry - input.stop));
  return {
    roomToMiddle, roomToOpposite, targetDistance, beyondMiddle: targetDistance > roomToMiddle, beyondOpposite: targetDistance > roomToOpposite,
    label: `R5: target +${targetDistance} pts vs ~${roomToMiddle} to the middle band, ~${roomToOpposite} to the ${input.side === "CE" ? "upper" : "lower"} band (Δ ${r2(delta)})${targetDistance > roomToOpposite ? ": beyond the opposite band, review" : ""}`,
  };
}

/** Premium stop for a long option: the index stop distance through |delta|, never more than maxPremiumLossPct of the entry. */
export function premiumStop(input: { entry: number; delta: number; indexEntry: number; indexStop: number; maxPremiumLossPct: number; tick: number }) {
  const tick = input.tick > 0 ? input.tick : 0.05;
  const translated = Math.abs(input.delta) * Math.abs(input.indexEntry - input.indexStop);
  const hard = input.entry * (input.maxPremiumLossPct / 100);
  const distance = Math.min(translated > 0 ? translated : hard, hard);
  return r2(Math.max(tick, Math.floor((input.entry - distance) / tick + 1e-9) * tick));
}

// ---- setups on the index ----------------------------------------------------------------------------
export type BbSetupState = "SCANNING" | "SWEPT" | "CONFIRMED" | "TRIGGERED" | "BLOCKED" | "INVALIDATED" | "EXPIRED";
export type BbSetup = {
  setupId: string;
  underlying: string;
  side: "CE" | "PE";
  levelKind: "PDL" | "PDH";
  level: number;
  tradingDate: string;
  state: BbSetupState;
  sweepTime: number | null;
  /** Lowest low (CE) / highest high (PE) since the sweep began. */
  sweepExtreme: number | null;
  sweepDepth: number | null;
  /** Completed closes beyond the level before the reclaim. */
  closesBeyond: number;
  confirmation: (IndexCandle & { completedAt: number }) | null;
  reading: BbReading | null;
  eligible: boolean;
  blockReasons: string[];
  trigger: { time: number; price: number } | null;
  triggerLevel: number | null;
  triggerDeadline: number | null;
  indexStop: number | null;
  invalidationReason: string | null;
  events: Array<{ at: number; state: BbSetupState; text: string }>;
};

export type BbLevels = { tradingDate: string; previousSessionDate: string; previousDayLow: number; previousDayHigh: number };
export type BbEvaluateInput = {
  underlying: string;
  /** Index (future) 5-minute candles, oldest first, covering earlier sessions for warm-up. */
  candles: IndexCandle[];
  /** Candles that fire the entry trigger (1-minute live; the 5-minute candles when omitted). */
  triggerCandles?: IndexCandle[];
  triggerIntervalMs?: number;
  levels: BbLevels;
  now: number;
  config: BbReversalConfig;
  intervalMs?: number;
  /** CE / PE premium change over a window (relative-strength module); null when unknown. */
  relativeStrength?: (from: number, to: number) => RelativeStrength;
};

const IST_OFFSET_MS = 330 * 60_000;
const istDate = (ms: number) => new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10);
export const istHhmm = (ms: number) => new Date(ms + IST_OFFSET_MS).toISOString().slice(11, 16);

function note(setup: BbSetup, at: number, state: BbSetupState, text: string) {
  setup.state = state;
  setup.events.push({ at, state, text });
}

/** Every setup of the day for both sides, oldest first per side. */
export function evaluateBbReversal(input: BbEvaluateInput): BbSetup[] {
  return input.config.sides.flatMap((side) => evaluateSide(input, side));
}

function evaluateSide(input: BbEvaluateInput, side: "CE" | "PE"): BbSetup[] {
  const { config, levels, now, underlying } = input;
  const interval = input.intervalMs ?? 5 * 60_000;
  const bull = side === "CE";
  const level = bull ? levels.previousDayLow : levels.previousDayHigh;
  const levelKind = bull ? "PDL" : "PDH";
  const all = input.candles.filter((candle) => candle.time + interval <= now).sort((a, b) => a.time - b.time);
  const set = indicatorSet(all, config);
  const triggerInterval = input.triggerIntervalMs ?? interval;
  const triggers = (input.triggerCandles ?? all).filter((candle) => candle.time + triggerInterval <= now).sort((a, b) => a.time - b.time);
  const firstToday = all.findIndex((candle) => istDate(candle.time) === levels.tradingDate);
  const setups: BbSetup[] = [];
  if (!(level > 0) || firstToday < 0) return setups;
  const beyond = (candle: IndexCandle) => (bull ? candle.low < level : candle.high > level);
  const closedBack = (candle: IndexCandle) => (bull ? candle.close >= level : candle.close <= level);
  const blank = (): BbSetup => ({
    setupId: "", underlying, side, levelKind, level, tradingDate: levels.tradingDate, state: "SCANNING", sweepTime: null, sweepExtreme: null, sweepDepth: null, closesBeyond: 0,
    confirmation: null, reading: null, eligible: false, blockReasons: [], trigger: null, triggerLevel: null, triggerDeadline: null, indexStop: null, invalidationReason: null, events: [],
  });
  let setup = blank();
  setups.push(setup);
  note(setup, all[firstToday].time, "SCANNING", `${levelKind} ${level} (${levels.previousSessionDate}); watching for a ${bull ? "sweep below" : "sweep above"}`);
  let armed = true;
  let start = -1;
  const restart = (at: number) => {
    if (setups.length >= config.maxCyclesPerSide) return false;
    setup = blank();
    setups.push(setup);
    note(setup, at, "SCANNING", `New ${levelKind} cycle ${setups.length}: needs a ${bull ? "close back above" : "close back below"} ${level} first`);
    armed = false;
    return true;
  };

  for (let i = firstToday; i < all.length; i += 1) {
    const candle = all[i];
    const end = candle.time + interval;
    if (setup.state === "SCANNING") {
      if (!armed) { if (closedBack(candle) && !beyond(candle)) armed = true; continue; }
      if (!beyond(candle)) continue;
      start = i;
      setup.sweepTime = candle.time;
      setup.sweepExtreme = bull ? candle.low : candle.high;
      setup.setupId = `PDLBB:${underlying}:${side}:${levels.tradingDate}:${istHhmm(candle.time).replace(":", "")}`;
      note(setup, end, "SWEPT", `${istHhmm(candle.time)} candle traded ${bull ? candle.low : candle.high} ${bull ? "below" : "above"} ${levelKind} ${level}`);
    } else if (setup.state === "SWEPT") {
      setup.sweepExtreme = bull ? Math.min(setup.sweepExtreme!, candle.low) : Math.max(setup.sweepExtreme!, candle.high);
    } else {
      break;
    }
    // SWEPT (including the sweep candle itself): a completed close back across the level confirms.
    setup.sweepDepth = r2(Math.abs(level - setup.sweepExtreme!));
    if (closedBack(candle)) {
      confirmSetup(setup, set, start, i, end, input);
      if ((setup.state as BbSetupState) === "BLOCKED") { if (!restart(end)) break; continue; }
      // Trigger watch: later trigger candles until the deadline or a completed close back beyond the level.
      const lost = all.slice(i + 1).find((later) => (bull ? later.close < level : later.close > level));
      const lostAt = lost ? lost.time + interval : Infinity;
      const deadline = end + config.triggerExpiryBars * interval;
      setup.triggerDeadline = deadline;
      const fire = triggers.find((item) => item.time >= end && item.time < deadline && item.time < lostAt && (bull ? item.high > setup.triggerLevel! : item.low < setup.triggerLevel!));
      if (fire) {
        // A gap through the trigger fills at the open, otherwise at the trigger level.
        const price = bull ? Math.max(fire.open, setup.triggerLevel!) : Math.min(fire.open, setup.triggerLevel!);
        setup.trigger = { time: fire.time, price: r2(price) };
        note(setup, fire.time, "TRIGGERED", `Index traded ${bull ? "above the confirmation high" : "below the confirmation low"} ${setup.triggerLevel} at ${istHhmm(fire.time)}: enter ${side}`);
        break;
      }
      if (lostAt <= now && lostAt <= deadline) {
        setup.invalidationReason = `LEVEL_LOST: a candle closed back ${bull ? "below" : "above"} ${levelKind} ${level} before the trigger`;
        note(setup, lostAt, "INVALIDATED", setup.invalidationReason);
        const resume = all.findIndex((item) => item.time + interval === lostAt);
        if (!restart(lostAt)) break;
        i = resume;
        continue;
      }
      if (now >= deadline) {
        setup.invalidationReason = `TRIGGER_EXPIRED: no break of ${setup.triggerLevel} within ${config.triggerExpiryBars} bars`;
        note(setup, deadline, "EXPIRED", setup.invalidationReason);
        const resume = all.findIndex((item) => item.time >= deadline) - 1;
        if (!restart(deadline)) break;
        i = Math.max(i, resume);
        continue;
      }
      break; // still waiting for the trigger
    }
    setup.closesBeyond += bull ? Number(candle.close < level) : Number(candle.close > level);
    if (config.reclaimWithinBars > 0 && i - start >= config.reclaimWithinBars) {
      setup.invalidationReason = `NOT_RECLAIMED: no close back ${bull ? "above" : "below"} ${levelKind} within ${config.reclaimWithinBars} bars of the sweep`;
      note(setup, end, "INVALIDATED", setup.invalidationReason);
      if (!restart(end)) break;
    }
  }
  return setups;
}

function confirmSetup(setup: BbSetup, set: IndicatorSet, start: number, confirm: number, end: number, input: BbEvaluateInput) {
  const { config } = input;
  const candle = set.candles[confirm];
  const bull = setup.side === "CE";
  setup.confirmation = { ...candle, completedAt: end };
  const relative = input.relativeStrength && config.modes.relativeStrength !== "OFF" ? input.relativeStrength(set.candles[start].time, end) : null;
  const reading = readReversal(set, setup.side, start, confirm, config, relative);
  setup.reading = reading;
  setup.triggerLevel = r2(bull ? candle.high + config.triggerBufferPoints : candle.low - config.triggerBufferPoints);
  setup.indexStop = r2(bull ? setup.sweepExtreme! - config.stopBufferPoints : setup.sweepExtreme! + config.stopBufferPoints);
  const blocks: string[] = [];
  if (reading.verdict === "NO_DATA" && config.modes.bollinger !== "OFF") blocks.push("NO_DATA: indicator warm-up or missing candles");
  for (const module of reading.requiredFailed) blocks.push(`${module.toUpperCase()}_REQUIRED: ${BB_MODULE_NAMES[module]} ${reading.modules[module].pass === null ? "has no data" : "did not pass"} (${reading.modules[module].detail})`);
  if (config.minScore > 0 && (reading.score ?? 0) < config.minScore) blocks.push(`SCORE_BELOW_MIN: ${reading.score ?? "--"} < ${config.minScore}`);
  setup.blockReasons = blocks;
  setup.eligible = blocks.length === 0;
  const text = `${istHhmm(candle.time)} candle closed ${candle.close} back ${bull ? "above" : "below"} ${setup.levelKind} ${setup.level}. ${reading.label}`;
  if (!setup.eligible) {
    setup.invalidationReason = blocks.join("; ");
    note(setup, end, "BLOCKED", `${text}. Not eligible: ${setup.invalidationReason}`);
    return;
  }
  note(setup, end, "CONFIRMED", `${text}. Trigger: ${bull ? "above" : "below"} ${setup.triggerLevel} within ${config.triggerExpiryBars} bars; index stop ${setup.indexStop}${reading.verdict === "AGAINST" ? " (advisory: Bollinger against)" : ""}`);
}

// ---- the Bollinger reading on a premium PDL-BF setup -------------------------------------------------
/**
 * The index reading for an option setup that broke its premium level at `breakdownTime` and confirmed
 * with a candle that completed at `confirmedAt`. A CE premium's false breakdown is an index failed drop
 * (lower band); a PE premium's is an index failed rally (upper band). Uses completed 5-minute index candles.
 */
export function premiumSetupReading(input: { candles: IndexCandle[]; optionType: "CE" | "PE"; breakdownTime: number; confirmedAt: number; config: BbReversalConfig; intervalMs?: number }): BbReading | null {
  const interval = input.intervalMs ?? 5 * 60_000;
  const candles = input.candles.filter((candle) => candle.time + interval <= input.confirmedAt).sort((a, b) => a.time - b.time);
  if (!candles.length) return null;
  const set = indicatorSet(candles, input.config);
  let start = candles.findIndex((candle) => candle.time + interval > input.breakdownTime);
  const confirm = candles.length - 1;
  if (start < 0) start = confirm;
  return readReversal(set, input.optionType, Math.min(start, confirm), confirm, input.config);
}
