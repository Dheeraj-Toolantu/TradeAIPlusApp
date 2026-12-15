import { Capacitor } from "@capacitor/core";
import { Clipboard } from "@capacitor/clipboard";
import { Camera } from "@capacitor/camera";
import { TextRecognition } from "@capacitor-mlkit/text-recognition";

/**
 * Reading the Groww values without typing them: photograph the text (or pick a screenshot) and read it
 * on the phone with Google ML Kit text recognition (works offline), or paste. Android app only.
 */
const native = Capacitor.isNativePlatform();
export const textScanSupported = () => native;

/** Takes a photo (camera) or picks a screenshot (photos) and returns the text in it; null when cancelled. */
export async function readTextFromImage(source: "camera" | "photos"): Promise<string | null> {
  let uri: string | undefined;
  try {
    if (source === "camera") uri = (await Camera.takePhoto({ quality: 100, correctOrientation: true })).uri;
    else uri = (await Camera.chooseFromGallery({ limit: 1, allowMultipleSelection: false })).results[0]?.uri;
  } catch (error) {
    if (error instanceof Error && /cancel/i.test(error.message)) return null;
    throw error;
  }
  if (!uri) return null;
  const { text } = await TextRecognition.processImage({ path: uri });
  return text.trim() || null;
}

/**
 * The value for one field out of recognised text. Text recognition breaks long values over lines and
 * may add spaces, so a token is looked for with all whitespace removed; a key / secret is the longest
 * key-like word. Labelled text (GROWW_API_KEY: …) is handled by extractGrowwFields first.
 */
export function valueFromText(field: "token" | "key" | "secret", text: string): string {
  if (field === "token") {
    const compact = text.replace(/\s+/g, "");
    const jwt = compact.match(/[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/);
    if (jwt) return jwt[0];
  }
  const words = text.split(/\s+/).map((word) => word.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9=]+$/g, "")).filter((word) => /^[A-Za-z0-9_\-.+/=]{12,}$/.test(word));
  return words.sort((left, right) => right.length - left.length)[0] ?? "";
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
