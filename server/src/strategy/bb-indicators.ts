/**
 * Index indicators for the PDL / PDH Bollinger reversal strategy
 * (NIFTY_PDL_False_Breakdown_Bollinger_Reversal_Strategy, sections 3 and 6.1).
 *
 * Every function is pure and causal: the value at index t uses candles 0..t only, so a backtest and the
 * live runner read exactly the same numbers. A value that cannot be computed yet (warm-up, zero range,
 * zero volume) is null, never a guess.
 */

export type IndexCandle = { time: number; open: number; high: number; low: number; close: number; volume: number };

const IST_OFFSET_MS = 330 * 60_000;
const istDate = (ms: number) => new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10);

// ---- 3.1 Bollinger Bands -----------------------------------------------------------------------
export type BandPoint = { middle: number; upper: number; lower: number; sd: number; percentB: number | null; bandwidth: number | null };

/**
 * Middle(t) = mean(Close[t-19..t]); SD(t) = population standard deviation of the same closes;
 * Upper / Lower = Middle ± k × SD; %B = 100 × (Close − Lower) / (Upper − Lower); BBW = 100 × (Upper − Lower) / Middle.
 */
export function bollinger(closes: number[], period = 20, k = 2): Array<BandPoint | null> {
  const out: Array<BandPoint | null> = new Array(closes.length).fill(null);
  if (period < 2) return out;
  for (let t = period - 1; t < closes.length; t += 1) {
    const window = closes.slice(t - period + 1, t + 1);
    if (!window.every(Number.isFinite)) continue;
    const middle = window.reduce((sum, value) => sum + value, 0) / period;
    const sd = Math.sqrt(window.reduce((sum, value) => sum + (value - middle) ** 2, 0) / period);
    const upper = middle + k * sd;
    const lower = middle - k * sd;
    const width = upper - lower;
    out[t] = {
      middle, upper, lower, sd,
      percentB: width > 0 ? (100 * (closes[t] - lower)) / width : null,
      bandwidth: middle !== 0 ? (100 * width) / middle : null,
    };
  }
  return out;
}

/** Share (0-100) of `history` at or below `value`; null when there are fewer than `minCount` values. */
export function percentileRank(value: number, history: number[], minCount: number): number | null {
  if (history.length < minCount || !history.length) return null;
  return (100 * history.filter((item) => item <= value).length) / history.length;
}

// ---- 3.2 RSI (Wilder), EMA, VWAP, ADX / DI, volume ratio ---------------------------------------
/** Wilder RSI: the first average is the simple mean of the first `period` changes, then Wilder smoothing. */
export function rsi(closes: number[], period = 14): Array<number | null> {
  const out: Array<number | null> = new Array(closes.length).fill(null);
  if (closes.length <= period) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i += 1) {
    const change = closes[i] - closes[i - 1];
    gain += Math.max(change, 0);
    loss += Math.max(-change, 0);
  }
  gain /= period;
  loss /= period;
  const value = () => (loss === 0 ? (gain === 0 ? 50 : 100) : 100 - 100 / (1 + gain / loss));
  out[period] = value();
  for (let i = period + 1; i < closes.length; i += 1) {
    const change = closes[i] - closes[i - 1];
    gain = (gain * (period - 1) + Math.max(change, 0)) / period;
    loss = (loss * (period - 1) + Math.max(-change, 0)) / period;
    out[i] = value();
  }
  return out;
}

/** EMA seeded with the simple mean of the first `period` closes. */
export function ema(closes: number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(closes.length).fill(null);
  if (closes.length < period || period < 1) return out;
  const alpha = 2 / (period + 1);
  let value = closes.slice(0, period).reduce((sum, item) => sum + item, 0) / period;
  out[period - 1] = value;
  for (let i = period; i < closes.length; i += 1) {
    value = alpha * closes[i] + (1 - alpha) * value;
    out[i] = value;
  }
  return out;
}

/**
 * Session VWAP from the typical price (H + L + C) / 3 and the candle volume, reset at the first candle of
 * each IST session. Null while the session has no volume (e.g. spot index candles, which carry none).
 */
export function sessionVwap(candles: IndexCandle[]): Array<number | null> {
  const out: Array<number | null> = new Array(candles.length).fill(null);
  let day = "";
  let pv = 0;
  let volume = 0;
  candles.forEach((candle, i) => {
    const date = istDate(candle.time);
    if (date !== day) { day = date; pv = 0; volume = 0; }
    const v = Math.max(0, candle.volume || 0);
    pv += ((candle.high + candle.low + candle.close) / 3) * v;
    volume += v;
    out[i] = volume > 0 ? pv / volume : null;
  });
  return out;
}

export type DirectionalPoint = { adx: number | null; plusDi: number; minusDi: number };
/** Wilder ADX with +DI / −DI (period 14 by default). DI values start at index `period`, ADX at 2 × period − 1. */
export function adxDi(candles: IndexCandle[], period = 14): Array<DirectionalPoint | null> {
  const out: Array<DirectionalPoint | null> = new Array(candles.length).fill(null);
  if (candles.length <= period) return out;
  let tr = 0;
  let plus = 0;
  let minus = 0;
  const dx: number[] = [];
  let adx: number | null = null;
  for (let i = 1; i < candles.length; i += 1) {
    const current = candles[i];
    const previous = candles[i - 1];
    const up = current.high - previous.high;
    const down = previous.low - current.low;
    const plusDm = up > down && up > 0 ? up : 0;
    const minusDm = down > up && down > 0 ? down : 0;
    const trueRange = Math.max(current.high - current.low, Math.abs(current.high - previous.close), Math.abs(current.low - previous.close));
    if (i <= period) {
      tr += trueRange; plus += plusDm; minus += minusDm;
      if (i < period) continue;
    } else {
      tr = tr - tr / period + trueRange;
      plus = plus - plus / period + plusDm;
      minus = minus - minus / period + minusDm;
    }
    const plusDi = tr > 0 ? (100 * plus) / tr : 0;
    const minusDi = tr > 0 ? (100 * minus) / tr : 0;
    const sum = plusDi + minusDi;
    dx.push(sum > 0 ? (100 * Math.abs(plusDi - minusDi)) / sum : 0);
    if (dx.length === period) adx = dx.reduce((total, value) => total + value, 0) / period;
    else if (dx.length > period && adx !== null) adx = (adx * (period - 1) + dx[dx.length - 1]) / period;
    out[i] = { adx: dx.length >= period ? adx : null, plusDi, minusDi };
  }
  return out;
}

/** Candle volume ÷ the mean volume of the previous `lookback` completed candles (null without volume). */
export function volumeRatio(candles: IndexCandle[], index: number, lookback = 20): number | null {
  const prior = candles.slice(Math.max(0, index - lookback), index);
  if (prior.length < lookback) return null;
  const mean = prior.reduce((sum, candle) => sum + (candle.volume || 0), 0) / prior.length;
  return mean > 0 ? (candles[index].volume || 0) / mean : null;
}

// ---- 3.3 candle rejection measurements -----------------------------------------------------------
export type CandleRatios = { body: number; lowerWick: number; upperWick: number; closeLocation: number } | null;
/** Body and wicks as a share (0-1) of the high-low range, and where the close sits in it (0 = low, 1 = high). */
export function candleRatios(candle: IndexCandle): CandleRatios {
  const range = candle.high - candle.low;
  if (!(range > 0)) return null;
  return {
    body: Math.abs(candle.close - candle.open) / range,
    lowerWick: (Math.min(candle.open, candle.close) - candle.low) / range,
    upperWick: (candle.high - Math.max(candle.open, candle.close)) / range,
    closeLocation: (candle.close - candle.low) / range,
  };
}

// ---- 6.1 causal swing points ---------------------------------------------------------------------
export type Pivot = { index: number; price: number; confirmedAt: number };
/**
 * Swing lows (or highs) with `bars` completed candles on each side. A pivot at index i only exists once
 * candle i + bars has closed: `confirmedAt` is that index, and a caller at index t may use a pivot only
 * when confirmedAt ≤ t (no look-ahead).
 */
export function pivots(candles: IndexCandle[], kind: "LOW" | "HIGH", bars = 2): Pivot[] {
  const out: Pivot[] = [];
  for (let i = bars; i + bars < candles.length; i += 1) {
    const price = kind === "LOW" ? candles[i].low : candles[i].high;
    let ok = true;
    for (let j = i - bars; j <= i + bars && ok; j += 1) {
      if (j === i) continue;
      const other = kind === "LOW" ? candles[j].low : candles[j].high;
      // Strict on the left, non-strict on the right: an equal low later does not create a second pivot.
      ok = kind === "LOW" ? (j < i ? other > price : other >= price) : (j < i ? other < price : other <= price);
    }
    if (ok) out.push({ index: i, price, confirmedAt: i + bars });
  }
  return out;
}
