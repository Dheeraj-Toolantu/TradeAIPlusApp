import { Capacitor } from "@capacitor/core";
import { LocalNotifications } from "@capacitor/local-notifications";
import { num, type Dashboard } from "./api";

/**
 * Phone notifications for "setup ready" (a confirmed PDL-BF breakdown failure) and "trade placed",
 * worked out from each dashboard refresh. Android: local notifications; browser: the Notification API.
 * Each event notifies once per device (ids remembered in localStorage).
 */
const SETTING_KEY = "tradeai-notify";
const SEEN_KEY = "tradeai-notified";
const native = Capacitor.isNativePlatform();

export const notifySetting = {
  get: () => localStorage.getItem(SETTING_KEY) !== "off",
  set: (on: boolean) => localStorage.setItem(SETTING_KEY, on ? "on" : "off"),
};
export const notificationsSupported = () => native || "Notification" in window;

export async function requestNotificationPermission(): Promise<boolean> {
  try {
    if (native) {
      const current = await LocalNotifications.checkPermissions();
      if (current.display === "granted") return true;
      return (await LocalNotifications.requestPermissions()).display === "granted";
    }
    if (!("Notification" in window)) return false;
    if (Notification.permission === "granted") return true;
    return (await Notification.requestPermission()) === "granted";
  } catch { return false; }
}

let nextId = Math.floor(Date.now() / 1000) % 1_000_000;
async function show(title: string, body: string) {
  try {
    if (native) {
      await LocalNotifications.schedule({ notifications: [{ id: nextId++, title, body, largeBody: body }] });
    } else if ("Notification" in window && Notification.permission === "granted") {
      new Notification(title, { body, icon: "/icon.svg", tag: title });
    }
  } catch { /* notifications are best effort */ }
}

function loadSeen(): Set<string> | null {
  try { const list = JSON.parse(localStorage.getItem(SEEN_KEY) ?? "null") as string[] | null; return list ? new Set(list) : null; } catch { return null; }
}
function saveSeen(seen: Set<string>) { localStorage.setItem(SEEN_KEY, JSON.stringify([...seen].slice(-400))); }

const READY = new Set(["CONFIRMED", "ENTRY_PENDING"]);

/** The notifications this refresh would raise (pure; tested in the browser build). */
export function newEvents(data: Dashboard, seen: Set<string>) {
  const events: Array<{ id: string; title: string; body: string }> = [];
  for (const signal of data.signals) {
    if (!READY.has(signal.state)) continue;
    const id = `ready:${signal.setupId}`;
    if (seen.has(id)) continue;
    const level = signal.levelKind === "PDL" ? "previous-day low" : "previous 4H low";
    events.push({ id, title: `Setup ready · ${signal.underlying} ${signal.strike} ${signal.optionType}`, body: `Breakdown failure confirmed at the ${level} ₹${num(signal.level)}. Entry ~₹${num(signal.entryReference)} · SL ₹${num(signal.stopLoss)} · Target ₹${num(signal.target)}${signal.oi ? ` · OI: ${signal.oi.label}` : ""}` });
  }
  for (const event of data.autoTrader.events) {
    if (event.status !== "PLACED") continue;
    const id = `placed:${event.at}:${event.index}`;
    if (seen.has(id)) continue;
    events.push({ id, title: `Trade placed · ${event.index}`, body: event.text || "PDL-BF trade placed on the paper Smart Scalper" });
  }
  return events;
}

export function notifyFromDashboard(data: Dashboard) {
  let seen = loadSeen();
  const events = newEvents(data, seen ?? new Set());
  if (!seen) { seen = new Set(events.map((event) => event.id)); saveSeen(seen); return; } // first run: no backlog
  if (!events.length) return;
  for (const event of events) seen.add(event.id);
  saveSeen(seen);
  if (!notifySetting.get()) return;
  for (const event of events.slice(0, 5)) void show(event.title, event.body);
}
