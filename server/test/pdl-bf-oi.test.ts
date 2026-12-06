import { describe, expect, it } from "vitest";
import { OiRecorder, pointAt, readOi, type OiPoint } from "../src/strategy/pdl-bf-oi";
import { pdlBfConfig } from "../src/strategy/pdl-bf-engine";

const T0 = Date.parse("2026-11-03T09:15:00+05:30");
const MIN = 60_000;
/** OI points at minutes after 09:15: [minute, oi, price]. */
const series = (items: Array<[number, number, number?]>): OiPoint[] => items.map(([minute, oi, price]) => ({ at: T0 + minute * MIN, oi, price: price ?? null }));
const read = (main: OiPoint[], opposite?: OiPoint[], lowMinute: number | null = 10) => readOi({
  optionType: "CE", series: main, opposite: opposite ? { symbol: "NIFTY26N1024800PE", optionType: "PE", series: opposite } : null,
  breakdownAt: T0 + 5 * MIN, lowAt: lowMinute === null ? null : T0 + lowMinute * MIN, confirmAt: T0 + 15 * MIN, thresholdPct: 2, toleranceMs: 6 * MIN, now: T0 + 15 * MIN,
});

describe("OI reading of a breakdown failure", () => {
  it("price up with OI down on the recovery is short covering: supports the entry", () => {
    const reading = read(series([[5, 100_000], [10, 104_000], [15, 96_000]]));
    expect(reading).toMatchObject({ pattern: "SHORT_COVERING", verdict: "SUPPORTS", oiChangePct: -4, dipOiChangePct: 4, recoveryOiChangePct: -7.7 });
    expect(reading.label).toBe("Short covering · CE OI −4.0%");
  });
  it("OI up on the recovery after a flat dip is long buildup: supports", () => {
    expect(read(series([[5, 100_000], [10, 100_500], [15, 106_000]]))).toMatchObject({ pattern: "LONG_BUILDUP", verdict: "SUPPORTS" });
  });
  it("OI up in the dip and still up on the recovery: writers still adding, against", () => {
    expect(read(series([[5, 100_000], [10, 106_000], [15, 112_000]]))).toMatchObject({ pattern: "WRITERS_ADDING", verdict: "AGAINST" });
  });
  it("a change smaller than the threshold is flat: neutral", () => {
    expect(read(series([[5, 100_000], [10, 100_500], [15, 101_000]]))).toMatchObject({ pattern: "FLAT", verdict: "NEUTRAL" });
  });
  it("same-candle confirmation (no separate low): the whole window decides", () => {
    expect(read(series([[5, 100_000], [15, 95_000]]), undefined, null)).toMatchObject({ pattern: "SHORT_COVERING", dipOiChangePct: null, recoveryOiChangePct: -5 });
  });
  it("no OI near the breakdown or the confirmation: no data", () => {
    const reading = read(series([[40, 100_000]]));
    expect(reading).toMatchObject({ verdict: "NO_DATA", pattern: "NO_DATA", oiChangePct: null });
    expect(reading.label).toBe("OI not available");
  });
  it("opposite option: writers adding while its price falls supports; both premiums up is an IV spike (against)", () => {
    const main = series([[5, 100_000], [10, 100_000], [15, 95_000]]);
    const writing = read(main, series([[5, 80_000, 120], [15, 86_000, 110]]));
    expect(writing).toMatchObject({ verdict: "SUPPORTS", opposite: { pattern: "WRITING", oiChangePct: 7.5, priceChangePct: -8.3 }, ivSpike: false });
    expect(writing.label).toBe("Short covering · CE OI −5.0% · PE OI +7.5% (writing)");
    const spike = read(main, series([[5, 80_000, 100], [15, 80_500, 108]]));
    expect(spike).toMatchObject({ verdict: "AGAINST", ivSpike: true });
    expect(spike.label).toMatch(/IV spike: PE premium \+8.0% too/);
  });
  it("pointAt takes the point at or before the time, else the first after, within the tolerance", () => {
    const points = series([[4, 1], [7, 2]]);
    expect(pointAt(points, T0 + 5 * MIN, 2 * MIN)?.oi).toBe(1);
    expect(pointAt(points, T0 + 3 * MIN, 2 * MIN)?.oi).toBe(1);
    expect(pointAt(points, T0 + 20 * MIN, 2 * MIN)).toBeNull();
  });
  it("the recorder samples the chain and merges candle OI (taken at each candle's close)", () => {
    const recorder = new OiRecorder(15_000);
    recorder.record("X", T0, 100, 50);
    recorder.record("X", T0 + 5_000, 101, 51); // inside 15 s: replaces the last sample
    recorder.record("X", T0 + 20_000, 102, 52);
    recorder.record("X", T0 + 40_000, 0, 52); // no OI: ignored
    const merged = recorder.get("X", [{ time: T0 - 5 * MIN, close: 49, oi: 99 }, { time: T0, close: 50 }], 5 * MIN);
    expect(merged.map((point) => [point.at - T0, point.oi])).toEqual([[0, 99], [0, 101], [20_000, 102]]);
  });
  it("config: per-index OI mode, advisory by default; bad values fall back", () => {
    expect(pdlBfConfig().oiConfirmation).toEqual({ NIFTY: "ADVISORY", BANKNIFTY: "ADVISORY", SENSEX: "ADVISORY" });
    expect(pdlBfConfig({ oiConfirmation: { NIFTY: "required", BANKNIFTY: "OFF", SENSEX: "nonsense" } as never }).oiConfirmation).toEqual({ NIFTY: "REQUIRED", BANKNIFTY: "OFF", SENSEX: "ADVISORY" });
    expect(pdlBfConfig({ oiMinChangePct: 500 }).oiMinChangePct).toBe(50);
  });
});
