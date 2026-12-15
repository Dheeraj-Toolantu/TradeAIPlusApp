import express, { type Request, type Response } from "express";
import type { IncomingMessage } from "node:http";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { configurePdlBfRunner } from "./pdl-bf/runner";
import { ensureScalperMonitor, scalperMonitorStatus } from "./pdl-bf/scalper-monitor";
import { ensurePdlAutoTrader } from "./pdl-bf/auto-trader";
import { ensureSweepAuto } from "./sweep/runner";
import { ApiError, pdlBfAction, pdlBfDashboardPayload, pdlBfJournalCsv } from "./api";
import { accessMode, checkAccessCode, credentialsStatus, loadAppSecrets, setAccessCode, setGrowwCredentials } from "./lib/app-secrets";
import { growwConfigured, marketOpenIst } from "./groww/groww-transport";
import { attachLiveSocket } from "./live-socket";

/**
 * TradeAI+ PDL-BF mobile API.
 *   GET  /api/pdl-bf                 scanner, signals, open positions + P&L, performance, journal, alerts, config, auto-execute
 *   GET  /api/pdl-bf/journal.csv     the full trade journal as CSV (IST times)
 *   POST /api/pdl-bf {action}        config | scan | backtest | auto | exit | exitAll
 *   WS   /api/live                   the same dashboard, pushed after every scan / position change (live-socket.ts)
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

configurePdlBfRunner({});
// Credentials saved in the app (Groww) are loaded before the engine starts scanning.
void loadAppSecrets()
  .catch((error) => console.error("Could not load saved credentials:", error instanceof Error ? error.message : error))
  .finally(() => { if (ENGINE_ON) { ensureScalperMonitor(); ensurePdlAutoTrader(); ensureSweepAuto(() => marketOpenIst() && growwConfigured()); } });

// Wrong access codes: at most 10 per client per 10 minutes.
const failures = new Map<string, { count: number; until: number }>();
const header = (request: IncomingMessage, name: string) => { const value = request.headers[name]; return Array.isArray(value) ? value[0] : value; };
const clientOf = (request: IncomingMessage) => String(header(request, "x-forwarded-for") ?? (request as Partial<Request>).ip ?? request.socket.remoteAddress ?? "").split(",")[0].trim();
const blocked = (request: IncomingMessage) => { const entry = failures.get(clientOf(request)); return Boolean(entry && entry.until > Date.now() && entry.count >= 10); };
const recordFailure = (request: IncomingMessage) => {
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
const isLocal = (request: IncomingMessage) => LOOPBACK.has(request.socket.remoteAddress ?? "") && !header(request, "x-forwarded-for") && !header(request, "cf-connecting-ip") && !header(request, "forwarded")
  && /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(String(header(request, "host") ?? ""));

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

app.get("/api/pdl-bf", async (request: Request, response: Response) => {
  try {
    response.json({ ...await pdlBfDashboardPayload({ engineOn: ENGINE_ON, scan: request.query.scan !== "0" }), credentials: await credentialsStatus() });
  } catch (error) {
    response.status(503).json({ error: error instanceof Error ? error.message : "PDL-BF dashboard failed" });
  }
});

app.get("/api/pdl-bf/journal.csv", async (_request, response) => {
  response.setHeader("Content-Type", "text/csv; charset=utf-8");
  response.setHeader("Content-Disposition", `attachment; filename="pdl-bf-journal-${new Date().toISOString().slice(0, 10)}.csv"`);
  response.send(await pdlBfJournalCsv());
});

app.post("/api/pdl-bf", async (request: Request, response: Response) => {
  const body = (request.body && typeof request.body === "object" ? request.body : {}) as Record<string, unknown>;
  try {
    if (body.action === "credentials") { await setGrowwCredentials(body); return void response.json({ credentials: await credentialsStatus(), summary: body.clear === true ? "Groww credentials removed" : "Groww credentials saved" }); }
    if (body.action === "accessCode") { await setAccessCode(String(body.code ?? "")); return void response.json({ credentials: await credentialsStatus(), summary: "Access code changed" }); }
    response.json(await pdlBfAction(body, { engineOn: ENGINE_ON }));
  } catch (error) {
    response.status(error instanceof ApiError ? error.status : 400).json({ error: error instanceof Error ? error.message : "PDL-BF request failed" });
  }
});

// The built mobile app (client/dist), with client-side routing.
const here = path.dirname(fileURLToPath(import.meta.url));
const dist = [path.resolve(here, "../../client/dist"), path.resolve(here, "../client")].find((dir) => existsSync(path.join(dir, "index.html")));
if (dist) {
  app.use(express.static(dist, { index: false, maxAge: "1h" }));
  app.get(/^(?!\/api\/).*/, (_request, response) => response.sendFile(path.join(dist, "index.html")));
}

const port = Number(process.env.PORT ?? 4000);
const server = app.listen(port, () => {
  console.log(`TradeAI+ PDL-BF server on http://localhost:${port} (engine ${ENGINE_ON ? "on" : "off"}, Groww ${growwConfigured() ? "configured" : "NOT configured"}, live updates on /api/live)`);
});

// Real-time dashboard over WebSocket: same access code (sent as the first message) and the same origins.
attachLiveSocket(server, {
  // The engine's scanner feeds the pushes; a viewer server (ENGINE=off) keeps scanning on the heartbeat.
  dashboard: async () => ({ ...await pdlBfDashboardPayload({ engineOn: ENGINE_ON, scan: true }), credentials: await credentialsStatus() }),
  authorize: async (code, request) => {
    const local = isLocal(request);
    const mode = await accessMode(local);
    if (mode === "open") return { ok: true };
    if (mode === "setup") return { ok: false, error: "Create an access code first", setup: true };
    if (blocked(request)) return { ok: false, error: "Too many wrong access codes. Try again in a few minutes." };
    if (await checkAccessCode(code, local)) return { ok: true };
    recordFailure(request);
    return { ok: false, error: "Access code required" };
  },
  // Native apps and tools send no Origin; browsers must be this site itself or one of the app's origins.
  originAllowed: (origin, request) => {
    if (!origin) return true;
    if (ORIGINS.has(origin)) return true;
    try { return new URL(origin).host === String(header(request, "host") ?? ""); } catch { return false; }
  },
});
