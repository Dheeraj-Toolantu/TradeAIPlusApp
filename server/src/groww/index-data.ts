import { createGrowwTransport } from "./groww-transport";
import { loadGrowwInstrumentCatalog } from "./groww-instruments";
import { toGrowwIstDate } from "./market-data";
import type { Candle, SweepIndex } from "../strategy/sweep-reversal/sweep-reversal-engine";

/**
 * Index candles and India VIX for Sweep Reversal (as TradePlusAI's /api/market-data/history with
 * volume=futures and its INDIA VIX quote).
 *
 * Index (cash) candles carry no traded volume, so volume comes from the index futures, matched
 * candle by candle: live, the nearest unexpired future (expiring today rolls to the next one); for a
 * backtest, the sum of every future Groww still lists (expired contracts are no longer in the catalog,
 * so older days use the then next-month contract's volume — relative volume is a ratio within a few
 * hours, so the level matters less than the shape).
 */

const EXCHANGE: Record<SweepIndex, "NSE" | "BSE"> = { NIFTY: "NSE", BANKNIFTY: "NSE", SENSEX: "BSE" };
const DAY_MS = 86_400_000;
/** Days per Groww request for 5-minute candles (Groww caps the range of one intraday request). */
const CHUNK_DAYS = 10;

function parseRows(response: unknown): Candle[] {
  const payload = ((response as { payload?: Record<string, unknown> })?.payload ?? response) as Record<string, unknown>;
  const rows = (payload?.candles ?? []) as unknown[];
  return rows.flatMap((row) => {
    if (!Array.isArray(row) || row.length < 5) return [];
    const [time, open, high, low, close, volume] = row.map(Number);
    return [time, open, high, low, close].every(Number.isFinite) ? [{ time, open, high, low, close, volume: Number.isFinite(volume) ? volume : 0 }] : [];
  });
}

async function range(exchange: string, segment: string, symbol: string, start: number, end: number, minutes: number) {
  const response = await createGrowwTransport().request(`/v1/historical/candle/range?exchange=${exchange}&segment=${encodeURIComponent(segment)}&trading_symbol=${encodeURIComponent(symbol)}&start_time=${encodeURIComponent(toGrowwIstDate(start))}&end_time=${encodeURIComponent(toGrowwIstDate(end))}&interval_in_minutes=${minutes}`, { method: "GET" });
  return parseRows(response);
}

async function futuresOf(underlying: SweepIndex) {
  const catalog = await loadGrowwInstrumentCatalog();
  return catalog.getAll()
    .filter((item) => item.segment === "FNO" && item.instrumentType === "FUT" && item.underlyingSymbol === underlying && Boolean(item.expiryDate))
    .sort((a, b) => String(a.expiryDate).localeCompare(String(b.expiryDate)));
}

export type IndexHistory = { candles: Candle[]; volumeSource: string | null; days: number; from: string | null; to: string | null };

/**
 * 5-minute candles of the index between `start` and `end` (epoch ms), in chunks, with futures volume.
 * `mode` "live" uses the nearest future only; "backtest" sums every listed future.
 */
export async function indexCandles(underlying: SweepIndex, start: number, end: number, mode: "live" | "backtest" = "live"): Promise<IndexHistory> {
  const exchange = EXCHANGE[underlying];
  const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const futures = (await futuresOf(underlying).catch(() => [])).filter((item) => String(item.expiryDate) > (mode === "live" ? today : "0000"));
  const volumeFrom = mode === "live" ? futures.slice(0, 1) : futures;
  const byTime = new Map<number, Candle>();
  const volumes = new Map<number, number>();
  for (let from = start; from < end; from += CHUNK_DAYS * DAY_MS) {
    const to = Math.min(end, from + CHUNK_DAYS * DAY_MS);
    const [cash, ...futureRows] = await Promise.all([
      // A backtest keeps the chunks Groww returns (older ranges may be beyond its history limit).
      mode === "backtest" ? range(exchange, "CASH", underlying, from, to, 5).catch(() => [] as Candle[]) : range(exchange, "CASH", underlying, from, to, 5),
      ...volumeFrom.map((future) => range(future.exchange, "FNO", future.tradingSymbol, from, to, 5).catch(() => [] as Candle[])),
    ]);
    for (const candle of cash) byTime.set(candle.time, candle);
    for (const rows of futureRows) for (const row of rows) volumes.set(row.time, (volumes.get(row.time) ?? 0) + row.volume);
  }
  const hasVolume = [...volumes.values()].some((value) => value > 0);
  const candles = [...byTime.values()].sort((a, b) => a.time - b.time).map((candle) => ({ ...candle, volume: hasVolume ? volumes.get(candle.time) ?? 0 : candle.volume }));
  const dates = [...new Set(candles.map((candle) => new Date((candle.time > 1e12 ? candle.time : candle.time * 1000) + 330 * 60_000).toISOString().slice(0, 10)))];
  return {
    candles,
    volumeSource: hasVolume ? `${mode === "live" ? "NEAR_MONTH_FUTURES" : "LISTED_FUTURES"}:${volumeFrom.map((item) => item.tradingSymbol).join("+")}` : null,
    days: dates.length, from: dates[0] ?? null, to: dates.at(-1) ?? null,
  };
}

/** India VIX (NSE cash quote INDIAVIX). */
export async function indiaVix(): Promise<{ value: number; change: number | null; at: number } | null> {
  const body = await createGrowwTransport().request(`/v1/live-data/quote?exchange=NSE&segment=CASH&trading_symbol=INDIAVIX`, { method: "GET" }).catch(() => null);
  const payload = ((body as { payload?: Record<string, unknown> })?.payload ?? {}) as Record<string, unknown>;
  const value = Number(payload.ltp ?? payload.last_price);
  const change = Number(payload.day_change ?? payload.change);
  return Number.isFinite(value) && value > 0 ? { value, change: Number.isFinite(change) ? change : null, at: Date.now() } : null;
}

/** Live index level (cash quote): Sweep Reversal exits on the index stop / target. */
export async function indexSpot(underlying: string): Promise<number | null> {
  if (!(underlying in EXCHANGE)) return null;
  const exchange = EXCHANGE[underlying as SweepIndex];
  const body = await createGrowwTransport().request(`/v1/live-data/quote?exchange=${exchange}&segment=CASH&trading_symbol=${encodeURIComponent(underlying)}`, { method: "GET" }).catch(() => null);
  const payload = ((body as { payload?: Record<string, unknown> })?.payload ?? {}) as Record<string, unknown>;
  const value = Number(payload.ltp ?? payload.last_price);
  return Number.isFinite(value) && value > 0 ? value : null;
}
