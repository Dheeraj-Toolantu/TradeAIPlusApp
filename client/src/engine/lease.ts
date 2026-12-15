import { doc, runTransaction } from "firebase/firestore";
import { db } from "../../../server/src/lib/firebase";

/**
 * One device trades at a time: the phone that holds settings/pdlBfEngineLease places trades and manages
 * exits; any other phone with the app open is a viewer. The lease is renewed every 20 s and expires
 * 60 s after the last renewal, so when the trading phone closes the app another one can take over.
 */
const LEASE_DOC = ["settings", "pdlBfEngineLease"] as const;
const TTL_MS = 60_000;
const RENEW_MS = 20_000;

type Lease = { holder: string; device: string; until: number; since: number };
const DEVICE_KEY = "tradeai-device-id";
export const deviceId = (() => {
  let id = localStorage.getItem(DEVICE_KEY);
  if (!id) { id = crypto.randomUUID(); localStorage.setItem(DEVICE_KEY, id); }
  return id;
})();
const deviceLabel = () => { const match = navigator.userAgent.match(/Android [\d.]+; ([^;)]+)/); return (match?.[1] ?? "Android phone").trim().slice(0, 40); };

const state = { held: false, until: 0, other: null as Lease | null, lastError: null as string | null, timer: null as ReturnType<typeof setInterval> | null };

/** True only while this phone holds an unexpired lease (checked by every trading tick). */
export const leaseHeld = () => state.held && state.until > Date.now();

async function renew(force = false) {
  try {
    const result = await runTransaction(db, async (transaction) => {
      const ref = doc(db, ...LEASE_DOC);
      const snapshot = await transaction.get(ref);
      const current = snapshot.exists() ? snapshot.data() as Lease : null;
      const now = Date.now();
      if (current && current.holder !== deviceId && current.until > now && !force) return { held: false, other: current };
      const next: Lease = { holder: deviceId, device: deviceLabel(), until: now + TTL_MS, since: current?.holder === deviceId ? current.since : now };
      transaction.set(ref, next);
      return { held: true, other: null, until: next.until };
    });
    state.held = result.held;
    state.until = result.held ? result.until ?? 0 : 0;
    state.other = result.other;
    state.lastError = null;
  } catch (error) {
    state.lastError = error instanceof Error ? error.message : String(error);
    if (state.until <= Date.now()) state.held = false;
  }
}

export function startLease() {
  if (state.timer) return;
  void renew();
  state.timer = setInterval(() => { void renew(); }, RENEW_MS);
  // Coming back to the foreground: renew at once (timers are paused while the app is in the background).
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") void renew(); });
}

/** Make this phone the trading engine even if another device holds the lease. */
export async function takeOverLease() { await renew(true); return leaseStatus(); }

export function leaseStatus() {
  return {
    thisDevice: leaseHeld(),
    otherDevice: state.other && state.other.until > Date.now() ? state.other.device : null,
    lastError: state.lastError,
  };
}
