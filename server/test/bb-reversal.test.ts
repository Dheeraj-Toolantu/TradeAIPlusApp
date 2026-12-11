import { describe, expect, it } from "vitest";
import { adxDi, bollinger, candleRatios, ema, pivots, rsi, sessionVwap, type IndexCandle } from "../src/strategy/bb-indicators";
import { bbReversalConfig, DEFAULT_BB_REVERSAL_CONFIG, evaluateBbReversal, premiumSetupReading, premiumStop, roomToTarget, type BbReversalConfig } from "../src/strategy/bb-reversal";

const MIN = 60_000;
const FIVE = 5 * MIN;
const open = (date: string) => Date.parse(`${date}T09:15:00+05:30`);
const c = (time: number, o: number, h: number, l: number, cl: number, v = 1000): IndexCandle => ({ time, open: o, high: h, low: l, close: cl, volume: v });
const round = (value: number | null | undefined, places = 2) => (value == null ? value : Math.round(value * 10 ** places) / 10 ** places);

describe("indicators (section 3)", () => {
  // Appendix A of the specification.
  const closes = [24510, 24522, 24518, 24530, 24541, 24536, 24528, 24533, 24545, 24550, 24547, 24539, 24532, 24525, 24520, 24512, 24505, 24498, 24490, 24482];
  it("Bollinger Bands reproduce the specification's worked example", () => {
    const bands = bollinger([...closes, 24470, 24496]);
    expect(bands[18]).toBeNull();
    const first = bands[19]!;
    expect([round(first.middle), round(first.sd), round(first.upper), round(first.lower), round(first.bandwidth, 3)]).toEqual([24523.15, 18.49, 24560.14, 24486.16, 0.302]);
    const recovery = bands[21]!;
    expect([round(recovery.lower), round(recovery.middle), round(recovery.upper), round(recovery.percentB, 1), round(recovery.bandwidth, 3)]).toEqual([24475.11, 24519.85, 24564.59, 23.3, 0.365]);
    expect(round((100 * (recovery.bandwidth! - first.bandwidth!)) / first.bandwidth!, 0)).toBe(21);
  });
  it("%B is below 0 for a close under the lower band", () => {
    const bands = bollinger([...closes, 24470]);
    expect(bands[20]!.percentB!).toBeLessThan(0);
  });
  it("Wilder RSI matches the textbook series", () => {
    const series = [44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.1, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61, 46.28, 46.28, 46.0, 46.03, 46.41, 46.22];
    const values = rsi(series, 14);
    expect(values[13]).toBeNull();
    expect([values[14], values[15], values[16], values[17], values[18]].map((value) => round(value))).toEqual([70.46, 66.25, 66.48, 69.35, 66.29]);
  });
  it("EMA is seeded with the simple mean", () => {
    expect(ema([1, 2, 3, 4], 3)).toEqual([null, null, 2, 3]);
  });
  it("session VWAP resets at each IST session and is null without volume", () => {
    const candles = [c(open("2026-12-09"), 10, 12, 8, 10, 100), c(open("2026-12-10"), 20, 22, 18, 20, 100), c(open("2026-12-10") + FIVE, 30, 30, 30, 30, 100), c(open("2026-12-10") + 2 * FIVE, 1, 1, 1, 1, 0)];
    expect(sessionVwap(candles)).toEqual([10, 20, 25, 25]);
    expect(sessionVwap([c(open("2026-12-10"), 1, 2, 0, 1, 0)])).toEqual([null]);
  });
  it("swing pivots are confirmed only after the right-side bars close", () => {
    const lows = [10, 9, 7, 8, 9, 6, 7].map((low, i) => c(i * FIVE, low + 1, low + 2, low, low + 1));
    expect(pivots(lows, "LOW", 2)).toEqual([{ index: 2, price: 7, confirmedAt: 4 }]);
  });
  it("ADX / DI: a steady fall puts −DI on top and ADX up", () => {
    const falling = Array.from({ length: 40 }, (_, i) => c(i * FIVE, 100 - i, 101 - i, 98 - i, 99 - i));
    const last = adxDi(falling, 14).at(-1)!;
    expect(last.minusDi).toBeGreaterThan(last.plusDi);
    expect(last.adx!).toBeGreaterThan(50);
  });
  it("candle ratios", () => {
    expect(candleRatios(c(0, 100, 110, 90, 105))).toEqual({ body: 0.25, lowerWick: 0.5, upperWick: 0.25, closeLocation: 0.75 });
    expect(candleRatios(c(0, 1, 1, 1, 1))).toBeNull();
  });
});

// A previous session around 24500 (PDL 24450, PDH 24514), then a quiet morning and a sweep of the PDL.
const PREV = "2026-12-09";
const TODAY = "2026-12-10";
const previous = Array.from({ length: 75 }, (_, i) => { const m = 24500 + (i % 2 ? 8 : -8); return c(open(PREV) + i * FIVE, m, m + 6, i === 40 ? 24450 : m - 6, m + (i % 2 ? -2 : 2)); });
const morning = Array.from({ length: 12 }, (_, i) => { const m = 24495 + (i % 2 ? 6 : -6); return c(open(TODAY) + i * FIVE, m, m + 5, m - 5, m + (i % 2 ? -1 : 1)); });
const T = open(TODAY) + 12 * FIVE; // 10:15
const levels = { tradingDate: TODAY, previousSessionDate: PREV, previousDayLow: 24450, previousDayHigh: 24514 };
const config = (patch: Partial<BbReversalConfig> = {}) => bbReversalConfig({ ...DEFAULT_BB_REVERSAL_CONFIG, enabled: true, ...patch });
const modes = (patch: Partial<BbReversalConfig["modes"]>) => ({ ...DEFAULT_BB_REVERSAL_CONFIG.modes, ...patch });
/** 10:15 drift down, 10:20 sweep (closes under the lower band), 10:25 reclaim, 10:30 trigger. */
const sweep = [c(T, 24494, 24496, 24465, 24468, 1500), c(T + FIVE, 24468, 24470, 24432, 24436, 3000), c(T + 2 * FIVE, 24436, 24470, 24430, 24466, 3500)];
const run = (today: IndexCandle[], now: number, cfg = config(), extra: { triggerCandles?: IndexCandle[]; triggerIntervalMs?: number } = {}) =>
  evaluateBbReversal({ underlying: "NIFTY", candles: [...previous, ...morning, ...today], levels, now, config: cfg, ...extra });
const ce = (setups: ReturnType<typeof run>) => setups.filter((setup) => setup.side === "CE");

describe("CE: PDL false breakdown (section 4.1)", () => {
  it("sweep → close back above PDL with R1 band re-entry → trigger above the confirmation high", () => {
    const [setup] = ce(run([...sweep, c(T + 3 * FIVE, 24466, 24480, 24462, 24478)], T + 4 * FIVE));
    expect(setup).toMatchObject({ setupId: "PDLBB:NIFTY:CE:2026-12-10:1020", state: "TRIGGERED", levelKind: "PDL", level: 24450, sweepExtreme: 24430, sweepDepth: 20, triggerLevel: 24470, indexStop: 24425, trigger: { time: T + 3 * FIVE, price: 24470 } });
    expect(setup.reading).toMatchObject({ verdict: "SUPPORTS", r1: true, r2: { flag: false, strong: false } });
    expect(setup.reading!.bands!.percentB!).toBeGreaterThan(0);
    expect(setup.reading!.score).toBeGreaterThanOrEqual(35);
    expect(setup.eligible).toBe(true);
  });
  it("waits for the trigger after the confirmation (the reclaim alone is not an entry)", () => {
    const [setup] = ce(run(sweep, T + 3 * FIVE));
    expect(setup.state).toBe("CONFIRMED");
    expect(setup.trigger).toBeNull();
    expect(setup.triggerDeadline).toBe(T + 6 * FIVE);
  });
  it("a 1-minute trigger candle fires inside the bar (live)", () => {
    const minute = [c(T + 3 * FIVE, 24466, 24468, 24462, 24467), c(T + 3 * FIVE + MIN, 24467, 24474, 24466, 24473)];
    const [setup] = ce(run(sweep, T + 3 * FIVE + 2 * MIN, config(), { triggerCandles: minute, triggerIntervalMs: MIN }));
    expect(setup.trigger).toEqual({ time: T + 3 * FIVE + MIN, price: 24470 });
  });
  it("the trigger expires after N bars", () => {
    const flat = [0, 1, 2].map((k) => c(T + (3 + k) * FIVE, 24466, 24469, 24460, 24465));
    const [first] = ce(run([...sweep, ...flat], T + 6 * FIVE));
    expect(first.state).toBe("EXPIRED");
    expect(first.invalidationReason).toMatch(/TRIGGER_EXPIRED/);
  });
  it("a close back below PDL before the trigger invalidates the setup", () => {
    const [first] = ce(run([...sweep, c(T + 3 * FIVE, 24466, 24468, 24440, 24445)], T + 4 * FIVE));
    expect(first.state).toBe("INVALIDATED");
    expect(first.invalidationReason).toMatch(/LEVEL_LOST/);
  });
  it("no reclaim within the configured bars invalidates the sweep", () => {
    const stay = [1, 2, 3].map((k) => c(T + k * FIVE, 24440, 24445, 24430, 24438));
    const [first] = ce(run([sweep[0], ...stay], T + 4 * FIVE, config({ reclaimWithinBars: 2 })));
    expect(first.state).toBe("INVALIDATED");
    expect(first.invalidationReason).toMatch(/NOT_RECLAIMED/);
  });

  // A band walk: three closes ever further under the lower band, then one big reclaim candle.
  const walk = [c(T, 24494, 24496, 24466, 24468, 1500), c(T + FIVE, 24468, 24470, 24436, 24440, 2500), c(T + 2 * FIVE, 24440, 24442, 24405, 24410, 3000), c(T + 3 * FIVE, 24410, 24412, 24375, 24380, 3500), c(T + 4 * FIVE, 24382, 24470, 24376, 24455, 5000)];
  it("R2: a strong band walk is AGAINST; in ADVISORY the setup still confirms, flagged", () => {
    const [setup] = ce(run(walk, T + 5 * FIVE));
    expect(setup.reading).toMatchObject({ verdict: "AGAINST", r2: { flag: true, strong: true } });
    expect(setup.state).toBe("CONFIRMED");
    expect(setup.events.at(-1)!.text).toMatch(/advisory: Bollinger against/);
  });
  it("Bollinger REQUIRED blocks a setup the bands do not support", () => {
    const [setup] = ce(run(walk, T + 5 * FIVE, config({ modes: modes({ bollinger: "REQUIRED" }) })));
    expect(setup.state).toBe("BLOCKED");
    expect(setup.eligible).toBe(false);
    expect(setup.blockReasons[0]).toMatch(/BOLLINGER_REQUIRED/);
  });
  it("Bollinger OFF: the module is not used in the decision", () => {
    const [setup] = ce(run(walk, T + 5 * FIVE, config({ modes: modes({ bollinger: "OFF" }) })));
    expect(setup.state).toBe("CONFIRMED");
    expect(setup.reading!.modules.bollinger).toEqual({ mode: "OFF", pass: null, detail: "off" });
  });
  it("Bollinger REQUIRED passes a supported setup", () => {
    const [setup] = ce(run([...sweep, c(T + 3 * FIVE, 24466, 24480, 24462, 24478)], T + 4 * FIVE, config({ modes: modes({ bollinger: "REQUIRED" }) })));
    expect(setup.state).toBe("TRIGGERED");
  });
  it("a REQUIRED module with no data fails closed", () => {
    const [setup] = ce(run(sweep, T + 3 * FIVE, config({ modes: modes({ relativeStrength: "REQUIRED" }) })));
    expect(setup.state).toBe("BLOCKED");
    expect(setup.blockReasons.join()).toMatch(/RELATIVESTRENGTH_REQUIRED: CE\/PE relative strength has no data/);
  });
  it("the minimum score gate", () => {
    const [setup] = ce(run(sweep, T + 3 * FIVE, config({ minScore: 95 })));
    expect(setup.state).toBe("BLOCKED");
    expect(setup.blockReasons.join()).toMatch(/SCORE_BELOW_MIN/);
  });
  it("too little history is NO_DATA (not a signal)", () => {
    const setups = evaluateBbReversal({ underlying: "NIFTY", candles: [...morning.slice(-8), ...sweep], levels, now: T + 3 * FIVE, config: config() });
    expect(ce(setups)[0]).toMatchObject({ state: "BLOCKED", reading: { verdict: "NO_DATA", score: null } });
  });
});

describe("PE: PDH failed rally (section 4.2) mirrors the CE rules", () => {
  const mirror = (candle: IndexCandle): IndexCandle => ({ ...candle, open: 49_000 - candle.open, high: 49_000 - candle.low, low: 49_000 - candle.high, close: 49_000 - candle.close });
  it("sweep above PDH → close back below → trigger below the confirmation low", () => {
    const candles = [...previous, ...morning, ...sweep, c(T + 3 * FIVE, 24466, 24480, 24462, 24478)].map(mirror);
    const setups = evaluateBbReversal({ underlying: "NIFTY", candles, levels: { ...levels, previousDayLow: 49_000 - 24514, previousDayHigh: 49_000 - 24450 }, now: T + 4 * FIVE, config: config({ sides: ["PE"] }) });
    expect(setups[0]).toMatchObject({ side: "PE", levelKind: "PDH", level: 24550, state: "TRIGGERED", triggerLevel: 24530, indexStop: 24575, trigger: { price: 24530 }, reading: { verdict: "SUPPORTS", r1: true } });
  });
});

describe("R5 room to target and the premium stop (sections 8-9)", () => {
  it("the worked example: Δ 0.5, index 24496", () => {
    const room = roomToTarget({ side: "CE", indexPrice: 24496, bands: { middle: 24519.85, upper: 24564.59, lower: 24475.11 }, delta: 0.5, entry: 120, stop: 112, riskReward: 2 });
    expect(room.roomToMiddle).toBeCloseTo(11.925, 1);
    expect(room).toMatchObject({ roomToOpposite: 34.3, targetDistance: 16, beyondMiddle: true, beyondOpposite: false });
  });
  it("PE uses |delta| and the downward distance", () => {
    const room = roomToTarget({ side: "PE", indexPrice: 24500, bands: { middle: 24480, upper: 24540, lower: 24440 }, delta: -0.4, entry: 100, stop: 90, riskReward: 2 });
    expect(room).toMatchObject({ roomToMiddle: 8, roomToOpposite: 24, targetDistance: 20, beyondOpposite: false });
  });
  it("premium stop: |delta| × the index stop distance, capped by the hard premium loss", () => {
    expect(premiumStop({ entry: 120, delta: 0.5, indexEntry: 24470, indexStop: 24425, maxPremiumLossPct: 30, tick: 0.05 })).toBe(97.5);
    expect(premiumStop({ entry: 120, delta: 0.5, indexEntry: 24470, indexStop: 24300, maxPremiumLossPct: 30, tick: 0.05 })).toBe(84);
  });
});

describe("the Bollinger filter on premium PDL-BF setups", () => {
  it("a CE premium breakdown during the index sweep reads the index lower band", () => {
    const reading = premiumSetupReading({ candles: [...previous, ...morning, ...sweep], optionType: "CE", breakdownTime: T + FIVE + 2 * MIN, confirmedAt: T + 3 * FIVE, config: config() });
    expect(reading).toMatchObject({ side: "CE", verdict: "SUPPORTS", r1: true });
  });
  it("a PE premium setup at the same time reads the upper band (no stretch: neutral)", () => {
    const reading = premiumSetupReading({ candles: [...previous, ...morning, ...sweep], optionType: "PE", breakdownTime: T + FIVE, confirmedAt: T + 3 * FIVE, config: config() });
    expect(reading).toMatchObject({ side: "PE", verdict: "NEUTRAL", r1: false });
  });
});

describe("configuration", () => {
  it("defaults: off, NIFTY, every module ADVISORY, premium filter OFF", () => {
    expect(bbReversalConfig(undefined)).toEqual(DEFAULT_BB_REVERSAL_CONFIG);
    expect(DEFAULT_BB_REVERSAL_CONFIG).toMatchObject({ enabled: false, underlyings: ["NIFTY"], period: 20, stdDev: 2, riskReward: 2, premiumFilter: "OFF" });
    expect(Object.values(DEFAULT_BB_REVERSAL_CONFIG.modes).every((mode) => mode === "ADVISORY")).toBe(true);
  });
  it("clamps numbers and rejects unknown modes", () => {
    const parsed = bbReversalConfig({ enabled: true, period: 1, stdDev: 99, modes: { bollinger: "required", rsi: "maybe" }, premiumFilter: "REQUIRED", sides: ["PE", "XX"], underlyings: ["FOO"] });
    expect(parsed).toMatchObject({ enabled: true, period: 5, stdDev: 5, premiumFilter: "REQUIRED", sides: ["PE"], underlyings: ["NIFTY"] });
    expect(parsed.modes).toMatchObject({ bollinger: "REQUIRED", rsi: "ADVISORY" });
  });
});
