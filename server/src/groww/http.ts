import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

/**
 * Portable pieces of the Groww connection, so the same engine runs on Node (server) and inside the
 * Android app: Groww's API rejects browser origins (CORS), so the app swaps in native HTTP here.
 */
let impl: typeof fetch | null = null;
/** fetch used for every Groww call (token, market data, instrument list). */
export const growwFetch: typeof fetch = (input, init) => (impl ?? globalThis.fetch)(input, init);
export function setGrowwFetch(next: typeof fetch | null) { impl = next; }

export const sha256Hex = (value: string) => bytesToHex(sha256(utf8ToBytes(value)));

export function base64UrlToUtf8(value: string): string {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  const binary = atob(base64);
  return new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
}
