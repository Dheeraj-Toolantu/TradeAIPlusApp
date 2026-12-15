import "./env";
import { Capacitor } from "@capacitor/core";
import { setGrowwFetch } from "../../../server/src/groww/http";
import { setEngineGate } from "../../../server/src/lib/engine-gate";
import { configurePdlBfRunner } from "../../../server/src/pdl-bf/runner";
import { ensureScalperMonitor } from "../../../server/src/pdl-bf/scalper-monitor";
import { ensurePdlAutoTrader, setPdlAutoScan, setPdlAutoTrader } from "../../../server/src/pdl-bf/auto-trader";
import { ensureSweepAuto } from "../../../server/src/sweep/runner";
import { growwConfigured, marketOpenIst } from "../../../server/src/groww/groww-transport";
import { requireAllThree, tokenExpiry, validateGrowwInput } from "../../../server/src/lib/groww-credentials";
import { ApiError, pdlBfAction, pdlBfDashboardPayload, pdlBfJournalCsv } from "../../../server/src/api";
import { addLiveViewer, onLive, throttled } from "../../../server/src/lib/live-bus";
import { deviceGroww, saveDeviceGroww } from "./env";
import { nativeFetch } from "./native-http";
import { leaseHeld, leaseStatus, startLease, takeOverLease } from "./lease";
import { keepScreenOn } from "./keep-awake";

/**
 * The Android app's engine: the SAME PDL-BF engine as the server (server/src), running on the phone
 * while the app is open. Groww over native HTTP; the shared Firestore database; one trading phone at a
 * time (lease). Answers the same dashboard / actions as the server's /api/pdl-bf.
 */
let started = false;
function start() {
  if (started) return;
  started = true;
  setGrowwFetch(nativeFetch);
  setEngineGate(leaseHeld);
  configurePdlBfRunner({});
  startLease();
  ensureScalperMonitor();
  ensurePdlAutoTrader();
  // Sweep Reversal: every enabled index after each 1-minute close, only on the trading phone (lease).
  ensureSweepAuto(() => leaseHeld() && marketOpenIst() && growwConfigured());
}

function credentials() {
  const saved = deviceGroww();
  return {
    groww: {
      configured: Boolean(saved), source: saved ? "device" as const : null, keyHint: saved ? (saved.apiKey || saved.accessToken || "").slice(-4) : null,
      updatedAt: saved?.updatedAt ?? null, canSave: true,
      hasToken: Boolean(saved?.accessToken), tokenExpiresAt: saved?.accessToken ? tokenExpiry(saved.accessToken) : null, hasKey: Boolean(saved?.apiKey && saved.apiSecret),
    },
    accessCode: { set: false, source: null, updatedAt: null },
  };
}

export async function localDashboard() {
  start();
  const payload = await pdlBfDashboardPayload({ engineOn: leaseHeld(), scan: true });
  void keepScreenOn(payload.autoTrader.enabled && leaseHeld());
  return { ...payload, credentials: credentials(), device: leaseStatus() };
}

export async function localAction(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  start();
  try {
    if (body.action === "credentials") {
      if (body.clear === true) saveDeviceGroww(null);
      else {
        let checked: ReturnType<typeof validateGrowwInput>;
        try { checked = validateGrowwInput(body); } catch (error) { throw new ApiError(400, error instanceof Error ? error.message : "Invalid Groww credentials"); }
        // A new token alone keeps the saved key / secret (they renew the token when it expires).
        const previous = deviceGroww();
        const keepPair = !checked.apiKey && previous?.apiKey && previous.apiSecret;
        const values = {
          apiKey: checked.apiKey || (keepPair ? previous.apiKey : undefined), apiSecret: checked.apiSecret || (keepPair ? previous.apiSecret : undefined),
          accessToken: checked.accessToken || previous?.accessToken,
        };
        try { requireAllThree(values); } catch (error) { throw new ApiError(400, error instanceof Error ? error.message : "Enter all three"); }
        saveDeviceGroww({ ...values, updatedAt: new Date().toISOString() });
      }
      return { credentials: credentials(), summary: body.clear === true ? "Groww credentials removed from this phone" : "Groww credentials saved on this phone" };
    }
    if (body.action === "revealGroww") {
      // The values already live on this phone; they never leave it.
      const saved = deviceGroww();
      return { groww: { accessToken: saved?.accessToken ?? "", apiKey: saved?.apiKey ?? "", apiSecret: saved?.apiSecret ?? "" } };
    }
    if (body.action === "takeOver") {
      const status = await takeOverLease();
      return { device: status, summary: status.thisDevice ? "This phone is now the trading engine" : "Could not take over (no connection to the database)" };
    }
    // The trading switch is shared (Firestore): any phone may flip it; the engine phone acts on it.
    if (body.action === "auto") return await setPdlAutoTrader(body.enabled === true) as unknown as Record<string, unknown>;
    if (body.action === "autoScan") return await setPdlAutoScan(body.enabled === true) as unknown as Record<string, unknown>;
    return await pdlBfAction(body, { engineOn: leaseHeld() });
  } catch (error) {
    throw error instanceof Error ? error : new Error("Request failed");
  }
}


export const localJournalCsv = () => { start(); return pdlBfJournalCsv(); };
export const isNativeApp = () => Capacitor.isNativePlatform();

/**
 * Real-time updates on the phone: the engine runs in this app, so its live bus is subscribed directly
 * (no socket). While subscribed the phone counts as a live viewer: it scans every index by itself.
 */
export function localSubscribe(onData: (dashboard: Awaited<ReturnType<typeof localDashboard>>) => void) {
  start();
  const release = addLiveViewer();
  const push = throttled(async () => { onData(await localDashboard()); });
  const stop = onLive(() => push());
  // Heartbeat: clocks and P&L stay fresh, and a viewer phone (no lease) still refreshes its scanner.
  const timer = setInterval(() => push(), 10_000);
  push();
  return () => { clearInterval(timer); push.cancel(); stop(); release(); };
}
