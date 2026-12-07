import { accessCode, nativeApp, serverUrl, type Dashboard } from "./api";

/**
 * Real-time dashboard: no "Scan now", no waiting for a poll.
 *  - Web: a WebSocket to the trading server's /api/live. The access code goes in the first message
 *    (never in the URL). It reconnects by itself with backoff, and at once when the app comes back
 *    to the foreground.
 *  - Android: the engine runs on the phone, so its live bus is subscribed directly (engine/local.ts).
 * While an app is subscribed the engine scans every index by itself every few seconds.
 */
export type LiveStatus = "connecting" | "live" | "offline";
export type LiveHandlers = {
  onData(dashboard: Dashboard): void;
  onStatus(status: LiveStatus): void;
  /** The server refused the access code: the app shows its lock screen (no reconnect until resubscribed). */
  onLocked(setup: boolean, message: string): void;
};
export type LiveConnection = { close(): void; refresh(): void };

export function liveUrl(base = serverUrl.get()) {
  const origin = base || window.location.origin;
  return `${origin.replace(/^http/, "ws")}/api/live`;
}

export function subscribeLive(handlers: LiveHandlers): LiveConnection {
  if (nativeApp) return subscribeLocal(handlers);
  let socket: WebSocket | null = null;
  let closed = false;
  let attempt = 0;
  let retry: ReturnType<typeof setTimeout> | null = null;

  const schedule = () => {
    if (closed || retry) return;
    const delay = Math.min(15_000, 1_000 * 2 ** attempt) + Math.random() * 500;
    attempt += 1;
    retry = setTimeout(() => { retry = null; connect(); }, delay);
  };
  const connect = () => {
    if (closed) return;
    handlers.onStatus("connecting");
    let ws: WebSocket;
    try { ws = new WebSocket(liveUrl()); } catch { handlers.onStatus("offline"); return schedule(); }
    socket = ws;
    let locked = false;
    ws.onopen = () => ws.send(JSON.stringify({ type: "auth", code: accessCode.get() }));
    ws.onmessage = (event) => {
      let message: { type?: string; data?: Dashboard; error?: string; locked?: boolean; setup?: boolean };
      try { message = JSON.parse(String(event.data)) as typeof message; } catch { return; }
      if (message.type === "dashboard" && message.data) {
        attempt = 0;
        handlers.onStatus("live");
        handlers.onData(message.data);
      } else if (message.type === "error" && message.locked) {
        locked = true;
        handlers.onLocked(message.setup === true, message.error ?? "Access code required");
      }
    };
    ws.onclose = () => {
      if (socket === ws) socket = null;
      if (closed) return;
      handlers.onStatus("offline");
      if (!locked) schedule();
    };
    ws.onerror = () => { /* onclose follows and reconnects */ };
  };
  const onVisible = () => {
    if (document.visibilityState !== "visible" || closed) return;
    if (!socket || socket.readyState === WebSocket.CLOSED) { if (retry) { clearTimeout(retry); retry = null; } attempt = 0; connect(); }
  };
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("online", onVisible);
  connect();

  return {
    close: () => {
      closed = true;
      if (retry) clearTimeout(retry);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onVisible);
      socket?.close();
    },
    refresh: () => { if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "refresh" })); },
  };
}

function subscribeLocal(handlers: LiveHandlers): LiveConnection {
  let stop: (() => void) | null = null;
  let closed = false;
  handlers.onStatus("connecting");
  void import("./engine/local").then((engine) => {
    if (closed) return;
    stop = engine.localSubscribe((dashboard) => { handlers.onStatus("live"); handlers.onData(dashboard as unknown as Dashboard); });
  }).catch(() => handlers.onStatus("offline"));
  return { close: () => { closed = true; stop?.(); }, refresh: () => { /* the local engine pushes on every change */ } };
}
