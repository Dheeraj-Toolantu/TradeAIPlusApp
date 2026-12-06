import { base64UrlToUtf8 } from "../groww/http";

/** Groww credential checks shared by the server (lib/app-secrets.ts) and the Android app (client/src/engine). */

/** Expiry (ms) of a Groww access token (a JWT), or null when it carries none. */
export function tokenExpiry(token: string): number | null {
  try {
    const part = token.split(".")[1];
    if (!part) return null;
    const exp = (JSON.parse(base64UrlToUtf8(part)) as { exp?: number }).exp;
    return typeof exp === "number" ? exp * 1000 : null;
  } catch { return null; }
}

/** Checks an API key + secret and / or an access token entered in Settings. Returns the cleaned values. */
export function validateGrowwInput(input: { apiKey?: unknown; apiSecret?: unknown; accessToken?: unknown }) {
  const apiKey = String(input.apiKey ?? "").trim();
  const apiSecret = String(input.apiSecret ?? "").trim();
  const accessToken = String(input.accessToken ?? "").trim().replace(/^Bearer\s+/i, "");
  const pair = Boolean(apiKey || apiSecret);
  if (pair && (apiKey.length < 8 || apiSecret.length < 8)) throw new Error("Enter both the Groww API key and the API secret (or only an access token).");
  if (!pair && !accessToken) throw new Error("Enter the Groww API key and secret, or an access token.");
  if ([apiKey, apiSecret, accessToken].some((value) => value.length > 8192 || /\s/.test(value))) throw new Error("That does not look like a Groww key / token (no spaces allowed).");
  if (accessToken && accessToken.length < 20) throw new Error("That access token is too short.");
  const expiresAt = accessToken ? tokenExpiry(accessToken) : null;
  if (accessToken && expiresAt !== null && expiresAt <= Date.now()) throw new Error("That access token has already expired. Generate a new one in Groww.");
  return { apiKey, apiSecret, accessToken, expiresAt };
}

