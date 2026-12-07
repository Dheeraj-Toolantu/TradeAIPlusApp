import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { attachLiveSocket } from "../src/live-socket";
import { emitLive, liveViewers, throttled } from "../src/lib/live-bus";

let server: Server | null = null;
let hub: ReturnType<typeof attachLiveSocket> | null = null;
afterEach(async () => {
  hub?.close();
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = null; hub = null;
});

async function startHub(dashboard: () => Promise<unknown>, origins: string[] = []) {
  server = createServer();
  hub = attachLiveSocket(server, {
    dashboard,
    authorize: async (code) => (code === "secret" ? { ok: true } : { ok: false, error: "Access code required" }),
    originAllowed: (origin) => !origin || origins.includes(origin),
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  return `ws://127.0.0.1:${(server!.address() as AddressInfo).port}/api/live`;
}

/** Collects every message of a socket; `next()` waits for the next one. */
function inbox(socket: WebSocket) {
  const queue: Array<Record<string, unknown>> = [];
  const waiters: Array<(value: Record<string, unknown>) => void> = [];
  socket.on("message", (raw) => { const message = JSON.parse(String(raw)); const waiter = waiters.shift(); if (waiter) waiter(message); else queue.push(message); });
  return { next: () => new Promise<Record<string, unknown>>((resolve, reject) => { const queued = queue.shift(); if (queued) return resolve(queued); waiters.push(resolve); setTimeout(() => reject(new Error("no message")), 3_000); }) };
}
const opened = (socket: WebSocket) => new Promise<void>((resolve, reject) => { socket.once("open", () => resolve()); socket.once("error", reject); });

describe("live socket (/api/live)", () => {
  it("pushes the dashboard after auth and again after every engine change, with no Scan now", async () => {
    let version = 0;
    const url = await startHub(async () => ({ version: ++version }));
    const socket = new WebSocket(url);
    const messages = inbox(socket);
    await opened(socket);
    socket.send(JSON.stringify({ type: "auth", code: "secret" }));
    expect(await messages.next()).toEqual({ type: "dashboard", data: { version: 1 } });
    expect(liveViewers()).toBe(1);
    expect(hub!.clients()).toBe(1);

    // Three indices finishing their scans together: one push.
    emitLive("scan:NIFTY"); emitLive("scan:BANKNIFTY"); emitLive("scan:SENSEX");
    expect(await messages.next()).toEqual({ type: "dashboard", data: { version: 2 } });
    emitLive("positions");
    expect(await messages.next()).toEqual({ type: "dashboard", data: { version: 3 } });

    socket.close();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(liveViewers()).toBe(0);
  });

  it("refuses a wrong access code and closes the socket", async () => {
    const url = await startHub(async () => ({ secret: true }));
    const socket = new WebSocket(url);
    const messages = inbox(socket);
    await opened(socket);
    socket.send(JSON.stringify({ type: "auth", code: "wrong" }));
    expect(await messages.next()).toMatchObject({ type: "error", locked: true });
    const code = await new Promise<number>((resolve) => socket.once("close", resolve));
    expect(code).toBe(4003);
    expect(liveViewers()).toBe(0);
  });

  it("refuses browsers from other origins", async () => {
    const url = await startHub(async () => ({}), ["https://tradeai-pdlbf.web.app"]);
    const evil = new WebSocket(url, { headers: { Origin: "https://evil.example" } });
    await expect(opened(evil)).rejects.toThrow();
    const good = new WebSocket(url, { headers: { Origin: "https://tradeai-pdlbf.web.app" } });
    await opened(good);
    good.close();
  });
});

describe("throttled push", () => {
  it("collapses a burst into one call and runs again after a later event", async () => {
    let calls = 0;
    const push = throttled(() => { calls += 1; }, 50);
    push(); push(); push();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls).toBe(1);
    push();
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(calls).toBe(2);
  });
});
