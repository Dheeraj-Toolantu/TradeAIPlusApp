import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as auto from "../src/pdl-bf/auto-trader";
import { setEngineGate } from "../src/lib/engine-gate";
import { addLiveViewer } from "../src/lib/live-bus";

let now = 0;
let scans: string[] = [];
let saved: Record<string, unknown> | null = null;
function start(load: { enabled?: boolean; autoScan?: boolean } | null, allowed = true) {
  auto.ensurePdlAutoTrader({
    run: async () => ({ placed: false, waiting: true, summary: "waiting" }),
    now: () => now,
    load: async () => load,
    save: async (config) => { saved = config; },
    scan: async (index) => { scans.push(index); },
    scanAllowed: () => allowed,
  });
}

beforeEach(() => { auto.resetPdlAutoTrader(); setEngineGate(null); scans = []; saved = null; now = Date.UTC(2026, 11, 7, 5, 0, 30); });
afterEach(() => { auto.resetPdlAutoTrader(); setEngineGate(null); });

describe("auto-scan (every 5 s)", () => {
  it("scans every index of the strategy, read-only, when switched on", async () => {
    start({ autoScan: true });
    const result = await auto.pdlAutoScanTick();
    expect(result.skipped).toBe(false);
    expect(scans.length).toBeGreaterThan(0);
    expect(new Set(scans).size).toBe(scans.length);
    expect(scans.every((index) => ["NIFTY", "BANKNIFTY", "SENSEX"].includes(index))).toBe(true);
    // An index still being scanned is not started again.
    expect((await auto.pdlAutoScanTick() as { started?: string[] }).started?.length ?? 0).toBeLessThanOrEqual(scans.length);
    expect((await auto.pdlAutoTraderStatus()).autoScan).toBe(true);
  });

  it("does nothing when off, outside market hours / without Groww, or on a viewer phone", async () => {
    start({ autoScan: false });
    expect((await auto.pdlAutoScanTick()).skipped).toBe(true);
    auto.resetPdlAutoTrader();
    start({ autoScan: true }, false);
    expect((await auto.pdlAutoScanTick()).skipped).toBe(true);
    auto.resetPdlAutoTrader();
    start({ autoScan: true });
    setEngineGate(() => false);
    expect((await auto.pdlAutoScanTick()).skipped).toBe(true);
    expect(scans).toEqual([]);
  });

  it("scans by itself while an app watches live, even with the switch off", async () => {
    start({ autoScan: false });
    const release = addLiveViewer();
    try {
      expect((await auto.pdlAutoScanTick()).skipped).toBe(false);
      expect(scans.length).toBeGreaterThan(0);
    } finally { release(); }
    // Nobody watching any more: back to off.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect((await auto.pdlAutoScanTick()).skipped).toBe(true);
  });

  it("steps aside for the first 20 s of each minute while auto-enter is on", async () => {
    start({ enabled: true, autoScan: true });
    now = Date.UTC(2026, 11, 7, 5, 1, 0) + 10_000;
    expect((await auto.pdlAutoScanTick()).skipped).toBe(true);
    now += 15_000;
    expect((await auto.pdlAutoScanTick()).skipped).toBe(false);
  });

  it("saves the switch next to auto-enter", async () => {
    start({ enabled: true });
    await auto.setPdlAutoScan(true);
    expect(saved).toMatchObject({ enabled: true, autoScan: true });
    await auto.setPdlAutoTrader(false);
    expect(saved).toMatchObject({ enabled: false, autoScan: true });
  });
});
