import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IndexCandle } from "../src/strategy/bb-indicators";
import type { PdlBfCandle } from "../src/strategy/pdl-bf-engine";
import type { ChainRow } from "../src/pdl-bf/runner";

/**
 * The index Bollinger reversal strategy live: future candles in, a CE bought on the paper Smart Scalper when
 * a 1-minute candle breaks the confirmation high, journaled under the PDL-BF rule; and its on / off switch.
 */
const MIN = 60_000;
const FIVE = 5 * MIN;
const open = (date: string) => Date.parse(`${date}T09:15:00+05:30`);
const at = (date: string, hhmm: string, seconds = 0) => Date.parse(`${date}T${hhmm}:00+05:30`) + seconds * 1000;
const c = (time: number, o: number, h: number, l: number, cl: number, v = 1000): IndexCandle => ({ time, open: o, high: h, low: l, close: cl, volume: v });
const PREV = "2026-12-09";
const TODAY = "2026-12-10";
const previous = Array.from({ length: 75 }, (_, i) => { const m = 24500 + (i % 2 ? 8 : -8); return c(open(PREV) + i * FIVE, m, m + 6, i === 40 ? 24450 : m - 6, m + (i % 2 ? -2 : 2)); });
const morning = Array.from({ length: 12 }, (_, i) => { const m = 24495 + (i % 2 ? 6 : -6); return c(open(TODAY) + i * FIVE, m, m + 5, m - 5, m + (i % 2 ? -1 : 1)); });
const T = open(TODAY) + 12 * FIVE; // 10:15
const sweep = [c(T, 24494, 24496, 24465, 24468, 1500), c(T + FIVE, 24468, 24470, 24432, 24436, 3000), c(T + 2 * FIVE, 24436, 24470, 24430, 24466, 3500)];
// 10:30 and 10:31 one-minute candles: the 10:31 one breaks the confirmation high 24470.
const minute = [c(T + 3 * FIVE, 24466, 24468, 24462, 24467), c(T + 3 * FIVE + MIN, 24467, 24474, 24466, 24473)];

const row = (strike: number, premium = 120): ChainRow => ({
  symbol: `NIFTY26D17${strike}CE`, contract: "CALL", expiry: "2026-12-17", strike, premium, bid: premium - 0.5, ask: premium,
  openInterest: 50_000, volume: 100_000, iv: 13, delta: 0.5, theta: -6, gamma: 0.0012, lotSize: 65, tickSize: 0.05, freezeQuantity: 1800,
});

describe("Bollinger reversal live runner", () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    delete (globalThis as { __tradepulseScalper?: unknown }).__tradepulseScalper;
    (await import("../src/pdl-bf/runner")).resetPdlBfRunner();
    (await import("../src/pdl-bf/bb-runner")).resetBbRunner();
  });
  afterEach(() => vi.useRealTimers());

  async function setup(settings: Record<string, unknown> = {}) {
    const runner = await import("../src/pdl-bf/runner");
    const bb = await import("../src/pdl-bf/bb-runner");
    const deps = { chain: async () => ({ spot: 24470, expiry: "2026-12-17", updatedAt: Date.now(), contracts: [24400, 24450, 24500, 24550].map((strike) => row(strike)) }), now: () => Date.now(), safety: () => ({ blocked: null }), availableFunds: () => 1_000_000 };
    runner.configurePdlBfRunner({ origin: "http://test", deps: { ...deps, candles: async () => [] as PdlBfCandle[] } });
    bb.configureBbRunner({ deps: { ...deps, indexCandles: async (_index, minutes) => ({ symbol: "NIFTY26DECFUT", candles: minutes === 1 ? minute : [...previous, ...morning, ...sweep] }), optionCandles: async () => [] } });
    await runner.setPdlBfConfig({ minVolume: 0, ...settings });
    return { runner, bb };
  }

  it("is off by default: nothing is scanned or placed", async () => {
    const { bb } = await setup();
    vi.setSystemTime(at(TODAY, "10:32", 6));
    expect(await bb.runPdlBb("NIFTY")).toMatchObject({ placed: false, waiting: true, summary: "Bollinger reversal: off" });
  });

  it("on: the trigger buys the best CE with the delta-translated stop and a 1:2 target, journaled as BB_PDL", async () => {
    const { runner, bb } = await setup({ bbReversal: { enabled: true } });
    vi.setSystemTime(at(TODAY, "10:32", 6));
    const result = await bb.runPdlBb("NIFTY");
    expect(result.placed).toBe(true);
    // Index trigger 24470, index stop 24425 (sweep low 24430 − 5): 45 points × Δ 0.5 = 22.5 → SL 120 − 22.5.
    expect(result.position).toMatchObject({ side: "CE", quantity: 65, stop: 97.5, trail: { rule: "PDL_BF" } });
    const fill = result.position!.entry;
    expect(result.position!.target).toBeCloseTo(fill + 2 * (fill - 97.5), 0);
    const dashboard = await runner.pdlBfDashboard();
    const entry = dashboard.journal.find((item) => item.setupId === "PDLBB:NIFTY:CE:2026-12-10:1020");
    expect(entry).toMatchObject({ levelKind: "BB_PDL", referenceLevel: 24450, previousDayLow: 24450, lowestAfterBreakdown: 24430, bbVerdict: "SUPPORTS", bbMode: "ADVISORY", status: "OPEN" });
    const view = await bb.bbDashboard();
    expect(view.enabled).toBe(true);
    expect(view.signals.find((signal) => signal.side === "CE")).toMatchObject({ state: "TRIGGERED", verdict: "SUPPORTS", r1: true, order: { stop: 97.5 } });
    // The same trigger is never placed twice.
    vi.setSystemTime(at(TODAY, "10:32", 30));
    expect((await bb.runPdlBb("NIFTY")).placed).toBe(false);
  });

  it("a read-only scan reports the trigger without placing", async () => {
    const { bb } = await setup({ bbReversal: { enabled: true } });
    vi.setSystemTime(at(TODAY, "10:32", 6));
    const result = await bb.runPdlBb("NIFTY", { place: false });
    expect(result).toMatchObject({ placed: false, waiting: true });
    expect(result.summary).toMatch(/1 triggered \(auto-execute is off\)/);
  });

  it("a stale trigger (more than two minutes old) is not chased", async () => {
    const { bb } = await setup({ bbReversal: { enabled: true } });
    vi.setSystemTime(at(TODAY, "10:36", 6));
    expect((await bb.runPdlBb("NIFTY")).placed).toBe(false);
  });

  it("a partial settings update keeps the other Bollinger settings", async () => {
    const { runner } = await setup({ bbReversal: { enabled: true, modes: { bollinger: "REQUIRED" } } });
    const next = await runner.setPdlBfConfig({ bbReversal: { premiumFilter: "ADVISORY" } });
    expect(next.bbReversal).toMatchObject({ enabled: true, premiumFilter: "ADVISORY", modes: { bollinger: "REQUIRED", rsi: "ADVISORY" } });
  });
});

describe("the Bollinger filter on the premium PDL-BF setups (bbReversal.premiumFilter)", () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    delete (globalThis as { __tradepulseScalper?: unknown }).__tradepulseScalper;
    (await import("../src/pdl-bf/runner")).resetPdlBfRunner();
  });
  afterEach(() => vi.useRealTimers());

  // The premium fixture of pdl-bf-two-trades: PDL 100; the 09:15 5-minute candle dips to 97 and closes 103.
  const PDAY = "2026-11-02";
  const DAY = "2026-11-03";
  const sec = (ms: number) => Math.floor(ms / 1000);
  const premiumFive: PdlBfCandle[] = [
    ...Array.from({ length: 75 }, (_, index) => { const base = 130 - (index % 10); return { time: sec(at(PDAY, "09:15") + index * FIVE), open: base, high: base + 4, low: index === 40 ? 100 : base - 3, close: index === 74 ? 125 : base + 1, volume: 1000 }; }),
    { time: sec(at(DAY, "09:15")), open: 110, high: 112, low: 97, close: 103, volume: 1000 },
  ];
  // A quiet index (no close outside its bands): the bands do not support the setup.
  const quietIndex = [...Array.from({ length: 75 }, (_, i) => c(at(PDAY, "09:15") + i * FIVE, 24800, 24806, 24794, 24800 + (i % 2 ? 3 : -3))), c(at(DAY, "09:15"), 24800, 24806, 24794, 24801)];
  const SYMBOL = "NIFTY26N1024800CE";

  async function premiumRunner(mode: "ADVISORY" | "REQUIRED") {
    const runner = await import("../src/pdl-bf/runner");
    runner.configurePdlBfRunner({
      origin: "http://test",
      deps: {
        chain: async () => ({ spot: 24800, expiry: "2026-11-10", updatedAt: Date.now(), contracts: [{ ...row(24800, 103), symbol: SYMBOL, expiry: "2026-11-10" }] }),
        candles: async (_symbol, timeframe) => (timeframe === 1 ? [] : premiumFive),
        indexCandles: async () => quietIndex,
        now: () => Date.now(), safety: () => ({ blocked: null }), availableFunds: () => 1_000_000,
      },
    });
    await runner.setPdlBfConfig({ minVolume: 0, strikesAroundAtm: 2, optionTypes: ["CE"], confirmGreenCandle: false, confirmMinBodyPct: 0, confirmMinRelativeVolume: 0, trade2Enabled: false, bbReversal: { premiumFilter: mode } });
    vi.setSystemTime(at(DAY, "09:20", 6));
    return { runner, result: await runner.runPdlBf("NIFTY") };
  }

  it("REQUIRED: a setup the index bands do not support is skipped", async () => {
    const { runner, result } = await premiumRunner("REQUIRED");
    expect(result.placed).toBe(false);
    expect(result.error).toMatch(/BOLLINGER_NOT_CONFIRMED: Bollinger neutral/);
    const signal = (await runner.pdlBfDashboard()).signals[0];
    expect(signal.bollinger).toMatchObject({ side: "CE", verdict: "NEUTRAL", r1: false });
  });

  it("ADVISORY: the setup is placed and the reading is journaled", async () => {
    const { runner, result } = await premiumRunner("ADVISORY");
    expect(result.placed).toBe(true);
    const entry = (await runner.pdlBfDashboard()).journal[0];
    expect(entry).toMatchObject({ bbMode: "ADVISORY", bbVerdict: "NEUTRAL" });
    expect(entry.notes).toMatch(/Bollinger neutral/);
  });
});
