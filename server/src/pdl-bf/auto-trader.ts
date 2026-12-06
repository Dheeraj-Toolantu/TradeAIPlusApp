import { engineAllowed } from "../lib/engine-gate";
import { doc, getDoc, setDoc } from "firebase/firestore";
import { db } from "../lib/firebase";
import { entryOpen, entryWindowLabel } from "../lib/underlyings";
import { pdlBfConfigNow, runPdlBf, type RunResult } from "./runner";

/**
 * Auto-execution of PDL-BF onto the paper Smart Scalper (TradePlusAI apps/web/lib/vwap-auto-trader.ts,
 * PDL-BF path). When it is on, the server runs PDL-BF a few seconds after every 1-minute close for each
 * index in the strategy's list and places a confirmed setup in its entry candle, with no phone open.
 * Off: setups are scanned and shown, not placed.
 *
 * Everything runPdlBf() enforces still applies: the kill switch / safe mode, the entry window, the daily
 * trade cap and loss limit, one strike per index, FIRST_CONFIRMED / ALL, and the 15:30 square-off.
 *
 * The switch is saved in Firestore (settings/pdlBfMobileAutoTrader), separate from the web app's
 * auto-trader switch so the two servers never both place the same setup.
 */
export type AutoEvent = { at: string; index: string; status: "PLACED" | "WAITING" | "BLOCKED" | "IN_TRADE" | "ERROR"; text: string };
export type AutoDeps = {
  run(index: string): Promise<RunResult>;
  now(): number;
  load(): Promise<{ enabled?: boolean; updatedAt?: string | null } | null>;
  save(config: { enabled: boolean; updatedAt: string }): Promise<void>;
};
type State = { enabled: boolean; updatedAt: string | null; loaded: boolean; timer: ReturnType<typeof setTimeout> | null; busy: boolean; deps: AutoDeps | null; lastRunAt: string | null; nextRunAt: string | null; lastPlacedAt: string | null; events: AutoEvent[]; lastByIndex: Record<string, AutoEvent> };

const CONFIG_DOC = ["settings", "pdlBfMobileAutoTrader"] as const;
/** Seconds after each minute's close: the 1-minute candle has to be complete in the feed. */
const AFTER_CLOSE_MS = 6_000;
const holder = globalThis as typeof globalThis & { __tradeaiPdlAutoTrader?: State };
const fresh = (): State => ({ enabled: false, updatedAt: null, loaded: false, timer: null, busy: false, deps: null, lastRunAt: null, nextRunAt: null, lastPlacedAt: null, events: [], lastByIndex: {} });
const state = (holder.__tradeaiPdlAutoTrader ??= fresh());

function defaultDeps(): AutoDeps {
  return {
    run: (index) => runPdlBf(index, { place: true }),
    now: () => Date.now(),
    load: async () => { const snapshot = await getDoc(doc(db, ...CONFIG_DOC)); return snapshot.exists() ? snapshot.data() as { enabled?: boolean } : null; },
    save: async (config) => { await setDoc(doc(db, ...CONFIG_DOC), config); },
  };
}
const deps = () => (state.deps ??= defaultDeps());

function record(event: Omit<AutoEvent, "at">) {
  const full = { ...event, at: new Date(deps().now()).toISOString() };
  state.lastByIndex[event.index] = full;
  const last = state.events[0];
  if (!(last && last.index === full.index && last.status === full.status && last.text === full.text)) state.events = [full, ...state.events].slice(0, 30);
}

async function ensureLoaded() {
  if (state.loaded) return;
  state.loaded = true;
  try { const saved = await deps().load(); state.enabled = Boolean(saved?.enabled); state.updatedAt = saved?.updatedAt ?? null; } catch { state.enabled = false; }
}

/** One pass: every index of the strategy's list inside its entry window. Public for tests. */
export async function pdlAutoTraderTick() {
  if (state.busy) return { skipped: "busy" as const };
  state.busy = true;
  try {
    await ensureLoaded();
    state.lastRunAt = new Date(deps().now()).toISOString();
    if (!state.enabled) return { skipped: "off" as const };
    if (!engineAllowed()) return { skipped: "viewer" as const };
    const now = deps().now();
    const indices = pdlBfConfigNow().underlyings;
    const tradable = indices.filter((index) => entryOpen(index, now));
    for (const index of indices.filter((item) => !tradable.includes(item))) record({ index, status: "BLOCKED", text: `Market closed for new entries (${entryWindowLabel(index)} on trading days)` });
    if (!tradable.length) return { skipped: "hours" as const };
    let placed: string | null = null;
    // PDL-BF runs one strike per index side by side (or only the first-confirmed index; the runner decides).
    for (const index of tradable) {
      const result = await deps().run(index).catch((error: unknown) => ({ placed: false, waiting: false, error: error instanceof Error ? error.message : "run failed", summary: "" }) as RunResult);
      if (result.placed) { state.lastPlacedAt = new Date(deps().now()).toISOString(); placed ??= index; record({ index, status: "PLACED", text: result.summary }); continue; }
      if (result.waiting) { record({ index, status: "WAITING", text: result.summary || "PDL-BF: waiting for a confirmed setup" }); continue; }
      record({ index, status: result.blockedByOpenTrade ? "IN_TRADE" : "BLOCKED", text: result.error ?? "Not placed" });
    }
    return { placed };
  } finally {
    state.busy = false;
  }
}

function schedule() {
  if (state.timer) clearTimeout(state.timer);
  const now = deps().now();
  const next = Math.ceil((now - AFTER_CLOSE_MS) / 60_000) * 60_000 + AFTER_CLOSE_MS;
  const at = next > now ? next : next + 60_000;
  state.nextRunAt = new Date(at).toISOString();
  state.timer = setTimeout(() => { void pdlAutoTraderTick().finally(schedule); }, at - now);
  state.timer.unref?.();
}

/** Start once per server process (idempotent): loads the saved switch and runs after every 1m close. */
export function ensurePdlAutoTrader(injected?: AutoDeps) {
  if (injected) state.deps = injected;
  if (state.timer || (process.env.VITEST && !injected) || process.env.ENGINE === "off") return;
  void ensureLoaded();
  schedule();
}

export async function setPdlAutoTrader(enabled: boolean) {
  await ensureLoaded();
  state.enabled = enabled;
  state.updatedAt = new Date(deps().now()).toISOString();
  record({ index: "ALL", status: enabled ? "WAITING" : "BLOCKED", text: enabled ? `Auto-execution on: confirmed PDL-BF setups on ${pdlBfConfigNow().underlyings.join(", ")} are placed on the paper Smart Scalper` : "Auto-execution off: setups are scanned and shown, not placed" });
  await deps().save({ enabled, updatedAt: state.updatedAt }).catch(() => undefined);
  return pdlAutoTraderStatus();
}

export async function pdlAutoTraderStatus() {
  await ensureLoaded();
  return { enabled: state.enabled, updatedAt: state.updatedAt, running: Boolean(state.timer), lastRunAt: state.lastRunAt, nextRunAt: state.nextRunAt, lastPlacedAt: state.lastPlacedAt, lastByIndex: state.lastByIndex, events: state.events.slice(0, 15) };
}

/** Tests only. */
export function resetPdlAutoTrader() {
  if (state.timer) clearTimeout(state.timer);
  Object.assign(state, fresh());
}
