/**
 * Must be imported before any engine module: the engine reads its settings from process.env (as on
 * the server). In the app those come from here, and the Groww key / secret from this device's storage.
 */
type Env = Record<string, string | undefined>;
const g = globalThis as typeof globalThis & { process?: { env: Env } };
g.process ??= { env: {} } as never;
g.process!.env ??= {};
export const env: Env = g.process!.env;
Object.assign(env, { ENGINE: "on", GROWW_TOKEN_CACHE_FILE: "off", NODE_ENV: "production" });

const GROWW_KEY = "tradeai-groww";
export type DeviceGroww = { apiKey: string; apiSecret: string; updatedAt: string };
export function deviceGroww(): DeviceGroww | null {
  try { const value = JSON.parse(localStorage.getItem(GROWW_KEY) ?? "null") as DeviceGroww | null; return value?.apiKey && value.apiSecret ? value : null; } catch { return null; }
}
export function saveDeviceGroww(value: DeviceGroww | null) {
  if (value) localStorage.setItem(GROWW_KEY, JSON.stringify(value)); else localStorage.removeItem(GROWW_KEY);
  applyGroww();
}
function applyGroww() {
  const saved = deviceGroww();
  if (saved) { env.GROWW_API_KEY = saved.apiKey; env.GROWW_API_SECRET = saved.apiSecret; }
  else { delete env.GROWW_API_KEY; delete env.GROWW_API_SECRET; }
  // Drop a token made with the previous key.
  const transport = (globalThis as typeof globalThis & { __tradepulseGrowwTransport?: { token?: unknown; tokenCooldownUntil?: number } }).__tradepulseGrowwTransport;
  if (transport) { transport.token = undefined; transport.tokenCooldownUntil = 0; }
}
applyGroww();
