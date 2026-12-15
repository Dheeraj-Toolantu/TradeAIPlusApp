import { collection, doc, getDoc, getDocs, limit, orderBy, query, setDoc } from "firebase/firestore";
import { db } from "../lib/firebase";
import {
  evaluate, istDateOf, istMinutesOf, istTimeLabel, lastCompletedStart, manageUnderlyingStop, minutesToHhmm, normaliseCandles, REF_NAMES, round2, sweepConfig,
  isSweepIndex, SWEEP_INDEXES, SWEEP_INDEX_POINTS,
  type Candidate, type Candle, type Evaluation, type SweepConfig, type SweepIndex, type SweepPoints,
} from "../strategy/sweep-reversal/sweep-reversal-engine";
import { selectOption, selectorConfig, type OptionRow, type SelectionResult, type SelectorConfig, type VixReading } from "../strategy/sweep-reversal/option-selector";
import { optionCharges } from "../strategy/pdl-bf-engine";
import { MOBILE_SWEEP_TAG, onScalperExit, valueOption, type PositionView, type ScalperContract, type ScalperPlan } from "../paper/smart-scalper";
import { readSafeModeState } from "../lib/safe-mode";
import { getScalper } from "../lib/scalper-instance";
import { ensureScalperMonitor } from "../pdl-bf/scalper-monitor";
import { optionChain } from "../groww/market-data";
import { indexCandles, indiaVix } from "../groww/index-data";
import { emitLive } from "../lib/live-bus";

/**
 * Sweep Reversal (SWEEP_REV) runner for TradeAI+ mobile, ported from TradePlusAI
 * apps/web/lib/sweep-reversal/runner.ts (paper path) and extended to NIFTY, BANKNIFTY and SENSEX:
 *  1. reads the index's 5m candles (near-month futures volume), its option chain (spot = live index
 *     price) and India VIX;
 *  2. replays the strategy (sweep-reversal-engine) over today's completed candles;
 *  3. manages open Sweep Reversal trades on the index: breakeven at +1R, ATR trail from +1.5R (tighten
 *     only), the strategy's own end-of-day exit; the Scalper monitor exits on the index stop / target;
 *  4. for an ENTRY_READY candidate (and only with `place`): daily limits (per index), cooldown, one
 *     Sweep position per index, the VIX / Greeks strike selection, a chain refresh with re-selection
 *     right before the order, and a paper BUY on the Smart Scalper.
 * Paper only: no real-money orders. PDL-BF positions run side by side (they never block a Sweep entry).
 *
 * Firestore: sweepRevMobileJournal / sweepRevMobileDecisions / settings/sweepRevMobileConfig, separate
 * from the TradePlusAI web app's NIFTY Sweep Reversal so neither changes the other's configuration.
 */

export type ChainRow = ScalperContract & { gamma?: number; vega?: number; freezeQuantity?: number };
export type ChainSnapshot = { spot: number; expiry: string; contracts: ChainRow[]; updatedAt: number };
export type SweepStore = {
  loadConfig(): Promise<Record<string, unknown> | null>;
  saveConfig(config: unknown, history: unknown[]): Promise<void>;
  listJournal(max: number): Promise<Array<Record<string, unknown>>>;
  saveJournal(tradeId: string, entry: Record<string, unknown>, merge?: boolean): Promise<void>;
  saveDecision(id: string, decision: Record<string, unknown>): Promise<void>;
};
export type SweepDeps = {
  candles(underlying: SweepIndex): Promise<{ candles: Candle[]; delayed: boolean; volumeSource: string | null }>;
  chain(underlying: SweepIndex): Promise<ChainSnapshot | null>;
  vix(): Promise<VixReading | null>;
  now(): number;
  safety(): { blocked: string | null };
  store: SweepStore;
};
export type SweepSettings = {
  /** Shared rules (ATR units, gates, limits, times); the index-point parameters come from `points`. */
  strategy: SweepConfig;
  points: Record<SweepIndex, SweepPoints>;
  selector: SelectorConfig;
  /** Indexes scanned (and, with auto-enter, traded). */
  indexes: Record<SweepIndex, boolean>;
  /** Place ENTRY_READY setups on the paper Scalper automatically (else scan only). */
  autoEnter: boolean;
};
export type SweepDecision = { at: string; index: SweepIndex | "ALL"; id: string; direction?: string; tags?: string[]; status: "ACCEPTED" | "REJECTED" | "WAITING" | "BLOCKED" | "EXITED" | "INFO"; code: string | null; text: string };
export type SweepJournalEntry = {
  tradeId: string; index: SweepIndex; candidateId: string; setupIds: string[]; tradingDate: string; configVersion: string; direction: "CALL" | "PUT"; families: string[]; tags: string[]; confluence: boolean;
  entryTime: string; status: "OPEN" | "CLOSED";
  underlying: { entry: number; stop: number; initialStop: number; target: number; risk: number; rewardRisk: number | null; availableMove: number | null; availableMoveAtr: number | null; atr: number; obstacle: string | null; level: number; reference: string; sweepExtreme: number | null; sweepRatio: number | null; signalTime: string | null };
  option: { symbol: string; strike: number; optionType: "CE" | "PE"; expiry: string; lots: number; quantity: number; entryPrice: number; premiumStop: number; premiumTarget: number; maxLoss: number };
  selection: { regime: string | null; vix: number | null; deltaBand: [number, number] | null; objective: string; reason: string; selected: unknown; candidates: unknown[]; refreshedSymbolChanged: boolean };
  exitTime?: string; exitPrice?: number; exitReason?: string; netPnl?: number; underlyingStage?: string;
};
export type SweepRunResult = { placed: boolean; waiting: boolean; blockedByOpenTrade?: boolean; error?: string; summary: string; position?: PositionView; reasons?: string[] };

type IndexState = { evaluation: Evaluation | null; lastSelection: SelectionResult | null; lastScanAt: number | null; dataIssue: string | null; lastExitAt: number | null; volumeSource: string | null; lastResult: { at: string; status: string; text: string } | null };
type State = {
  deps: SweepDeps | null; settings: SweepSettings; loaded: boolean; history: Array<{ at: string; settings: SweepSettings }>;
  date: string; journal: Map<string, SweepJournalEntry>; journalLoaded: boolean; vix: VixReading | null; decisions: SweepDecision[]; lastCodes: Map<string, string>;
  byIndex: Record<SweepIndex, IndexState>; timer: ReturnType<typeof setTimeout> | null; busy: boolean; nextRunAt: string | null;
};

const JOURNAL = "sweepRevMobileJournal";
const DECISIONS = "sweepRevMobileDecisions";
const CONFIG_DOC = ["settings", "sweepRevMobileConfig"] as const;
const RULE = "SWEEP_REV" as const;
/** Seconds after each minute's close (as the PDL-BF auto-trader). */
const AFTER_CLOSE_MS = 8_000;

const clean = <T>(value: T): T => JSON.parse(JSON.stringify(value ?? null)) as T;
export const firestoreSweepStore: SweepStore = {
  loadConfig: async () => { const snapshot = await getDoc(doc(db, ...CONFIG_DOC)); return snapshot.exists() ? (snapshot.data().config as Record<string, unknown>) ?? null : null; },
  saveConfig: async (config, history) => { await setDoc(doc(db, ...CONFIG_DOC), clean({ config, history: history.slice(0, 20), updatedAt: new Date().toISOString() })); },
  listJournal: async (max) => (await getDocs(query(collection(db, JOURNAL), orderBy("entryTime", "desc"), limit(max)))).docs.map((item) => item.data() as Record<string, unknown>),
  saveJournal: async (tradeId, entry, merge = false) => { await setDoc(doc(db, JOURNAL, tradeId), clean(entry), { merge }); },
  saveDecision: async (id, decision) => { await setDoc(doc(db, DECISIONS, id.replace(/[/]/g, "_")), clean(decision)); },
};

const blankIndex = (): IndexState => ({ evaluation: null, lastSelection: null, lastScanAt: null, dataIssue: null, lastExitAt: null, volumeSource: null, lastResult: null });
export const defaultSweepSettings = (): SweepSettings => ({
  strategy: sweepConfig(), points: { ...SWEEP_INDEX_POINTS }, selector: selectorConfig(),
  indexes: { NIFTY: true, BANKNIFTY: true, SENSEX: true }, autoEnter: false,
});
const fresh = (): State => ({
  deps: null, settings: defaultSweepSettings(), loaded: false, history: [], date: "", journal: new Map(), journalLoaded: false, vix: null, decisions: [], lastCodes: new Map(),
  byIndex: { NIFTY: blankIndex(), BANKNIFTY: blankIndex(), SENSEX: blankIndex() }, timer: null, busy: false, nextRunAt: null,
});
const holder = globalThis as typeof globalThis & { __tradeaiSweepRev?: State };
const state = (holder.__tradeaiSweepRev ??= fresh());
const norm = (value: string) => value.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();

/** The strategy configuration of one index: the shared rules with that index's point parameters. */
export function sweepConfigFor(index: SweepIndex, settings: SweepSettings = state.settings): SweepConfig {
  return sweepConfig({ ...settings.strategy, ...settings.points[index], underlying: index } as Record<string, unknown>);
}

// ---- data -------------------------------------------------------------------------------------------
const candleCache = new Map<SweepIndex, { candles: Candle[]; volumeSource: string | null; fetchedAt: number }>();
function defaultDeps(): SweepDeps {
  return {
    candles: async (underlying) => {
      const now = Date.now();
      const cached = candleCache.get(underlying);
      const expected = lastCompletedStart(now);
      const latest = cached?.candles.at(-1)?.time ?? 0;
      const latestMs = latest > 1e12 ? latest : latest * 1000;
      // A new 5m candle is due (or the cache is old): fetch; otherwise reuse (Groww request budget).
      if (!cached || (latestMs < expected && now - cached.fetchedAt > 10_000) || now - cached.fetchedAt > 5 * 60_000) {
        const history = await indexCandles(underlying, now - 7 * 86_400_000, now, "live");
        candleCache.set(underlying, { candles: history.candles, volumeSource: history.volumeSource, fetchedAt: now });
      }
      const value = candleCache.get(underlying)!;
      return { candles: value.candles, delayed: false, volumeSource: value.volumeSource };
    },
    chain: async (underlying) => {
      const chain = await optionChain(underlying).catch(() => null);
      if (!chain || !chain.contracts.length || !(chain.spot > 0)) return null;
      return { spot: chain.spot, expiry: chain.expiry, contracts: chain.contracts.map((row) => ({ ...row, expiry: row.expiry || chain.expiry })), updatedAt: Date.parse(chain.updatedAt) || Date.now() };
    },
    vix: indiaVix,
    now: () => Date.now(),
    safety: () => { const safety = readSafeModeState(); return { blocked: safety.killSwitch ? `KILL_SWITCH_ACTIVE: ${safety.killSwitchReason}` : safety.safeMode ? `SAFE_MODE_ACTIVE: ${safety.safeModeReason}` : null }; },
    store: firestoreSweepStore,
  };
}
const deps = () => (state.deps ??= defaultDeps());

function decide(input: Omit<SweepDecision, "at">, persist = true) {
  // Only changes are news: the same id with the same code and text is not logged again.
  const key = `${input.index}|${input.id}`;
  const value = `${input.status}|${input.code ?? ""}|${input.text}`;
  if (state.lastCodes.get(key) === value) return;
  state.lastCodes.set(key, value);
  const full: SweepDecision = { ...input, at: new Date(deps().now()).toISOString() };
  state.decisions = [full, ...state.decisions].slice(0, 300);
  if (persist) void deps().store.saveDecision(`${input.index}:${input.id}:${full.at}`, { ...full, configVersion: state.settings.strategy.version }).catch(() => undefined);
}

function parseSettings(saved: Record<string, unknown>): SweepSettings {
  const d = defaultSweepSettings();
  const points = (saved.points ?? {}) as Record<string, Partial<SweepPoints>>;
  const indexes = (saved.indexes ?? {}) as Record<string, unknown>;
  return {
    strategy: sweepConfig((saved.strategy ?? {}) as Record<string, unknown>),
    points: Object.fromEntries(SWEEP_INDEXES.map((index) => {
      const parsed = sweepConfig({ underlying: index, ...(points[index] ?? {}) });
      return [index, { triggerBufferPoints: parsed.triggerBufferPoints, maxRiskPoints: parsed.maxRiskPoints, breakevenBufferPoints: parsed.breakevenBufferPoints }];
    })) as Record<SweepIndex, SweepPoints>,
    selector: selectorConfig((saved.selector ?? {}) as Record<string, unknown>),
    indexes: Object.fromEntries(SWEEP_INDEXES.map((index) => [index, typeof indexes[index] === "boolean" ? indexes[index] : d.indexes[index]])) as Record<SweepIndex, boolean>,
    autoEnter: saved.autoEnter === true,
  };
}

async function ensureSettings() {
  if (state.loaded) return;
  state.loaded = true;
  try { const saved = await deps().store.loadConfig(); if (saved) state.settings = parseSettings(saved); } catch { /* defaults */ }
}
async function ensureJournal() {
  if (state.journalLoaded) return;
  state.journalLoaded = true;
  try { for (const entry of await deps().store.listJournal(300)) state.journal.set(String(entry.tradeId), entry as unknown as SweepJournalEntry); } catch { /* the scalper's setup ids still prevent a double entry */ }
}

function rollDay(now: number) {
  const today = istDateOf(now);
  if (state.date === today) return;
  state.date = today;
  state.lastCodes.clear();
  for (const index of SWEEP_INDEXES) state.byIndex[index] = { ...blankIndex(), volumeSource: state.byIndex[index].volumeSource };
}

/** Setup ids traded today on this index and their exit times (one trade per sweep event; cooldown). */
function tradedToday(index: SweepIndex): Record<string, { exitAt: number | null }> {
  const out: Record<string, { exitAt: number | null }> = {};
  for (const entry of state.journal.values()) {
    if (entry.tradingDate !== state.date || (entry.index ?? "NIFTY") !== index) continue;
    for (const id of entry.setupIds) out[id] = { exitAt: entry.exitTime ? Date.parse(entry.exitTime) : null };
  }
  return out;
}

const optionRows = (chain: ChainSnapshot): OptionRow[] => chain.contracts.map((row) => ({
  symbol: row.symbol, optionType: row.contract === "PUT" ? "PE" : "CE", strike: row.strike, expiry: row.expiry, premium: row.premium, bid: row.bid, ask: row.ask, volume: row.volume, openInterest: row.openInterest,
  iv: row.iv, delta: row.delta, gamma: row.gamma, theta: row.theta, vega: row.vega, lotSize: row.lotSize, tickSize: row.tickSize || 0.05,
}));

/** Index management of open Sweep Reversal trades: breakeven / ATR trail (tighten only) and the EOD exit. */
async function manageOpen(index: SweepIndex, config: SweepConfig, evaluation: Evaluation | null, candles: Candle[], chain: ChainSnapshot | null, now: number) {
  const scalper = getScalper();
  const open = (await scalper.snapshot()).positions.filter((position) => position.status === "OPEN" && position.trail?.rule === RULE && position.underlying === index);
  if (!open.length) return;
  if (istMinutesOf(now) >= config.exitMinutes) {
    await scalper.exit(index, open.map((position) => position.id), chain?.contracts ?? [], `EOD_EXIT_${minutesToHhmm(config.exitMinutes).replace(":", "_")}`);
    decide({ index, id: `EOD:${state.date}`, status: "EXITED", code: null, text: `End-of-day exit at ${minutesToHhmm(config.exitMinutes)} IST: ${open.map((position) => position.label).join(", ")}` });
    return;
  }
  if (!evaluation?.ok) return;
  const cutoff = lastCompletedStart(now);
  for (const position of open) {
    const entry = state.journal.get(position.id);
    if (!entry || !position.spot) continue;
    const opened = Date.parse(position.openedAt);
    const since = candles.filter((candle) => candle.time >= Math.floor(opened / 300_000) * 300_000 && candle.time <= cutoff);
    const managed = manageUnderlyingStop({ direction: entry.direction, entry: entry.underlying.entry, initialStop: entry.underlying.initialStop, currentStop: position.spot.stop, candlesSinceEntry: since, atr: evaluation.snapshot.atr, config });
    const stage = managed.stage === "TRAILING" ? "TRAILING" : managed.stage === "BREAKEVEN" ? "BREAKEVEN" : "INITIAL";
    const result = await scalper.adjustUnderlyingStop(position.id, { stop: managed.stop, stage });
    if (result.changed) {
      entry.underlying.stop = result.position?.spot?.stop ?? managed.stop;
      entry.underlyingStage = stage;
      void deps().store.saveJournal(entry.tradeId, { underlying: entry.underlying, underlyingStage: stage }, true).catch(() => undefined);
      decide({ index, id: `MANAGE:${position.id}`, status: "INFO", code: null, direction: entry.direction, text: `${position.label}: ${index} stop ${entry.underlying.stop} (${stage.toLowerCase()}) · ${managed.note}` });
      emitLive("positions");
    }
  }
}

/** Today's Sweep Reversal results on one index (its daily limits). */
function journalStats(index: SweepIndex) {
  const today = [...state.journal.values()].filter((entry) => entry.tradingDate === state.date && (entry.index ?? "NIFTY") === index).sort((a, b) => Date.parse(a.entryTime) - Date.parse(b.entryTime));
  const closed = today.filter((entry) => entry.status === "CLOSED");
  let consecutiveLosses = 0;
  for (const entry of closed) consecutiveLosses = (entry.netPnl ?? 0) < 0 ? consecutiveLosses + 1 : 0;
  return { trades: today.length, realized: round2(closed.reduce((sum, entry) => sum + (entry.netPnl ?? 0), 0)), consecutiveLosses };
}

/**
 * One pass for one index. With `place`, an ENTRY_READY candidate that clears every limit and the strike
 * selection is bought on the paper Scalper.
 */
export async function runSweepReversal(underlyingInput: string, options: { place: boolean } = { place: true }): Promise<SweepRunResult> {
  const underlying = underlyingInput.toUpperCase();
  if (!isSweepIndex(underlying)) return { placed: false, waiting: false, error: "Sweep Reversal trades NIFTY, BANKNIFTY or SENSEX options.", summary: "" };
  const index: SweepIndex = underlying;
  await ensureSettings();
  await ensureJournal();
  const now = deps().now();
  rollDay(now);
  const slot = state.byIndex[index];
  slot.lastScanAt = now;
  const config = sweepConfigFor(index);
  const { selector } = state.settings;
  const [history, chain, vix] = await Promise.all([
    deps().candles(index).catch(() => ({ candles: [] as Candle[], delayed: true, volumeSource: null })),
    deps().chain(index).catch(() => null),
    deps().vix().catch(() => null),
  ]);
  if (vix) state.vix = vix;
  slot.volumeSource = history.volumeSource;
  const candles = normaliseCandles(history.candles);
  const chainFresh = Boolean(chain && now - chain.updatedAt <= selector.maxQuoteAgeSeconds * 1000);
  const ltp = chain && chainFresh ? { price: chain.spot, at: chain.updatedAt } : null;
  const evaluation = evaluate({ candles, now, config, ltp, traded: tradedToday(index) });
  slot.evaluation = evaluation;
  const dataIssue = history.delayed ? "REJ_DATA_STALE: no index candles from Groww" : evaluation.dataIssue;
  if (dataIssue !== slot.dataIssue) { slot.dataIssue = dataIssue; decide({ index, id: "FEED", status: dataIssue ? "BLOCKED" : "INFO", code: dataIssue ? "REJ_DATA_STALE" : null, text: dataIssue ?? "Market data healthy: entries enabled" }); }
  for (const setup of evaluation.setups) if (setup.state !== "IDLE") decide({ index, id: setup.setupId, direction: setup.direction, tags: [setup.kind], status: setup.state === "REJECTED" || setup.state === "INVALIDATED" || setup.state === "EXPIRED" ? "REJECTED" : "WAITING", code: setup.code, text: `${setup.family} ${setup.state}: ${setup.reason}` }, setup.state !== "SWEEP_WATCH");
  if (evaluation.fourHourDisabled) decide({ index, id: `4H:${state.date}`, status: "INFO", code: "REJ_DATA_STALE", text: `4H setups disabled: ${evaluation.fourHourDisabled} (daily PDL / PDH setups continue)` });

  await manageOpen(index, config, evaluation, candles, chain, now).catch((error: unknown) => console.warn("Sweep Reversal management failed:", error instanceof Error ? error.message : error));

  if (!evaluation.ok) return { placed: false, waiting: false, error: evaluation.reason ?? "Evaluation failed", summary: "" };
  const ready = evaluation.candidates.filter((candidate) => candidate.feasibility.ok).sort((a, b) => (b.feasibility.rewardRisk ?? 0) - (a.feasibility.rewardRisk ?? 0));
  for (const candidate of evaluation.candidates.filter((item) => !item.feasibility.ok)) decide({ index, id: candidate.candidateId, direction: candidate.direction, tags: candidate.tags, status: "REJECTED", code: candidate.feasibility.code, text: `${candidate.families.join(" + ")}: ${candidate.feasibility.reason}` });
  const watching = evaluation.setups.filter((setup) => ["SWEEP_WATCH", "RECLAIM_PENDING", "CONFIRMATION"].includes(setup.state));
  const levels = evaluation.levels;
  const fourLow = evaluation.references.filter((ref) => ref.kind === "P4HL").at(-1);
  const fourHigh = evaluation.references.filter((ref) => ref.kind === "P4HH").at(-1);
  const waitText = `Sweep Reversal ${index}: PDL ${levels?.pdl ?? "--"} / PDH ${levels?.pdh ?? "--"}${fourLow ? ` · 4H ${fourLow.level}-${fourHigh?.level ?? "--"}` : ""} · ${watching.length ? watching.map((setup) => `${setup.family} ${setup.state.toLowerCase()}`).join(", ") : "no active sweep"}`;
  if (!ready.length) return { placed: false, waiting: true, summary: waitText };
  if (!options.place) return { placed: false, waiting: true, summary: `${waitText}; ${ready.length} entry-ready setup(s) (auto-enter is off)` };

  const block = (code: string, text: string, extra: Partial<SweepRunResult> = {}): SweepRunResult => {
    for (const candidate of ready) decide({ index, id: candidate.candidateId, direction: candidate.direction, tags: candidate.tags, status: "BLOCKED", code, text });
    return { placed: false, waiting: false, error: text, summary: "", ...extra };
  };
  if (dataIssue) return block("REJ_DATA_STALE", `Entry blocked: ${dataIssue}`);
  if (!chain || !chainFresh) return block("REJ_DATA_STALE", "Entry blocked: option chain unavailable or stale");
  const safety = deps().safety().blocked;
  if (safety) return block("REJ_DAILY_LIMIT", `Entry blocked: ${safety}`);
  const minutes = istMinutesOf(now);
  if (minutes < config.entryStartMinutes || minutes >= config.entryEndMinutes) return block("REJ_OUTSIDE_WINDOW", `Outside the entry window ${minutesToHhmm(config.entryStartMinutes)}-${minutesToHhmm(config.entryEndMinutes)} IST`);
  const scalper = getScalper();
  const stats = journalStats(index);
  if (stats.trades >= config.maxTradesPerDay) return block("REJ_DAILY_LIMIT", `Daily trade limit reached on ${index} (${stats.trades}/${config.maxTradesPerDay})`);
  if (stats.realized <= -config.maxDailyLoss) return block("REJ_DAILY_LIMIT", `Daily loss limit reached on ${index} (₹${-stats.realized} of ₹${config.maxDailyLoss})`);
  if (stats.consecutiveLosses >= config.maxConsecutiveLosses) return block("REJ_DAILY_LIMIT", `${stats.consecutiveLosses} consecutive losses on ${index} today (max ${config.maxConsecutiveLosses})`);
  if (slot.lastExitAt && now - slot.lastExitAt < config.cooldownMinutes * 60_000) return block("REJ_DAILY_LIMIT", `Cooldown after the last exit (${config.cooldownMinutes} min, until ${istTimeLabel(slot.lastExitAt + config.cooldownMinutes * 60_000)})`);
  // One Sweep position per index; PDL-BF trades run side by side.
  const other = await scalper.currentEngineTrade((position) => position.trail?.rule !== "PDL_BF" && !(position.trail?.rule === RULE && position.underlying !== index));
  if (other) return block("REJ_DAILY_LIMIT", `A trade is already open (BUY ${other.label}): Sweep Reversal waits until it exits (no automatic reversal)`, { blockedByOpenTrade: true });

  const candidate = ready[0];
  for (const item of ready.slice(1)) decide({ index, id: item.candidateId, direction: item.direction, tags: item.tags, status: "BLOCKED", code: null, text: `Skipped: ${candidate.families.join(" + ")} has the better reward/risk (one position at a time)` });
  const budget = Math.min(config.maxRiskPerTrade, Math.max(0, config.maxDailyLoss + Math.min(0, stats.realized)));
  const exchange = index === "SENSEX" ? "BSE" as const : "NSE" as const;
  const selectFrom = (snapshot: ChainSnapshot) => selectOption({
    direction: candidate.direction, rows: optionRows(snapshot), spot: snapshot.spot, chainAt: snapshot.updatedAt, now: deps().now(), vix: state.vix,
    plan: { entry: candidate.feasibility.entry, stop: candidate.feasibility.stop, target: candidate.feasibility.target!, holdMinutes: config.expectedHoldMinutes },
    riskBudget: budget, maxLots: config.maxLots, minRewardToCost: config.minRewardToCost, config: selector, exchange,
  });
  const first = selectFrom(chain);
  slot.lastSelection = first;
  if (!first.ok || !first.selected) {
    decide({ index, id: candidate.candidateId, direction: candidate.direction, tags: candidate.tags, status: "REJECTED", code: "REJ_OPTION_ILLIQUID", text: `${first.code}: ${first.reason}` });
    return { placed: false, waiting: false, error: `${first.code}: ${first.reason}`, reasons: first.candidates.slice(0, 6).map((item) => `${item.symbol}: ${item.reasons.join("; ") || "ok"}`), summary: "" };
  }
  // Refresh the chain and re-run every check right before the order.
  const refreshed = await deps().chain(index).catch(() => null);
  const second = refreshed ? selectFrom(refreshed) : null;
  if (!refreshed || !second || !second.ok || !second.selected) {
    const text = second ? `${second.code}: ${second.reason}` : "Option chain refresh failed before the order";
    decide({ index, id: candidate.candidateId, direction: candidate.direction, tags: candidate.tags, status: "REJECTED", code: "REJ_OPTION_ILLIQUID", text: `Pre-order revalidation failed: ${text}` });
    return { placed: false, waiting: false, error: `Pre-order revalidation failed: ${text}`, summary: "" };
  }
  slot.lastSelection = second;
  const changed = second.selected.symbol !== first.selected.symbol;
  const pick = second.selected;
  const row = refreshed.contracts.find((item) => norm(item.symbol) === norm(pick.symbol))!;
  const lot = row.lotSize;
  const tick = row.tickSize || 0.05;
  const entryPrice = pick.ask;
  if (!(pick.premiumStop < entryPrice)) return block("REJ_OPTION_ILLIQUID", `${pick.symbol}: the protective premium stop ₹${pick.premiumStop} is not below the ask ₹${entryPrice}`);
  const premiumTarget = Math.max(pick.premiumTarget, round2(entryPrice + tick));
  const feas = candidate.feasibility;
  const name = candidate.families.join(" + ");
  const plan: ScalperPlan = {
    kind: "SCALP", side: candidate.direction === "CALL" ? "CE" : "PE",
    legs: [{ symbol: row.symbol, contract: row.contract, strike: row.strike, side: "BUY", price: entryPrice, valuation: valueOption(row, refreshed.spot) }],
    lots: pick.lots, quantity: pick.quantity, entry: entryPrice, stop: pick.premiumStop, target: premiumTarget,
    riskPerLot: round2((entryPrice - pick.premiumStop) * lot), rewardPerLot: round2((premiumTarget - entryPrice) * lot), riskReward: round2((premiumTarget - entryPrice) / (entryPrice - pick.premiumStop)),
    spot: { entry: feas.entry, stop: feas.stop, target: config.exitAtTarget ? feas.target! : 0 },
    // The tag marks this app's own trade (only those are restored and managed by the phone after a restart).
    reason: `${MOBILE_SWEEP_TAG} Sweep Reversal ${index} ${name}${candidate.confluence ? " (confluence)" : ""}: swept ${candidate.tags.map((tag) => REF_NAMES[tag]).join(" + ")} ${candidate.setup.reference.level} (${candidate.setup.sweepRatio} ATR) and reclaimed; entry ${feas.entry} · ${index} SL ${feas.stop} · target ${feas.target} (${feas.obstacle?.label}) · ${feas.rewardRisk}R · ${pick.symbol} |delta| ${pick.greeks.delta} (${first.regime} VIX ${state.vix?.value ?? "n/a"})`,
    trail: { rule: RULE, costPerUnit: round2(optionCharges(entryPrice, entryPrice, pick.quantity, exchange) / pick.quantity) },
    risk: { maxEntry: round2(entryPrice * 1.02), maxTarget: 0, minRiskReward: 0, stopGap: tick * 2, feesAtStopPerLot: optionCharges(entryPrice, pick.premiumStop, lot, exchange), lotSize: lot, fixedLots: pick.lots },
  };
  const result = await scalper.place(index, plan, refreshed.contracts, {
    setupId: candidate.candidateId,
    settings: { maxLossPerTrade: config.maxRiskPerTrade, maxDailyLoss: config.maxDailyLoss * SWEEP_INDEXES.length, maxTrades: 50, lots: config.maxLots, smartTrail: false, runPastTarget: false },
    ignoreRules: ["PDL_BF"],
  });
  if (!result.placed || !("position" in result) || !result.position) {
    const error = String((result as { error?: string }).error ?? "refused");
    decide({ index, id: candidate.candidateId, direction: candidate.direction, tags: candidate.tags, status: "REJECTED", code: null, text: `Scalper refused the entry: ${error}` });
    return { placed: false, waiting: false, error, blockedByOpenTrade: Boolean((result as { blockedByOpenTrade?: boolean }).blockedByOpenTrade), summary: "" };
  }
  const position = result.position;
  ensureScalperMonitor();
  const entry: SweepJournalEntry = {
    tradeId: position.id, index, candidateId: candidate.candidateId, setupIds: candidate.setupIds, tradingDate: state.date, configVersion: config.version, direction: candidate.direction, families: candidate.families, tags: candidate.tags, confluence: candidate.confluence,
    entryTime: position.openedAt, status: "OPEN",
    underlying: {
      entry: feas.entry, stop: feas.stop, initialStop: feas.stop, target: feas.target!, risk: feas.risk, rewardRisk: feas.rewardRisk, availableMove: feas.availableMove, availableMoveAtr: feas.availableMoveAtr, atr: feas.atr, obstacle: feas.obstacle ? `${feas.obstacle.label} ${feas.obstacle.price}` : null,
      level: candidate.setup.reference.level, reference: candidate.setup.reference.source, sweepExtreme: candidate.setup.sweepExtreme, sweepRatio: candidate.setup.sweepRatio, signalTime: candidate.setup.signal ? new Date(candidate.setup.signal.time).toISOString() : null,
    },
    option: { symbol: row.symbol, strike: row.strike, optionType: candidate.direction === "CALL" ? "CE" : "PE", expiry: row.expiry, lots: Math.round(position.quantity / lot), quantity: position.quantity, entryPrice: position.entry, premiumStop: position.stop ?? pick.premiumStop, premiumTarget: position.target ?? premiumTarget, maxLoss: pick.maxLoss },
    selection: { regime: second.regime, vix: state.vix?.value ?? null, deltaBand: second.deltaBand, objective: second.objective, reason: second.reason, selected: pick, candidates: second.candidates, refreshedSymbolChanged: changed },
  };
  state.journal.set(entry.tradeId, entry);
  void deps().store.saveJournal(entry.tradeId, entry as unknown as Record<string, unknown>).catch((error: unknown) => console.warn("Sweep Reversal journal write failed:", error instanceof Error ? error.message : error));
  const summary = `Sweep Reversal ${index} ${name}: BUY ${row.symbol} × ${position.quantity} @ ₹${position.entry} · ${index} entry ${feas.entry}, SL ${feas.stop}, target ${feas.target} (${feas.rewardRisk}R) · premium SL ₹${position.stop} · ${second.regime} VIX ${state.vix?.value ?? "n/a"}${changed ? ` · re-ranked on refresh (was ${first.selected.symbol})` : ""}`;
  decide({ index, id: candidate.candidateId, direction: candidate.direction, tags: candidate.tags, status: "ACCEPTED", code: null, text: summary });
  emitLive("placed");
  return { placed: true, waiting: false, summary, position };
}

/** Exit fills from the scalper complete the journal row and start the index's cooldown. */
function onExit(view: PositionView) {
  if (view.trail?.rule !== RULE) return;
  const entry = state.journal.get(view.id);
  const exitAt = view.exitAt ?? new Date(deps().now()).toISOString();
  const index = (entry?.index ?? (isSweepIndex(view.underlying) ? view.underlying : null)) as SweepIndex | null;
  if (index) state.byIndex[index].lastExitAt = Date.parse(exitAt) || deps().now();
  if (!entry) return;
  const exitPrice = view.exitValue ?? view.value;
  const charges = optionCharges(entry.option.entryPrice, exitPrice, view.quantity, entry.index === "SENSEX" ? "BSE" : "NSE");
  const update = { status: "CLOSED" as const, exitTime: exitAt, exitPrice, exitReason: view.exitReason ?? "EXIT", netPnl: round2((view.realizedPnl ?? (exitPrice - view.entry) * view.quantity) - charges) };
  Object.assign(entry, update);
  void deps().store.saveJournal(entry.tradeId, update, true).catch(() => undefined);
  decide({ index: entry.index ?? "NIFTY", id: `EXIT:${entry.tradeId}`, direction: entry.direction, tags: entry.tags, status: "EXITED", code: null, text: `${entry.option.symbol} exited (${update.exitReason}) @ ₹${exitPrice}: net ₹${update.netPnl} after ₹${charges} charges` });
}
const listenerHolder = globalThis as typeof globalThis & { __tradeaiSweepRevExitListener?: () => void };
listenerHolder.__tradeaiSweepRevExitListener?.();
listenerHolder.__tradeaiSweepRevExitListener = onScalperExit((view) => { onExit(view); });

// ---- auto-run: every index, a few seconds after every 1-minute close ---------------------------------
const isoOr = (ms: number | null) => (ms ? new Date(ms).toISOString() : null);

/** One pass over the enabled indexes (places only with auto-enter on). Public for tests. */
export async function sweepTick(options: { place?: boolean } = {}) {
  if (state.busy) return { skipped: "busy" as const };
  state.busy = true;
  try {
    await ensureSettings();
    const place = options.place ?? state.settings.autoEnter;
    const results: Record<string, SweepRunResult> = {};
    for (const index of SWEEP_INDEXES.filter((item) => state.settings.indexes[item])) {
      const result = await runSweepReversal(index, { place }).catch((error: unknown) => ({ placed: false, waiting: false, error: error instanceof Error ? error.message : "run failed", summary: "" }) as SweepRunResult);
      results[index] = result;
      state.byIndex[index].lastResult = { at: new Date(deps().now()).toISOString(), status: result.placed ? "PLACED" : result.waiting ? "WAITING" : result.blockedByOpenTrade ? "IN_TRADE" : "BLOCKED", text: result.placed || result.waiting ? result.summary : result.error ?? "Not placed" };
    }
    emitLive("sweep");
    return { skipped: null, results };
  } finally {
    state.busy = false;
  }
}

/**
 * Start once per process (idempotent). Runs in market hours only, through `allowed` (the engine gate /
 * Groww configured / market open), so a phone that is only a viewer never trades.
 */
export function ensureSweepAuto(allowed: () => boolean) {
  if (state.timer || process.env.VITEST || process.env.ENGINE === "off") return;
  const schedule = () => {
    const now = Date.now();
    const next = Math.ceil((now - AFTER_CLOSE_MS) / 60_000) * 60_000 + AFTER_CLOSE_MS;
    const at = next > now ? next : next + 60_000;
    state.nextRunAt = new Date(at).toISOString();
    state.timer = setTimeout(() => { void (allowed() ? sweepTick() : Promise.resolve(null)).catch(() => null).finally(schedule); }, at - now);
    state.timer.unref?.();
  };
  void ensureSettings();
  schedule();
}

// ---- dashboard / config ------------------------------------------------------------------------------
type Stats = { trades: number; winRate: number | null; net: number; profitFactor: number | null; expectancy: number | null };
function statsOf(rows: SweepJournalEntry[]): Stats {
  const wins = rows.filter((row) => (row.netPnl ?? 0) > 0);
  const losses = rows.filter((row) => (row.netPnl ?? 0) <= 0);
  const gross = (list: SweepJournalEntry[]) => list.reduce((sum, row) => sum + (row.netPnl ?? 0), 0);
  return { trades: rows.length, winRate: rows.length ? round2((wins.length / rows.length) * 100) : null, net: round2(gross(rows)), profitFactor: losses.length && gross(losses) !== 0 ? round2(gross(wins) / Math.abs(gross(losses))) : null, expectancy: rows.length ? round2(gross(rows) / rows.length) : null };
}

export async function sweepReversalDashboard() {
  await ensureSettings();
  await ensureJournal();
  const snapshot = await getScalper().snapshot();
  const journal = [...state.journal.values()].sort((a, b) => Date.parse(b.entryTime) - Date.parse(a.entryTime));
  const closed = journal.filter((entry) => entry.status === "CLOSED" && typeof entry.netPnl === "number");
  const families = ["CALL-PDL", "CALL-4H-L", "PUT-PDH", "PUT-4H-H"];
  const indexes = Object.fromEntries(SWEEP_INDEXES.map((index) => {
    const slot = state.byIndex[index];
    const evaluation = slot.evaluation;
    return [index, {
      enabled: state.settings.indexes[index],
      lastScanAt: isoOr(slot.lastScanAt), dataIssue: slot.dataIssue, volumeSource: slot.volumeSource, lastResult: slot.lastResult,
      levels: evaluation?.levels ?? null,
      references: (evaluation?.references ?? []).map((ref) => ({ kind: ref.kind, level: ref.level, source: ref.source, direction: ref.direction })),
      fourHourDisabled: evaluation?.fourHourDisabled ?? null,
      indicators: evaluation?.snapshot ?? null,
      setups: (evaluation?.setups ?? []).filter((setup) => setup.state !== "IDLE").map((setup) => ({ setupId: setup.setupId, family: setup.family, kind: setup.kind, direction: setup.direction, state: setup.state, code: setup.code, reason: setup.reason, level: setup.reference.level, trigger: setup.trigger, sweepExtreme: setup.sweepExtreme, sweepRatio: setup.sweepRatio, events: setup.events.slice(-4) })),
      candidates: (evaluation?.candidates ?? []).map((candidate) => ({ candidateId: candidate.candidateId, families: candidate.families, direction: candidate.direction, confluence: candidate.confluence, feasibility: candidate.feasibility })),
      lastSelection: slot.lastSelection ? { ok: slot.lastSelection.ok, code: slot.lastSelection.code, reason: slot.lastSelection.reason, regime: slot.lastSelection.regime, selected: slot.lastSelection.selected ? { symbol: slot.lastSelection.selected.symbol, lots: slot.lastSelection.selected.lots, ask: slot.lastSelection.selected.ask, delta: slot.lastSelection.selected.greeks.delta } : null } : null,
    }];
  }));
  return {
    settings: state.settings,
    configFor: Object.fromEntries(SWEEP_INDEXES.map((index) => [index, sweepConfigFor(index)])),
    configHistory: state.history.slice(0, 10).map((item) => ({ at: item.at, version: item.settings.strategy.version })),
    nextRunAt: state.nextRunAt,
    vix: state.vix,
    indexes,
    positions: snapshot.positions.filter((position) => position.trail?.rule === RULE),
    journal: journal.slice(0, 100),
    performance: {
      all: statsOf(closed),
      byIndex: Object.fromEntries(SWEEP_INDEXES.map((index) => [index, statsOf(closed.filter((row) => (row.index ?? "NIFTY") === index))])),
      byFamily: Object.fromEntries(families.map((family) => [family, statsOf(closed.filter((row) => row.families.includes(family)))])),
      byDirection: { CALL: statsOf(closed.filter((row) => row.direction === "CALL")), PUT: statsOf(closed.filter((row) => row.direction === "PUT")) },
    },
    decisions: state.decisions.slice(0, 80),
    entryWindow: `${minutesToHhmm(state.settings.strategy.entryStartMinutes)}-${minutesToHhmm(state.settings.strategy.entryEndMinutes)} IST · exit ${minutesToHhmm(state.settings.strategy.exitMinutes)}`,
  };
}

/**
 * Change the configuration. A rule change is refused while a Sweep Reversal position is open (the
 * trade keeps the version it was opened with); the index switches and auto-enter can always change.
 */
export async function setSweepReversalConfig(input: { strategy?: Record<string, unknown>; selector?: Record<string, unknown>; points?: Record<string, Record<string, unknown>>; indexes?: Record<string, unknown>; autoEnter?: unknown }) {
  await ensureSettings();
  const current = state.settings;
  const next = parseSettings({
    strategy: { ...current.strategy, ...(input.strategy ?? {}) },
    selector: { ...current.selector, ...(input.selector ?? {}) },
    points: Object.fromEntries(SWEEP_INDEXES.map((index) => [index, { ...current.points[index], ...(input.points?.[index] ?? {}) }])),
    indexes: { ...current.indexes, ...(input.indexes ?? {}) },
    autoEnter: input.autoEnter === undefined ? current.autoEnter : input.autoEnter === true,
  });
  const rules = (settings: SweepSettings) => JSON.stringify({ strategy: { ...settings.strategy, version: "" }, selector: settings.selector, points: settings.points });
  const rulesChanged = rules(next) !== rules(current);
  if (rulesChanged) {
    const open = (await getScalper().snapshot()).positions.some((position) => position.status === "OPEN" && position.trail?.rule === RULE);
    if (open) throw new Error("A Sweep Reversal position is open: the strategy rules cannot change until it exits (index switches and auto-enter still can).");
    if (next.strategy.version === current.strategy.version) {
      const [major, minor, patch] = next.strategy.version.split(".").map((part) => Number(part) || 0);
      next.strategy = { ...next.strategy, version: `${major}.${minor}.${patch + 1}` };
    }
    state.history = [{ at: new Date(deps().now()).toISOString(), settings: current }, ...state.history].slice(0, 20);
  }
  state.settings = next;
  await deps().store.saveConfig(state.settings, state.history).catch(() => undefined);
  if (rulesChanged) decide({ index: "ALL", id: `CONFIG:${next.strategy.version}`, status: "INFO", code: null, text: `Configuration ${next.strategy.version} saved` });
  if (next.autoEnter !== current.autoEnter) decide({ index: "ALL", id: "AUTO", status: "INFO", code: null, text: next.autoEnter ? `Auto-enter on: entry-ready setups on ${SWEEP_INDEXES.filter((index) => next.indexes[index]).join(", ")} are placed on the paper Scalper` : "Auto-enter off: setups are scanned and shown, not placed" });
  emitLive("sweep");
  return state.settings;
}

export function sweepReversalSettingsNow() { return state.settings; }
export async function sweepSettingsLoaded() { await ensureSettings(); return state.settings; }

export function configureSweepReversalRunner(input: { deps?: SweepDeps }) {
  if (input.deps) state.deps = input.deps;
}

/** Tests only. */
export function resetSweepReversalRunner() { if (state.timer) clearTimeout(state.timer); Object.assign(state, fresh()); candleCache.clear(); }
export type { Candidate };
