import { createGrowwTransport } from "./groww-transport";
import { loadGrowwInstrumentCatalog } from "./groww-instruments";
import { contractBySymbol, derivativesFor, nearestFuture, nearestOptionExpiry } from "./underlying-catalog";
import { isRateLimitError } from "./groww-rate-limiter";
import type { PdlBfCandle } from "../strategy/pdl-bf-engine";

/**
 * Groww market data for PDL-BF, ported from TradePlusAI's Next.js routes as plain functions:
 *   optionChain()    <- apps/web/app/api/option-chain/route.ts (full=1)
 *   optionHistory()  <- apps/web/app/api/market-data/option-history/route.ts
 *   optionQuote()    <- apps/web/lib/scalper-monitor.ts (live premium of one leg)
 * Same Groww endpoints, same parsing, same IST wall-clock candle range.
 */

const payloadOf = (value: unknown) => ((value as { payload?: Record<string, unknown> })?.payload ?? {}) as Record<string, unknown>;
const num = (value: unknown): number => { const n = Number(value); return Number.isFinite(n) ? n : 0; };

/** Groww's historical candle API reads start_time / end_time as IST wall-clock ("yyyy-MM-dd HH:mm:ss"). */
export const toGrowwIstDate = (ms: number) => new Date(ms + 330 * 60_000).toISOString().slice(0, 19).replace("T", " ");

export function safeMarketDataError(error: unknown, fallback: string): string {
  if (isRateLimitError(error)) return "Market data is temporarily rate limited. Please try again shortly.";
  return error instanceof Error && /GROWW_ACCESS_TOKEN is not configured/.test(error.message) ? "Groww credentials are not configured on the server." : fallback;
}

type ChainSide = { greeks?: Record<string, unknown>; ltp?: unknown; open_interest?: unknown; volume?: unknown; trading_symbol?: unknown };

function scoreContract(args: { strike: number; spot: number; bid: number; ask: number; premium: number; openInterest: number; volume: number; iv: number; delta: number }) {
  const { strike, spot, bid, ask, premium, openInterest, volume, iv, delta } = args;
  const distPct = Math.abs(strike - spot) / Math.max(spot, 1);
  const moneynessScore = Math.max(0, 1 - distPct / 0.025) * 30;
  const spreadPct = premium > 0 ? (ask - bid) / premium : 1;
  const spreadScore = Math.max(0, 1 - spreadPct / 0.20) * 20;
  const turnover = volume / Math.max(openInterest, 1);
  const liquidityScore = (Math.min(turnover / 5, 1) * 12) + (Math.min(openInterest / 500000, 1) * 8);
  const ivScore = iv > 0 ? (iv < 20 ? 12 : iv < 35 ? 15 : iv <= 55 ? 9 : 5) : 6;
  const deltaScore = Math.abs(delta) >= 0.4 ? 15 : Math.abs(delta) >= 0.3 ? 12 : Math.abs(delta) >= 0.2 ? 8 : 5;
  return Math.round(Math.max(0, Math.min(100, moneynessScore + spreadScore + liquidityScore + ivScore + deltaScore)));
}

export type ChainContract = {
  symbol: string; contract: "CALL" | "PUT"; expiry: string; strike: number; premium: number; bid: number; ask: number;
  openInterest: number; oiChange: number; volume: number; iv: number; delta: number; theta: number; gamma: number;
  lotSize: number; tickSize: number; freezeQuantity: number; score: number; riskReward: number; reason: string;
};

function buildRow(symbol: string, optionType: "CE" | "PE", side: ChainSide | undefined, strike: number, spot: number, lotSize: number, tickSize: number, freezeQuantity: number): Omit<ChainContract, "expiry"> | null {
  const greeks = (side?.greeks ?? {}) as Record<string, unknown>;
  const premium = num(side?.ltp);
  if (premium <= 0) return null;
  const iv = num(greeks.iv);
  const delta = num(greeks.delta);
  const theta = num(greeks.theta);
  const gamma = num(greeks.gamma);
  const openInterest = num(side?.open_interest);
  const volume = num(side?.volume);
  // Groww chain rows carry LTP but not live bid/ask; approximate the spread from IV (as TradePlusAI).
  const halfSpread = Math.max(premium * (iv > 0 ? Math.min(iv, 60) / 100 * 0.06 : 0.02), tickSize || 0.05);
  const bid = Math.max(premium - halfSpread, tickSize || 0.05);
  const ask = premium + halfSpread;
  const risk = Math.max(premium * 0.08, Math.abs(theta) * 2, 0.05);
  const target = premium + risk * 2;
  const score = scoreContract({ strike, spot, bid, ask, premium, openInterest, volume, iv, delta });
  return {
    symbol, contract: optionType === "CE" ? "CALL" : "PUT", strike, premium,
    bid: Math.round(bid * 100) / 100, ask: Math.round(ask * 100) / 100, openInterest, oiChange: 0, volume,
    iv: Math.round(iv * 100) / 100, delta: Math.round(delta * 1000) / 1000, theta: Math.round(theta * 100) / 100, gamma: Math.round(gamma * 1e6) / 1e6,
    lotSize, tickSize, freezeQuantity, score, riskReward: Math.round((target - premium) / risk * 100) / 100, reason: "Real-time chain Greeks, OI and volume",
  };
}

/** Every strike within ±3% of spot on the nearest expiry, sorted by strike. */
export async function optionChain(symbol: string): Promise<{ symbol: string; exchange: string; expiry: string; spot: number; contracts: ChainContract[]; updatedAt: string }> {
  symbol = symbol.toUpperCase();
  const derivatives = await derivativesFor(symbol);
  const instruments = derivatives.options.filter((instrument) => Boolean(instrument.expiryDate));
  const expiry = nearestOptionExpiry(derivatives);
  if (!expiry) throw new Error(`No future option expiry available for ${symbol}.`);
  const meta = new Map<string, { lotSize: number; tickSize: number; freezeQuantity: number }>();
  for (const instrument of instruments) if (instrument.expiryDate === expiry) meta.set(instrument.tradingSymbol, { lotSize: Number(instrument.lotSize ?? 0), tickSize: Number(instrument.tickSize ?? 0), freezeQuantity: Number(instrument.freezeQuantity ?? 0) });
  const exchange = derivatives.exchange;
  const chainBody = await createGrowwTransport().request(`/v1/option-chain/exchange/${exchange}/underlying/${encodeURIComponent(symbol)}?expiry_date=${encodeURIComponent(expiry)}`, { method: "GET" });
  const chainPayload = payloadOf(chainBody);
  const spot = num(chainPayload.underlying_ltp ?? chainPayload.underlyingLtp);
  const strikes = (chainPayload.strikes ?? {}) as Record<string, { CE?: ChainSide; PE?: ChainSide }>;
  const rows: ChainContract[] = [];
  for (const [strikeKey, sides] of Object.entries(strikes)) {
    const strike = num(strikeKey);
    if (spot > 0 && Math.abs(strike - spot) / spot > 0.03) continue;
    for (const optionType of ["CE", "PE"] as const) {
      const side = sides[optionType];
      const tradingSymbol = String(side?.trading_symbol ?? "");
      const instrumentMeta = meta.get(tradingSymbol) ?? { lotSize: 0, tickSize: 0, freezeQuantity: 0 };
      const row = buildRow(tradingSymbol || `${symbol}${strike}${optionType}`, optionType, side, strike, spot, instrumentMeta.lotSize, instrumentMeta.tickSize, instrumentMeta.freezeQuantity);
      if (row) rows.push({ ...row, expiry });
    }
  }
  rows.sort((left, right) => left.strike - right.strike);
  return { symbol, exchange, expiry, spot, contracts: rows, updatedAt: new Date().toISOString() };
}

const INTERVALS: Record<string, number> = { "1m": 1, "3m": 3, "5m": 5, "15m": 15 };

/** Intraday premium candles of one option contract; `days` (1-10) reaches back over weekends and holidays. */
export async function optionHistory(symbol: string, timeframe: string, daysInput?: number): Promise<PdlBfCandle[]> {
  symbol = symbol.toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9 _.&-]{4,48}$/.test(symbol) || !INTERVALS[timeframe]) throw new Error("Unsupported contract or timeframe");
  const catalog = await loadGrowwInstrumentCatalog();
  const instrument = contractBySymbol(catalog, symbol);
  const exchange = instrument?.exchange ?? (symbol.startsWith("SENSEX") || symbol.startsWith("BANKEX") ? "BSE" : "NSE");
  const segment = instrument?.segment ?? "FNO";
  const days = Math.min(10, Math.max(1, Math.floor(Number(daysInput) || (timeframe === "1m" ? 1 : 3))));
  const end = Date.now();
  const start = end - days * 86_400_000;
  const response = await createGrowwTransport().request(`/v1/historical/candle/range?exchange=${exchange}&segment=${encodeURIComponent(segment)}&trading_symbol=${encodeURIComponent(instrument?.tradingSymbol ?? symbol)}&start_time=${encodeURIComponent(toGrowwIstDate(start))}&end_time=${encodeURIComponent(toGrowwIstDate(end))}&interval_in_minutes=${INTERVALS[timeframe]}`, { method: "GET" });
  const payload = ((response as { payload?: Record<string, unknown> })?.payload ?? response) as Record<string, unknown>;
  const rows = (payload?.candles ?? []) as unknown[];
  return rows.flatMap((row) => {
    if (!Array.isArray(row) || row.length < 5) return [];
    // F&O candles may carry open interest as a 7th column.
    const [time, open, high, low, close, volume, oi] = row.map(Number);
    return [time, open, high, low, close].every(Number.isFinite) ? [{ time, open, high, low, close, volume: Number.isFinite(volume) ? volume : 0, ...(oi > 0 ? { oi } : {}) }] : [];
  });
}

/** Live premium of one option leg (exchange and segment from the instrument catalog). */
export async function optionQuote(symbol: string, underlying: string): Promise<number | null> {
  const instrument = await loadGrowwInstrumentCatalog().then((catalog) => contractBySymbol(catalog, symbol)).catch(() => null);
  const exchange = instrument?.exchange ?? (underlying === "SENSEX" ? "BSE" : "NSE");
  const body = await createGrowwTransport().request(`/v1/live-data/quote?exchange=${encodeURIComponent(exchange)}&segment=${encodeURIComponent(instrument?.segment ?? "FNO")}&trading_symbol=${encodeURIComponent(symbol)}`, { method: "GET" }).catch(() => null);
  const payload = payloadOf(body);
  const price = Number(payload.ltp ?? payload.last_price ?? payload.lastPrice);
  return Number.isFinite(price) && price > 0 ? price : null;
}

/**
 * The index signal series for the Bollinger reversal strategy: the near-month future's candles (the spot
 * index carries no volume, and the strategy needs it for VWAP and the volume ratio). One source, used consistently.
 */
export async function indexFutureHistory(underlying: string, timeframe: string, days: number): Promise<{ symbol: string; candles: PdlBfCandle[] }> {
  const future = nearestFuture(await derivativesFor(underlying.toUpperCase()));
  if (!future) throw new Error(`No ${underlying} future in Groww's instrument list.`);
  return { symbol: future.tradingSymbol, candles: await optionHistory(future.tradingSymbol, timeframe, days) };
}
