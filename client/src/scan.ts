import { Capacitor } from "@capacitor/core";
import { Clipboard } from "@capacitor/clipboard";
import { BarcodeFormat, BarcodeScanner } from "@capacitor-mlkit/barcode-scanning";

/**
 * Reading the Groww access token without typing it: scan a QR code with the camera, or paste.
 * Android: Google's code scanner (ML Kit, no camera permission needed). Browser: BarcodeDetector +
 * the camera, where the browser supports it (see QrScanSheet).
 */
const native = Capacitor.isNativePlatform();
export const browserQrSupported = () => !native && "BarcodeDetector" in window && Boolean(navigator.mediaDevices?.getUserMedia);
export const qrScanSupported = () => native || browserQrSupported();

/** Android: scans one QR code and returns its text (null when cancelled). */
export async function scanQrNative(): Promise<string | null> {
  const { supported } = await BarcodeScanner.isSupported();
  if (!supported) throw new Error("This phone cannot scan codes (no Google Play services).");
  const { available } = await BarcodeScanner.isGoogleBarcodeScannerModuleAvailable();
  if (!available) {
    await BarcodeScanner.installGoogleBarcodeScannerModule();
    throw new Error("Installing Google's code scanner… try Scan again in a few seconds.");
  }
  try {
    const { barcodes } = await BarcodeScanner.scan({ formats: [BarcodeFormat.QrCode, BarcodeFormat.DataMatrix, BarcodeFormat.Pdf417, BarcodeFormat.Aztec] });
    const value = barcodes[0]?.rawValue || barcodes[0]?.displayValue || "";
    return value.trim() || null;
  } catch (error) {
    if (error instanceof Error && /cancel/i.test(error.message)) return null;
    throw error;
  }
}

export async function pasteText(): Promise<string> {
  if (native) { const { value } = await Clipboard.read(); return String(value ?? "").trim(); }
  return (await navigator.clipboard.readText()).trim();
}

/** Pulls a token out of scanned or pasted text (a bare token, "Bearer …", JSON, or key=value text). */
export function extractToken(text: string): string {
  const value = text.trim();
  try {
    const json = JSON.parse(value) as Record<string, unknown>;
    const found = json.access_token ?? json.accessToken ?? json.token;
    if (typeof found === "string") return found.trim();
  } catch { /* not JSON */ }
  const jwt = value.match(/[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/);
  if (jwt) return jwt[0];
  const pair = value.match(/(?:access_token|accessToken|token)\s*[:=]\s*"?([^\s"&]+)/i);
  if (pair) return pair[1];
  return value.replace(/^Bearer\s+/i, "");
}

export type GrowwFields = { accessToken?: string; apiKey?: string; apiSecret?: string };
const NAMES: Record<keyof GrowwFields, RegExp> = {
  accessToken: /^(groww_access_token|access_token|accesstoken|token)$/i,
  apiKey: /^(groww_api_key|api_key|apikey|key)$/i,
  apiSecret: /^(groww_api_secret|api_secret|apisecret|secret)$/i,
};
const fieldOf = (name: string) => (Object.keys(NAMES) as Array<keyof GrowwFields>).find((field) => NAMES[field].test(name.trim()));

/**
 * Named Groww values in scanned / pasted text: JSON ({"GROWW_API_KEY": "…"}), env lines
 * (GROWW_API_KEY=…), or a query string (api_key=…&api_secret=…). Empty when the text is a bare value.
 */
export function extractGrowwFields(text: string): GrowwFields {
  const out: GrowwFields = {};
  const value = text.trim();
  try {
    const json = JSON.parse(value) as Record<string, unknown>;
    if (json && typeof json === "object") for (const [name, item] of Object.entries(json)) { const field = fieldOf(name); if (field && typeof item === "string" && item.trim()) out[field] = item.trim(); }
    return out;
  } catch { /* not JSON */ }
  for (const match of value.matchAll(/(?:^|[\s&;,?])(?:export\s+)?([A-Za-z_]+)\s*[:=]\s*"?([^\s"&;,]+)"?/g)) {
    const field = fieldOf(match[1]);
    if (field && !out[field]) out[field] = match[2];
  }
  if (out.accessToken) out.accessToken = out.accessToken.replace(/^Bearer\s+/i, "");
  return out;
}
