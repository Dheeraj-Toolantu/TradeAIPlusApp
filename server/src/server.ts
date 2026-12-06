import express, { type Request, type Response } from "express";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { backtestPdlBf } from "./strategy/pdl-bf-backtest";
import { istDateOf, selectStrikes, type PdlBfContractInfo } from "./strategy/pdl-bf-engine";
import { journalCsv, type PdlBfJournalEntry } from "./strategy/pdl-bf-journal";
import { configurePdlBfRunner, lastPdlBfScanAt, pdlBfConfigNow, pdlBfDashboard, pdlBfJournalRows, runPdlBf, setPdlBfConfig } from "./pdl-bf/runner";
import { ensureScalperMonitor, scalperMonitorStatus } from "./pdl-bf/scalper-monitor";
import { ensurePdlAutoTrader, pdlAutoTraderStatus, setPdlAutoTrader } from "./pdl-bf/auto-trader";
import { getScalper } from "./lib/scalper-instance";
import { getActiveOrdersFromFirestore } from "./lib/firestore-orders";
import { readSafeModeState } from "./lib/safe-mode";
import { accessMode, checkAccessCode, credentialsStatus, loadAppSecrets, setAccessCode, setGrowwCredentials } from "./lib/app-secrets";
import { growwConfigured, marketOpenIst } from "./groww/groww-transport";
import { optionChain, optionHistory, safeMarketDataError } from "./groww/market-data";

/**
 * TradeAI+ PDL-BF mobile API.
 *   GET  /api/pdl-bf                 scanner, signals, open positions + P&L, performance, journal, alerts, config, auto-execute
 *   GET  /api/pdl-bf/journal.csv     the full trade journal as CSV (IST times)
 *   POST /api/pdl-bf {action}        config | scan | backtest | auto | exit | exitAll
 *
 * ENGINE=on (default): this server scans, auto-executes (when switched on) and manages exits.
 * ENGINE=off: a viewer of the same Firestore database (e.g. while the TradePlusAI web app is the engine):
 *   no auto-execution or exit monitor; positions are read from the orders collection.
 *
 * Access code: every /api call except /api/health and /api/access needs it (header X-Access-Code).
 * It is set in the app (Settings, stored hashed) or with APP_ACCESS_CODE. On Cloud Run (K_SERVICE) the
 * server is locked until one exists: the first visitor creates it. Locally, no code means open.
 * Groww credentials can be entered in Settings too (encrypted at rest, see lib/app-secrets.ts).
 */
const ENGINE_ON = process.env.ENGINE !== "off";
const SCAN_EVERY_MS = 60_000;
const scanning = new Set<string>();
const round2 = (value: number) => Math.round(value * 100) / 100;

configurePdlBfRunner({});
// Credentials saved in the app (Groww) are loaded before the engine starts scanning.
void loadAppSecrets()
  .catch((error) => console.error("Could not load saved credentials:", error instanceof Error ? error.message : error))
  .finally(() => { if (ENGINE_ON) { ensureScalperMonitor(); ensurePdlAutoTrader(); } });

// Wrong access codes: at most 10 per client per 10 minutes.
const failures = new Map<string, { count: number; until: number }>();
const clientOf = (request: Request) => String(request.get("x-forwarded-for") ?? request.ip ?? "").split(",")[0].trim();
const blocked = (request: Request) => { const entry = failures.get(clientOf(request)); return Boolean(entry && entry.until > Date.now() && entry.count >= 10); };
const recordFailure = (request: Request) => {
  const key = clientOf(request);
  const entry = failures.get(key);
  failures.set(key, entry && entry.until > Date.now() ? { count: entry.count + 1, until: entry.until } : { count: 1, until: Date.now() + 10 * 60_000 });
  if (failures.size > 5_000) failures.clear();
};

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "256kb" }));
/**
 * The app on Firebase Hosting (another origin) calls this server directly: CORS for those origins only.
 * ALLOWED_ORIGINS (comma separated) adds or replaces them.
 */
const ORIGINS = new Set((process.env.ALLOWED_ORIGINS ?? "https://tradeai-pdlbf.web.app,https://tradeai-pdlbf.firebaseapp.com").split(",").map((origin) => origin.trim()).filter(Boolean));
app.use("/api", (request, response, next) => {
  const origin = request.get("origin");
  if (origin && ORIGINS.has(origin)) {
    response.set({ "Access-Control-Allow-Origin": origin, Vary: "Origin", "Access-Control-Allow-Headers": "Content-Type, X-Access-Code", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Max-Age": "600" });
  }
  if (request.method === "OPTIONS") return void response.sendStatus(origin && ORIGINS.has(origin) ? 204 : 403);
  next();
});

/** A request from this same machine, addressed to localhost (a phone on the LAN, a tunnel or Hosting is not). */
const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const isLocal = (request: Request) => LOOPBACK.has(request.socket.remoteAddress ?? "") && !request.get("x-forwarded-for") && !request.get("cf-connecting-ip") && !request.get("forwarded")
  && /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(String(request.get("host") ?? ""));

app.use("/api", (request, response, next) => {
  // Live trading data: never cached by Firebase Hosting's CDN or the browser.
  response.set("Cache-Control", "private, no-store");
  if (request.path === "/health" || request.path === "/access") return next();
  void (async () => {
    const local = isLocal(request);
    const mode = await accessMode(local);
    if (mode === "open") return next();
    if (mode === "setup") return void response.status(401).json({ error: "Create an access code first", locked: true, setup: true });
    if (blocked(request)) return void response.status(429).json({ error: "Too many wrong access codes. Try again in a few minutes.", locked: true });
    if (await checkAccessCode(String(request.get("x-access-code") ?? ""), local)) return next();
    recordFailure(request);
    response.status(401).json({ error: "Access code required", locked: true, setup: false });
  })().catch(() => response.status(503).json({ error: "Could not check the access code (database unreachable)." }));
});

/** Public: whether this server needs a code, and first-run creation of it (only while none exists). */
app.get("/api/access", async (request, response) => {
  try { response.json({ mode: await accessMode(isLocal(request)) }); } catch { response.status(503).json({ error: "Database unreachable" }); }
});
app.post("/api/access", async (request, response) => {
  try {
    const mode = await accessMode(isLocal(request));
    if (mode !== "setup" && mode !== "open") return void response.status(409).json({ error: "An access code already exists. Change it in Settings." });
    await setAccessCode(String((request.body as { code?: unknown })?.code ?? ""));
    response.json({ ok: true });
  } catch (error) {
    response.status(400).json({ error: error instanceof Error ? error.message : "Could not save the access code" });
  }
});

app.get("/api/health", (_request, response) => {
  response.json({ ok: true, engine: ENGINE_ON ? "on" : "off", groww: growwConfigured(), marketOpen: marketOpenIst(), monitor: scalperMonitorStatus() });
});

/** ENGINE=off: open PDL-BF positions straight from the shared orders collection. */
async function viewerPositions() {
  const orders = await getActiveOrdersFromFirestore().catch(() => []);
  return orders.filter((order) => order.trailRule === "PDL_BF" && ["OPEN", "FILLED"].includes(order.status)).map((order) => {
    const value = Number(order.currentPrice ?? order.price);
    const quantity = Number(order.quantity);
    const stage = String(order.trailStage ?? "INITIAL");
    return {
      id: order.referenceId ?? order.id, label: order.symbol, underlying: order.underlying ?? "", status: "OPEN", side: /PE$/.test(order.symbol) ? "PE" : "CE",
      legs: [{ symbol: order.symbol, quantity, entry: Number(order.price), ltp: value }], entry: Number(order.price), value, quantity,
      pnl: round2((value - Number(order.price)) * quantity), stop: order.stopLoss ?? null, target: order.target ?? null, ladder: order.ladder ?? null,
      highWater: order.highWaterMark ?? Number(order.price), openedAt: order.createdAt, reason: order.source ?? "", trail: { rule: "PDL_BF", stage },
      state: stage === "TRAILING" ? "TRAILING" : stage === "BREAKEVEN" ? "BREAKEVEN_PROTECTED" : "OPEN_INITIAL",
    };
  });
}

/** Today's P&L for the scanner's P&L card: net realised (journal, incl. booked T1 / T2 slices) + live unrealised. */
function dayBook(journal: PdlBfJournalEntry[], positions: Array<{ pnl: number }>) {
  const today = istDateOf(Date.now());
  const rows = journal.filter((entry) => entry.tradingDate === today);
  const closed = rows.filter((entry) => entry.status === "CLOSED");
  const realized = round2(rows.reduce((sum, entry) => sum + (entry.status === "CLOSED" ? Number(entry.netPnl ?? 0) : (entry.scaleOuts ?? []).reduce((total, slice) => total + slice.netPnl, 0)), 0));
  const unrealized = round2(positions.reduce((sum, position) => sum + Number(position.pnl ?? 0), 0));
  const wins = closed.filter((entry) => Number(entry.netPnl ?? 0) > 0).length;
  return { date: today, realized, unrealized, total: round2(realized + unrealized), trades: rows.length, open: rows.filter((entry) => entry.status === "OPEN").length, wins, losses: closed.length - wins, winRate: closed.length ? round2((wins / closed.length) * 100) : 0 };
}

app.get("/api/pdl-bf", async (request: Request, response: Response) => {
  try {
    const auto = await pdlAutoTraderStatus();
    // Keep the scanner fresh while someone is looking, even with auto-execution off (read-only),
    // in the BACKGROUND and only in market hours: the app gets the last results at once.
    if (request.query.scan !== "0" && marketOpenIst() && growwConfigured()) {
      for (const index of pdlBfConfigNow().underlyings) {
        if (ENGINE_ON && auto.enabled) continue; // the auto-trader already scans every index every minute
        if (Date.now() - (lastPdlBfScanAt(index) ?? 0) <= SCAN_EVERY_MS || scanning.has(index)) continue;
        scanning.add(index);
        void runPdlBf(index, { place: false }).catch(() => null).finally(() => scanning.delete(index));
      }
    }
    const dashboard = await pdlBfDashboard();
    const positions = ENGINE_ON ? dashboard.positions : await viewerPositions();
    const safety = readSafeModeState();
    response.json({
      ...dashboard, positions, autoTrader: auto, book: dayBook(dashboard.journal, positions as Array<{ pnl: number }>),
      engine: ENGINE_ON ? "on" : "off", groww: growwConfigured(), marketOpen: marketOpenIst(), monitor: scalperMonitorStatus(),
      credentials: await credentialsStatus(),
      safety: safety.killSwitch ? `Kill switch: ${safety.killSwitchReason}` : safety.safeMode ? `Safe mode: ${safety.safeModeReason}` : null,
      serverTime: new Date().toISOString(),
    });
  } catch (error) {
    response.status(503).json({ error: error instanceof Error ? error.message : "PDL-BF dashboard failed" });
  }
});

app.get("/api/pdl-bf/journal.csv", async (_request, response) => {
  const csv = journalCsv(await pdlBfJournalRows());
  response.setHeader("Content-Type", "text/csv; charset=utf-8");
  response.setHeader("Content-Disposition", `attachment; filename="pdl-bf-journal-${new Date().toISOString().slice(0, 10)}.csv"`);
  response.send(csv);
});

app.post("/api/pdl-bf", async (request: Request, response: Response) => {
  const body = (request.body && typeof request.body === "object" ? request.body : {}) as Record<string, unknown>;
  const action = String(body.action ?? "");
  try {
    if (action === "config") return void response.json({ config: await setPdlBfConfig((body.config && typeof body.config === "object" ? body.config : {}) as Record<string, unknown>) });
    if (action === "credentials") { await setGrowwCredentials(body); return void response.json({ credentials: await credentialsStatus(), summary: body.clear === true ? "Groww credentials removed" : "Groww credentials saved" }); }
    if (action === "accessCode") { await setAccessCode(String(body.code ?? "")); return void response.json({ credentials: await credentialsStatus(), summary: "Access code changed" }); }
    if (action === "scan") return void response.json(await runPdlBf(String(body.underlying ?? "NIFTY"), { place: false }));
    if (action === "backtest") return void response.json(await recentBacktest(String(body.underlying ?? "NIFTY").toUpperCase()));
    if (!ENGINE_ON && ["auto", "exit", "exitAll"].includes(action)) return void response.status(409).json({ error: "This server runs as a viewer (ENGINE=off): auto-execution and exits are handled by the trading engine." });
    if (action === "auto") return void response.json(await setPdlAutoTrader(body.enabled === true));
    if (action === "exit" || action === "exitAll") {
      const scalper = getScalper();
      const open = (await scalper.snapshot()).positions.filter((position) => position.trail?.rule === "PDL_BF");
      const ids = action === "exitAll" ? open.map((position) => position.id) : open.filter((position) => position.id === String(body.id ?? "")).map((position) => position.id);
      if (!ids.length) return void response.status(404).json({ error: "That position is not open any more." });
      const result = await scalper.exit(String(open.find((position) => ids.includes(position.id))?.underlying ?? "NIFTY"), ids);
      return void response.json({ summary: result.summary });
    }
    response.status(400).json({ error: "Unknown action" });
  } catch (error) {
    response.status(503).json({ error: safeMarketDataError(error, error instanceof Error ? error.message : "PDL-BF request failed") });
  }
});

/**
 * Replay of the recent days on the current expiry's ATM ± N contracts (as TradePlusAI): a sanity
 * check, not a 6-12 month evaluation (only currently listed contracts; strikes around TODAY's spot).
 */
async function recentBacktest(underlying: string) {
  const config = pdlBfConfigNow();
  const chain = await optionChain(underlying);
  if (!chain.contracts.length || !(chain.spot > 0)) throw new Error(`No option chain for ${underlying}.`);
  const rows = selectStrikes(chain.contracts.map((row) => ({ row, strike: row.strike, optionType: (row.contract === "PUT" ? "PE" : "CE") as "CE" | "PE" })), chain.spot, config).map((item) => item.row);
  const contracts = await Promise.all(rows.map(async (row) => {
    const candles = await optionHistory(row.symbol, `${config.timeframeMinutes}m`, 10).catch(() => []);
    const contract: PdlBfContractInfo = { symbol: row.symbol, underlying, optionType: row.contract === "PUT" ? "PE" : "CE", strike: row.strike, expiry: row.expiry || chain.expiry, lotSize: row.lotSize, tickSize: row.tickSize || 0.05, freezeQuantity: row.freezeQuantity };
    return { contract, candles };
  }));
  const result = backtestPdlBf({ contracts, config, capital: Number(process.env.PAPER_CAPITAL ?? 100_000) });
  return { underlying, contracts: contracts.length, ...result, assumptions: [...result.assumptions, "Recent-days replay of currently listed contracts only (survivorship bias); not a substitute for a 6-12 month evaluation."] };
}

// The built mobile app (client/dist), with client-side routing.
const here = path.dirname(fileURLToPath(import.meta.url));
const dist = [path.resolve(here, "../../client/dist"), path.resolve(here, "../client")].find((dir) => existsSync(path.join(dir, "index.html")));
if (dist) {
  app.use(express.static(dist, { index: false, maxAge: "1h" }));
  app.get(/^(?!\/api\/).*/, (_request, response) => response.sendFile(path.join(dist, "index.html")));
}

const port = Number(process.env.PORT ?? 4000);
app.listen(port, () => {
  console.log(`TradeAI+ PDL-BF server on http://localhost:${port} (engine ${ENGINE_ON ? "on" : "off"}, Groww ${growwConfigured() ? "configured" : "NOT configured"})`);
});
