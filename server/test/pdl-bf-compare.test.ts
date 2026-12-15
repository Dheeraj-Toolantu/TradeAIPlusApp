import { describe, expect, it } from "vitest";
import { compareEntryRules, twoCandleSignal } from "../src/strategy/pdl-bf-compare";
import { pdlBfConfig, type PdlBfCandle, type PdlBfContractInfo } from "../src/strategy/pdl-bf-engine";

const PREV = "2026-11-02";
const DAY = "2026-11-03";
const ist = (date: string, hhmm: string) => Date.parse(`${date}T${hhmm}:00+05:30`);
const sec = (ms: number) => Math.floor(ms / 1000);
const MIN1 = 60_000; const MIN5 = 5 * MIN1;
const contract: PdlBfContractInfo = { symbol: "NIFTY26N1024800CE", underlying: "NIFTY", optionType: "CE", strike: 24800, expiry: "2026-11-10", lotSize: 65, tickSize: 0.05 };
// The checks under test are the entry rules: the 4H level and the candle-quality filter are off.
const config = pdlBfConfig({ fourHourEnabled: false, confirmGreenCandle: false, confirmMinBodyPct: 0, confirmMinRelativeVolume: 0 });

/** Previous session on 5-minute candles: PDL 100. */
const previousSession = (): PdlBfCandle[] => Array.from({ length: 75 }, (_, index) => {
  const base = 130 - (index % 10);
  return { time: sec(ist(PREV, "09:15") + index * MIN5), open: base, high: base + 4, low: index === 40 ? 100 : base - 3, close: base + 1, volume: 1000 };
});
const minutes = (items: Array<[number, number, number, number]>): PdlBfCandle[] => items.map(([open, high, low, close], index) => ({ time: sec(ist(DAY, "09:15") + index * MIN1), open, high, low, close, volume: 1000 }));

// 09:16 breaks below 100; 09:17 green close 102 above it (high 103); 09:18 closes 102.5 (above the green
// close, not its high) and is green itself (high 104); 09:19 closes 105.5 above 104; then a rally.
const DAY_1M = minutes([
  [110, 111, 105, 106], [106, 106, 97, 98], [98, 103, 97.5, 102], [102, 104, 101, 102.5], [102.5, 106, 102, 105.5],
  [105.5, 125, 105, 124], [124, 140, 123, 139], [139, 140, 138, 139], [139, 140, 138, 139],
]);

describe("entry-rule comparison on 1-minute candles", () => {
  it("each rule confirms on its own candle and enters on the next candle's open", () => {
    const result = compareEntryRules({ contracts: [{ contract, fiveMinute: previousSession(), oneMinute: DAY_1M }], config });
    expect(result.days).toEqual([DAY]);
    const rule = (key: string) => result.rules.find((item) => item.key === key)!;
    const label = (iso: string) => new Date(Date.parse(iso) + 330 * MIN1).toISOString().slice(11, 16);
    const one = rule("ONE_CANDLE").trades[0];
    expect([label(one.signalTime), label(one.entryTime), one.stop]).toEqual(["09:17", "09:18", 97.5]);
    const close = rule("TWO_CANDLE_CLOSE").trades[0];
    expect([label(close.signalTime), label(close.entryTime), close.stop]).toEqual(["09:18", "09:19", 97.5]);
    // 09:18 is not above the 09:17 high (103); it is itself green, and 09:19 closes above its high (104).
    const high = rule("TWO_CANDLE_HIGH").trades[0];
    expect([label(high.signalTime), label(high.entryTime), high.stop]).toEqual(["09:19", "09:20", 101]);
    for (const trade of [one, close, high]) {
      expect(trade.exitReason).toBe("TARGET_HIT");
      expect(trade.target).toBeCloseTo(trade.entry + 2 * (trade.entry - trade.stop), 1); // PDL 1:2
      expect(trade.netPnl).toBeGreaterThan(0);
    }
    expect(high.entry).toBeCloseTo(105.5 * 1.003, 1); // later entry, tighter stop
    expect(result.rules.map((item) => item.stats.trades)).toEqual([1, 1, 1]);
  });

  it("the pattern resets when the candle after the green one does not close above it", () => {
    const reference = { kind: "PDL" as const, level: 100, source: PREV, from: -Infinity, until: Infinity, riskReward: 2 };
    const day = minutes([[110, 111, 105, 106], [106, 106, 97, 98], [98, 103, 97.5, 102], [102, 102.5, 99, 99.5], [99.5, 100, 98, 99]]);
    expect(twoCandleSignal(day.map((candle) => ({ ...candle, time: candle.time * 1000 })), reference, config, "NIFTY", "CLOSE")).toBeNull();
    // A red candle closing above the level is not the first candle of the pattern.
    const red = minutes([[110, 111, 105, 106], [106, 106, 97, 98], [104, 105, 99, 101], [101, 106, 100.5, 105.8], [105.8, 106, 105, 105.9]]);
    expect(twoCandleSignal(red.map((candle) => ({ ...candle, time: candle.time * 1000 })), reference, config, "NIFTY", "CLOSE")).toMatchObject({ confirmAt: ist(DAY, "09:19") });
  });
});
