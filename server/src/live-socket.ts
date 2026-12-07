import type { IncomingMessage, Server } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import { addLiveViewer, onLive, throttled } from "./lib/live-bus";

/**
 * GET /api/live (WebSocket): the dashboard, pushed in real time.
 *
 *   client -> {"type":"auth","code":"<access code>"}       first message (browsers cannot set headers on
 *                                                           a WebSocket, and the code never goes in a URL)
 *   server -> {"type":"dashboard","data":{...}}            at once, then after every scan / position change
 *   server -> {"type":"error","error":"...","locked":true}  wrong or missing access code (then closed)
 *   client -> {"type":"refresh"}                           ask for a push now (e.g. after an action)
 *
 * While at least one app is connected the engine scans every index by itself (live-bus viewers), and a
 * heartbeat push every HEARTBEAT_MS keeps clocks and P&L fresh even when nothing else happened.
 */
export type LiveSocketOptions = {
  /** The same payload as GET /api/pdl-bf. */
  dashboard(): Promise<unknown>;
  /** Access check for this request's code: "ok", or the error to send (locked / setup / too many). */
  authorize(code: string, request: IncomingMessage): Promise<{ ok: true } | { ok: false; error: string; setup?: boolean }>;
  /** Origins allowed to open the socket from a browser (the app's hosting origins). */
  originAllowed(origin: string | undefined, request: IncomingMessage): boolean;
};

const HEARTBEAT_MS = 10_000;
const AUTH_TIMEOUT_MS = 10_000;

export function attachLiveSocket(server: Server, options: LiveSocketOptions) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
  const clients = new Set<WebSocket>();

  const broadcast = throttled(async () => {
    if (!clients.size) return;
    const message = JSON.stringify({ type: "dashboard", data: await options.dashboard() });
    for (const socket of clients) if (socket.readyState === socket.OPEN) socket.send(message);
  });
  onLive(() => broadcast());
  const heartbeat = setInterval(() => {
    if (!clients.size) return;
    broadcast();
    // Drop sockets that stopped answering pings (phone asleep, network gone).
    for (const socket of clients) {
      const alive = socket as WebSocket & { alive?: boolean };
      if (alive.alive === false) { socket.terminate(); continue; }
      alive.alive = false;
      socket.ping();
    }
  }, HEARTBEAT_MS);
  heartbeat.unref?.();

  server.on("upgrade", (request, socket, head) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (url.pathname !== "/api/live") return void socket.destroy();
    if (!options.originAllowed(request.headers.origin, request)) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return void socket.destroy();
    }
    wss.handleUpgrade(request, socket, head, (ws) => wss.emit("connection", ws, request));
  });

  wss.on("connection", (ws: WebSocket & { alive?: boolean }, request: IncomingMessage) => {
    let release: (() => void) | null = null;
    ws.alive = true;
    ws.on("pong", () => { ws.alive = true; });
    const authTimer = setTimeout(() => { if (!release) ws.close(4001, "auth timeout"); }, AUTH_TIMEOUT_MS);
    const sendDashboard = async () => {
      try { ws.send(JSON.stringify({ type: "dashboard", data: await options.dashboard() })); }
      catch (error) { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: "error", error: error instanceof Error ? error.message : "Dashboard failed" })); }
    };

    ws.on("message", (raw) => {
      let message: { type?: unknown; code?: unknown };
      try { message = JSON.parse(String(raw)) as typeof message; } catch { return; }
      if (message.type === "auth" && !release) {
        void options.authorize(String(message.code ?? ""), request).then((result) => {
          if (ws.readyState !== ws.OPEN) return;
          if (!result.ok) {
            ws.send(JSON.stringify({ type: "error", error: result.error, locked: true, setup: result.setup === true }));
            return void ws.close(4003, "locked");
          }
          clearTimeout(authTimer);
          release = addLiveViewer();
          clients.add(ws);
          void sendDashboard();
        }).catch(() => ws.close(1011, "auth failed"));
        return;
      }
      if (message.type === "refresh" && release) broadcast();
    });
    ws.on("close", () => { clearTimeout(authTimer); clients.delete(ws); release?.(); });
    ws.on("error", () => ws.terminate());
  });

  return { clients: () => clients.size, close: () => { clearInterval(heartbeat); broadcast.cancel(); wss.close(); } };
}
