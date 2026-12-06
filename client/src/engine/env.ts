/**
 * Must be imported before any engine module: the engine reads its settings from process.env (as on
 * the server). In the app those come from here, and the Groww key / secret from this device's storage.
 */
type Env = Record<string, string | undefined>;
// Every `process.env` in the engine is compiled to globalThis.__tradeaiEnv (vite.config.ts define).
const g = globalThis as typeof globalThis & { __tradeaiEnv?: Env };
export const env: Env = (g.__tradeaiEnv ??= {});
Object.assign(env, { ENGINE: "on", GROWW_TOKEN_CACHE_FILE: "off", NODE_ENV: "production" });

const GROWW_KEY = "tradeai-groww";
export type DeviceGroww = { apiKey?: string; apiSecret?: string; accessToken?: string; updatedAt: string };
export function deviceGroww(): DeviceGroww | null {
  try { const value = JSON.parse(localStorage.getItem(GROWW_KEY) ?? "null") as DeviceGroww | null; return value && ((value.apiKey && value.apiSecret) || value.accessToken) ? value : null; } catch { return null; }
}
export function saveDeviceGroww(value: DeviceGroww | null) {
  if (value) localStorage.setItem(GROWW_KEY, JSON.stringify(value)); else localStorage.removeItem(GROWW_KEY);
  applyGroww();
}
function applyGroww() {
  const saved = deviceGroww();
  const set = (name: string, value: string | undefined) => { if (value) env[name] = value; else delete env[name]; };
  set("GROWW_API_KEY", saved?.apiKey);
  set("GROWW_API_SECRET", saved?.apiSecret);
  set("GROWW_ACCESS_TOKEN", saved?.accessToken);
  // Drop a token made with the previous key.
  const transport = (globalThis as typeof globalThis & { __tradepulseGrowwTransport?: { token?: unknown; tokenCooldownUntil?: number } }).__tradepulseGrowwTransport;
  if (transport) { transport.token = undefined; transport.tokenCooldownUntil = 0; }
}
applyGroww();
