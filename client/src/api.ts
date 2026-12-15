import { Capacitor } from "@capacitor/core";
/** Shapes returned by the TradeAI+ server (GET /api/pdl-bf), mirroring the TradePlusAI PDL-BF dashboard. */
export type SetupState =
  | "SCANNING" | "BREAKDOWN_DETECTED" | "WAITING_FOR_RECOVERY" | "CONFIRMED" | "ENTRY_PENDING"
  | "POSITION_OPEN" | "TARGET_HIT" | "STOPLOSS_HIT" | "INVALIDATED" | "EXPIRED" | "EXCLUDED";

export type ScaleOut = { t1Points: number; t2Points: number; trailPoints: number };
export type PdlBfConfig = {
  timeframeMinutes: number; riskReward: number; fourHourEnabled: boolean; fourHourRiskReward: number; maxTradesPerDay: number;
  reEntry: boolean; maxSetupsPerContract: number; maxRiskPerTrade: number; maxDailyLoss: number; maxLots: number;
  underlyings: string[]; optionTypes: Array<"CE" | "PE">; strikesAroundAtm: number; minPremium: number; maxPremium: number;
  minVolume: number; minOpenInterest: number; maxSpreadPct: number; maxEntryGapPct: number; minBreakdownDepthPct: number;
  maxBreakdownDepthPct: number; setupTimeoutCandles: number; entryStartMinutes: number; entryEndMinutes: number;
  minPreviousSessionCandles: number; sameCandleConfirmation: Record<"NIFTY" | "BANKNIFTY" | "SENSEX", boolean>; allowSameCandleConfirmation: boolean;
  oiConfirmation: Record<"NIFTY" | "BANKNIFTY" | "SENSEX", OiMode>; oiMinChangePct: number;
  confirmGreenCandle: boolean; confirmMinBodyPct: number; confirmMinRelativeVolume: number; maxQuoteAgeSeconds: number; ranking: string;
  slippagePct: number; trade1Lots: number; trade2Enabled: boolean; trade2Lots: number;
  scaleOut: Record<"NIFTY" | "BANKNIFTY" | "SENSEX", ScaleOut>; indexMode: "FIRST_CONFIRMED" | "ALL"; minDelta: number; maxDelta: number;
};

export type ScannerRow = {
  underlying: string; symbol: string; optionType: "CE" | "PE"; strike: number; expiry: string; pdl: number | null; pdh: number | null; pdc: number | null;
  previousSessionDate: string | null; ltp: number | null; breakdownLow: number | null; state: SetupState; note: string; setupId: string | null; updatedAt: string;
  p4hl: number | null; levelKind: "PDL" | "P4HL" | null;
};

export type OiMode = "OFF" | "ADVISORY" | "REQUIRED";
export type OiVerdict = "SUPPORTS" | "NEUTRAL" | "AGAINST" | "NO_DATA";
export type OiReading = {
  verdict: OiVerdict; pattern: "SHORT_COVERING" | "LONG_BUILDUP" | "WRITERS_ADDING" | "FLAT" | "NO_DATA";
  oiChangePct: number | null; dipOiChangePct: number | null; recoveryOiChangePct: number | null; oiAtBreakdown: number | null; oiAtConfirmation: number | null;
  opposite: { symbol: string; pattern: "WRITING" | "UNWINDING" | "FLAT" | "NO_DATA"; oiChangePct: number | null; priceChangePct: number | null } | null;
  ivSpike: boolean; label: string; computedAt: number;
};

export type Signal = {
  setupId: string; underlying: string; symbol: string; optionType: "CE" | "PE"; strike: number; expiry: string; pdl: number;
  levelKind: "PDL" | "P4HL"; level: number; breakdownTime: string | null; breakdownPrice: number | null; lowestAfterBreakdown: number | null; breakdownDepthPct: number | null;
  confirmation: { time: string; open: number; high: number; low: number; close: number; volume: number } | null;
  entryReference: number | null; stopLoss: number | null; target: number | null; riskReward: number; validation: string; state: SetupState;
  oi?: OiReading | null;
};

export type Ladder = { t1: { price: number; quantity: number; done: boolean }; t2: { price: number; quantity: number; done: boolean }; breakeven: number; trailGap: number };
export type Position = {
  id: string; label: string; underlying: string; side: "CE" | "PE"; quantity: number; entry: number; value: number; pnl: number;
  stop: number | null; target: number | null; ladder?: Ladder | null; highWater: number; openedAt: string; reason: string;
  trail?: { rule: string; stage: string }; state: string; legs: Array<{ symbol: string; quantity: number; entry: number; ltp: number }>;
};

export type JournalEntry = {
  tradeId: string; setupId: string; mode: string; status: "OPEN" | "CLOSED"; tradingDate: string; weekday: string; underlying: string; symbol: string;
  optionType: "CE" | "PE"; strike: number; expiry: string; lotSize: number; previousDayLow: number; levelKind?: "PDL" | "P4HL"; referenceLevel?: number; referenceSource?: string;
  breakdownTime: string | null; breakdownPrice: number | null; lowestAfterBreakdown: number | null; breakdownDepthPct: number | null;
  confirmationTime: string | null; confirmationOpen: number | null; confirmationHigh: number | null; confirmationLow: number | null; confirmationClose: number | null;
  recoveryCandles: number | null; entryReferencePrice: number; entryTime: string; entryPrice: number; entrySlippage: number; lots: number; quantity: number;
  stopLoss: number; target: number; riskPerUnit: number; riskReward: number; plannedRisk: number; exitTime: string | null; exitPrice: number | null;
  exitReason: string | null; outcome: string | null; highestPremium: number | null; lowestPremium: number | null; holdingMinutes: number | null;
  grossPnl: number | null; charges: number | null; netPnl: number | null; rMultiple: number | null; tradeType?: "5M" | "1M";
  scaleOuts?: Array<{ exitTime: string; exitPrice: number; exitReason: string; quantity: number; grossPnl: number; charges: number; netPnl: number }>; notes: string;
  oiMode?: OiMode; oiVerdict?: OiVerdict; oiPattern?: string; oiChangePct?: number | null; oppositeOiChangePct?: number | null; oiIvSpike?: boolean; oiLabel?: string;
};

export type GroupStats = { trades: number; wins: number; netPnl: number; winRate: number };
export type Performance = {
  totalBreakdowns: number; confirmedSignals: number; today: { breakdowns: number; confirmed: number };
  executedTrades: number; openTrades: number; winningTrades: number; losingTrades: number; winRate: number; averageWin: number; averageLoss: number;
  profitFactor: number | null; grossPnl: number; charges: number; netPnl: number; maxDrawdown: number; maxConsecutiveLosses: number;
  averageHoldingMinutes: number; averageR: number; byLevel: Record<string, GroupStats>; byTrade: Record<string, GroupStats>; byOi?: Record<string, GroupStats>; byOiPattern?: Record<string, GroupStats>; byOptionType: Record<string, GroupStats>;
  byOutcome: Record<string, number>;
};

export type Alert = { at: string; level: "INFO" | "WARN" | "HIGH"; type: string; underlying: string; symbol?: string; text: string };
export type AutoEvent = { at: string; index: string; status: string; text: string };
export type Credentials = {
  groww: { configured: boolean; source: "app" | "server" | "device" | null; keyHint: string | null; updatedAt: string | null; canSave: boolean; hasToken?: boolean; tokenExpiresAt?: number | null; hasKey?: boolean };
  accessCode: { set: boolean; source: "app" | "server" | null; updatedAt: string | null };
};

export type Dashboard = {
  config: PdlBfConfig; scanner: Record<string, ScannerRow[]>; lastScanAt: Record<string, string>; signals: Signal[]; positions: Position[];
  journal: JournalEntry[]; performance: Performance; alerts: Alert[]; strikeSelection: Record<string, string>; entryWindow: string;
  autoTrader: { enabled: boolean; autoScan?: boolean; autoScanEveryMs?: number; lastAutoScanAt?: string | null; autoScans?: number; running: boolean; lastRunAt: string | null; nextRunAt: string | null; lastPlacedAt: string | null; lastByIndex: Record<string, AutoEvent>; events: AutoEvent[] };
  book: { date: string; realized: number; unrealized: number; total: number; trades: number; open: number; wins: number; losses: number; winRate: number };
  engine: "on" | "off"; groww: boolean; marketOpen: boolean; safety: string | null; serverTime: string;
  credentials: Credentials;
  /** Android app only: whether this phone is the trading engine (one phone at a time). */
  device?: { thisDevice: boolean; otherDevice: string | null; lastError: string | null };
  monitor: { running: boolean; lastTickAt: string | null; lastError: string | null; managedLegs: number };
};

export type CompareTrade = {
  date: string; symbol: string; optionType: "CE" | "PE"; strike: number; level: "PDL" | "P4HL"; levelPrice: number; breakdownTime: string; signalTime: string;
  entryTime: string; entry: number; stop: number; target: number; exitTime: string; exit: number; exitReason: string; netPnl: number; rMultiple: number;
};
export type CompareResult = {
  underlying: string; days: string[]; contracts: number; assumptions: string[];
  rules: Array<{ key: string; name: string; description: string; signals: number; skipped: Record<string, number>; trades: CompareTrade[];
    stats: { trades: number; wins: number; losses: number; winRate: number; netPnl: number; averageR: number; profitFactor: number | null; best: number; worst: number } }>;
};
export type BacktestResult = {
  underlying: string; contracts: number; days: string[]; breakdowns: number; confirmedSetups: number;
  skipped: Array<{ date: string; symbol: string; reason: string }>; trades: JournalEntry[]; performance: Performance; assumptions: string[];
};

/**
 * Where the trading server is. Empty = this same site (local dev, or a server that serves the app).
 * On Firebase Hosting the server runs elsewhere: its address is entered once in the app (or baked in
 * at build time with VITE_API_URL) and kept on this device.
 */
const SERVER_KEY = "tradeai-server";
const normalize = (url: string) => url.trim().replace(/\/+$/, "");
export const serverUrl = {
  get: () => normalize(localStorage.getItem(SERVER_KEY) ?? import.meta.env?.VITE_API_URL ?? ""),
  set: (url: string) => localStorage.setItem(SERVER_KEY, normalize(url)),
  clear: () => localStorage.removeItem(SERVER_KEY),
};
/** No trading server answered (e.g. the static site without a server address yet). */
export class NoServerError extends Error { constructor(message = "Trading server not reachable") { super(message); this.name = "NoServerError"; } }

/** Checks that a trading server answers at this address (used before saving it). */
export async function probeServer(url: string): Promise<{ mode: string }> {
  const base = normalize(url);
  if (!/^https:\/\/[^\s/]+|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?/.test(base)) throw new Error("Enter the full https:// address of the server.");
  let response: Response;
  try { response = await fetch(`${base}/api/access`, { cache: "no-store" }); } catch { throw new Error("No answer from that address (is the server running?)."); }
  const body = await response.json().catch(() => null) as { mode?: string } | null;
  if (!response.ok || !body?.mode) throw new Error("That address is not a TradeAI+ server.");
  return { mode: body.mode };
}

async function request(path: string, init?: RequestInit) {
  try { return await fetch(`${serverUrl.get()}${path}`, init); }
  catch { throw new NoServerError(); }
}
const isJson = (response: Response) => (response.headers.get("content-type") ?? "").includes("application/json");

/** The access code is kept on this device only (localStorage) and sent as a header, never in a URL. */
const CODE_KEY = "tradeai-access-code";
export const accessCode = {
  get: () => localStorage.getItem(CODE_KEY) ?? "",
  set: (code: string) => localStorage.setItem(CODE_KEY, code),
  clear: () => localStorage.removeItem(CODE_KEY),
};
export class LockedError extends Error {
  constructor(readonly setup = false, message = "Access code required") { super(message); this.name = "LockedError"; }
}
async function lockedError(response: Response) {
  const body = await response.json().catch(() => ({})) as { setup?: boolean; error?: string };
  return new LockedError(body.setup === true, body.error);
}

/** The Android app runs the trading engine itself (client/src/engine): no server, no access code. */
export const nativeApp = Capacitor.isNativePlatform() || import.meta.env?.VITE_LOCAL_ENGINE === "1";
const localEngine = () => import("./engine/local");

async function call<T>(input: string, init?: RequestInit): Promise<T> {
  if (nativeApp) {
    const engine = await localEngine();
    if (init?.method === "POST") return await engine.localAction(JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>) as T;
    return await engine.localDashboard() as T;
  }
  const response = await request(input, { cache: "no-store", ...init, headers: { "Content-Type": "application/json", "X-Access-Code": accessCode.get(), ...(init?.headers ?? {}) } });
  // A static host answers /api/* with its index.html (or 404): no trading server at this address.
  if (!isJson(response) && (response.ok || response.status === 404)) throw new NoServerError();
  if (response.status === 401 || (response.status === 429 && init?.method !== "POST")) throw await lockedError(response);
  const body = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new Error(body.error ?? `Request failed (${response.status})`);
  return body;
}

/** Downloads the journal CSV (fetched with the access-code header). */
async function downloadCsv() {
  const response = await request("/api/pdl-bf/journal.csv", { cache: "no-store", headers: { "X-Access-Code": accessCode.get() } });
  if (response.status === 401) throw await lockedError(response);
  if (!response.ok) throw new Error(`CSV download failed (${response.status})`);
  const url = URL.createObjectURL(await response.blob());
  const link = Object.assign(document.createElement("a"), { href: url, download: `pdl-bf-journal-${new Date().toISOString().slice(0, 10)}.csv` });
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5_000);
}

export const api = {
  dashboard: () => call<Dashboard>("/api/pdl-bf"),
  action: <T = Record<string, unknown>>(action: string, payload: Record<string, unknown> = {}) => call<T & { error?: string; summary?: string }>("/api/pdl-bf", { method: "POST", body: JSON.stringify({ action, ...payload }) }),
  downloadCsv,
  /** First run on a hosted server: creates the access code (only accepted while none exists). */
  createAccessCode: (code: string) => call<{ ok: boolean }>("/api/access", { method: "POST", body: JSON.stringify({ code }) }),
};

// ---- formatting ------------------------------------------------------------------------------
const IST = 330 * 60_000;
export const inr = (value: number | null | undefined, digits = 2) => (value === null || value === undefined || !Number.isFinite(value) ? "--" : `₹${value.toLocaleString("en-IN", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`);
export const signedInr = (value: number | null | undefined) => (value === null || value === undefined || !Number.isFinite(value) ? "--" : `${value > 0 ? "+" : value < 0 ? "−" : ""}${inr(Math.abs(value))}`);
export const num = (value: number | null | undefined, digits = 2) => (value === null || value === undefined || !Number.isFinite(value) ? "--" : value.toLocaleString("en-IN", { maximumFractionDigits: digits }));
export const istTime = (value: string | number | null | undefined) => { const ms = typeof value === "number" ? value : Date.parse(String(value ?? "")); return Number.isFinite(ms) ? new Date(ms + IST).toISOString().slice(11, 16) : "--"; };
export const istDateTime = (value: string | null | undefined) => { const ms = Date.parse(String(value ?? "")); return Number.isFinite(ms) ? new Date(ms + IST).toISOString().slice(5, 16).replace("T", " ") : "--"; };
export const ago = (value: string | null | undefined, now = Date.now()) => {
  const ms = Date.parse(String(value ?? ""));
  if (!Number.isFinite(ms)) return "never";
  const seconds = Math.max(0, Math.round((now - ms) / 1000));
  return seconds < 60 ? `${seconds}s ago` : seconds < 3600 ? `${Math.round(seconds / 60)}m ago` : `${Math.round(seconds / 3600)}h ago`;
};
export const pnlTone = (value: number | null | undefined) => (!value ? "flat" : value > 0 ? "up" : "down");

// ---- Sweep Reversal (scalper strategy) ---------------------------------------------------------------
export type SweepIndex = "NIFTY" | "BANKNIFTY" | "SENSEX";
export const SWEEP_INDEXES: SweepIndex[] = ["NIFTY", "BANKNIFTY", "SENSEX"];
export type SweepPoints = { triggerBufferPoints: number; maxRiskPoints: number; breakevenBufferPoints: number };
export type SweepStrategy = {
  version: string; underlying: SweepIndex; references: string[]; minSweepAtr: number; maxSweepAtr: number; allowSameCandleReclaim: boolean; minRelativeVolume: number; volumeFilter: "REQUIRED" | "OFF";
  minCandleBodyRatio: number; vwapRequired: boolean; maxChaseAtr: number; setupExpiryCandles: number; minAvailableMoveAtr: number; minRewardRisk: number; initialSlBufferAtr: number; maxRiskAtr: number;
  breakevenTriggerR: number; trailingActivationR: number; trailingAtrMultiplier: number; exitAtTarget: boolean; adxBlockAbove: number; entryStartMinutes: number; entryEndMinutes: number; exitMinutes: number;
  cooldownMinutes: number; maxTradesPerDay: number; maxConsecutiveLosses: number; maxRiskPerTrade: number; maxDailyLoss: number; maxLots: number; [key: string]: unknown;
};
export type SweepSelector = { requireVix: boolean; maxSpreadPct: number; minVolume: number; minOpenInterest: number; objective: "LOWEST_PREMIUM" | "HIGHEST_SCORE"; deltaTarget: number; minScore: number; slippagePct: number; [key: string]: unknown };
export type SweepSettings = { strategy: SweepStrategy; points: Record<SweepIndex, SweepPoints>; selector: SweepSelector; indexes: Record<SweepIndex, boolean>; autoEnter: boolean };
export type SweepFeasibility = { ok: boolean; code: string | null; reason: string; entry: number; stop: number; risk: number; target: number | null; rewardRisk: number | null; obstacle: { price: number; label: string } | null };
export type SweepSetup = { setupId: string; family: string; kind: string; direction: "CALL" | "PUT"; state: string; code: string | null; reason: string; level: number; trigger: number | null; sweepExtreme: number | null; sweepRatio: number | null; events: Array<{ at: number; state: string; text: string }> };
export type SweepIndexView = {
  enabled: boolean; lastScanAt: string | null; dataIssue: string | null; volumeSource: string | null; lastResult: { at: string; status: string; text: string } | null;
  levels: { pdh: number; pdl: number; pdc: number; previousSessionDate: string } | null;
  references: Array<{ kind: string; level: number; source: string; direction: string }>; fourHourDisabled: string | null;
  indicators: { close: number | null; atr: number | null; sma: number | null; vwap: number | null; relVolume: number | null; regime: string } | null;
  setups: SweepSetup[]; candidates: Array<{ candidateId: string; families: string[]; direction: string; confluence: boolean; feasibility: SweepFeasibility }>;
  lastSelection: { ok: boolean; code: string; reason: string; regime: string | null; selected: { symbol: string; lots: number; ask: number; delta: number } | null } | null;
};
export type SweepPosition = { id: string; label: string; underlying: string; quantity: number; entry: number; value: number; pnl: number; stop: number | null; target: number | null; spot: { entry: number; stop: number; target: number } | null; trail?: { rule: string; stage: string }; openedAt: string; status: string };
export type SweepJournalRow = {
  tradeId: string; index?: SweepIndex; tradingDate: string; direction: "CALL" | "PUT"; families: string[]; confluence: boolean; entryTime: string; status: "OPEN" | "CLOSED";
  underlying: { entry: number; stop: number; initialStop: number; target: number; rewardRisk: number | null; level: number; reference: string; sweepRatio: number | null };
  option: { symbol: string; lots: number; quantity: number; entryPrice: number; premiumStop: number; premiumTarget: number };
  selection: { regime: string | null; vix: number | null };
  exitTime?: string; exitPrice?: number; exitReason?: string; netPnl?: number; underlyingStage?: string;
};
export type SweepStats = { trades: number; winRate: number | null; net: number; profitFactor: number | null; expectancy: number | null };
export type SweepDashboard = {
  settings: SweepSettings; nextRunAt: string | null; vix: { value: number; change: number | null; at: number } | null; indexes: Record<SweepIndex, SweepIndexView>;
  positions: SweepPosition[]; journal: SweepJournalRow[]; decisions: Array<{ at: string; index: string; id: string; status: string; code: string | null; text: string }>;
  performance: { all: SweepStats; byIndex: Record<string, SweepStats>; byFamily: Record<string, SweepStats>; byDirection: Record<string, SweepStats> };
  entryWindow: string;
};
export type SweepBacktestStats = { trades: number; wins: number; losses: number; winRate: number; points: number; totalR: number; avgR: number; pnl: number; profitFactor: number | null; maxDrawdown: number; bestR: number; worstR: number };
export type SweepBacktestTrade = { date: string; family: string; direction: "CALL" | "PUT"; confluence: boolean; level: number; entryTime: string; entry: number; stop: number; initialStop: number; target: number | null; rewardRisk: number | null; exitTime: string; exit: number; exitReason: string; stage: string; points: number; r: number; pnl: number; charges: number };
export type SweepBacktest = {
  underlying: SweepIndex; from: string | null; to: string | null; tradingDays: number; requestedDays: number; lotSize: number; volumeSource: string | null; candles: number;
  stats: SweepBacktestStats; byFamily: Record<string, SweepBacktestStats>; byDirection: Record<string, SweepBacktestStats>;
  trades: SweepBacktestTrade[]; daily: Array<{ date: string; trades: number; pnl: number; r: number }>; rejections: Array<{ code: string; count: number }>; setupsSeen: number; assumptions: string[];
};
