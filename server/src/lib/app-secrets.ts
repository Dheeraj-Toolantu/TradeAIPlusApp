import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { doc, getDoc, setDoc } from "firebase/firestore";
import { db } from "./firebase";

/**
 * Credentials entered in the app's Settings (Groww API key / secret and the app access code), kept in
 * the shared Firestore at settings/pdlBfMobileSecrets:
 *   - the Groww key and secret are encrypted (AES-256-GCM) with SETTINGS_KEY, which lives only on the
 *     server (Cloud Run env var set by deploy.sh; locally server/.data/settings.key, generated once);
 *   - the access code is stored only as a salted scrypt hash.
 * Nothing secret is ever sent back to the app: only whether it is set and the key's last 4 characters.
 * Server environment variables (GROWW_API_KEY / GROWW_API_SECRET, APP_ACCESS_CODE) still work;
 * values saved in the app take precedence for Groww; APP_ACCESS_CODE, when set, cannot be changed in the app.
 */
const SECRETS_DOC = ["settings", "pdlBfMobileSecrets"] as const;
const HOSTED = Boolean(process.env.K_SERVICE);

type Sealed = { iv: string; tag: string; data: string };
type StoredSecrets = {
  accessCode?: { salt: string; hash: string; updatedAt: string };
  groww?: Sealed & { keyHint: string; updatedAt: string };
};

const sha = (value: string | Buffer) => createHash("sha256").update(value).digest();
const ENV_GROWW = { key: process.env.GROWW_API_KEY, secret: process.env.GROWW_API_SECRET };
const ENV_ACCESS_CODE = process.env.APP_ACCESS_CODE ?? "";

let stored: StoredSecrets = {};
let loaded: Promise<void> | null = null;
let verified: Buffer | null = null; // sha256 of the last code that matched the stored hash (scrypt is slow)
let growwSource: "app" | "server" | null = ENV_GROWW.key && ENV_GROWW.secret ? "server" : process.env.GROWW_ACCESS_TOKEN ? "server" : null;

let storage = {
  load: async (): Promise<StoredSecrets | null> => { const snapshot = await getDoc(doc(db, ...SECRETS_DOC)); return snapshot.exists() ? snapshot.data() as StoredSecrets : null; },
  save: async (value: StoredSecrets) => { await setDoc(doc(db, ...SECRETS_DOC), value); },
};
/** Tests only. */
export function configureAppSecrets(next: Partial<typeof storage> & { reset?: boolean }) {
  storage = { ...storage, ...next };
  if (next.reset) { stored = {}; loaded = null; verified = null; }
}

// ---- encryption key (server side only) ----
function settingsKey(): Buffer | null {
  if (process.env.SETTINGS_KEY) return sha(process.env.SETTINGS_KEY);
  if (HOSTED) return null; // a file would not survive a Cloud Run restart: deploy.sh sets SETTINGS_KEY
  const file = process.env.SETTINGS_KEY_FILE ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../.data/settings.key");
  try {
    if (!existsSync(file)) { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, randomBytes(32).toString("hex"), { mode: 0o600 }); }
    return sha(readFileSync(file, "utf8").trim());
  } catch { return null; }
}
function seal(plain: string, key: Buffer): Sealed {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return { iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") };
}
function unseal(sealed: Sealed, key: Buffer): string {
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(sealed.iv, "base64"));
  decipher.setAuthTag(Buffer.from(sealed.tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(sealed.data, "base64")), decipher.final()]).toString("utf8");
}

/** Groww credentials go into process.env: the Groww transport reads them on every request. */
function applyGroww() {
  const key = settingsKey();
  if (stored.groww && key) {
    try {
      const { apiKey, apiSecret } = JSON.parse(unseal(stored.groww, key)) as { apiKey: string; apiSecret: string };
      process.env.GROWW_API_KEY = apiKey;
      process.env.GROWW_API_SECRET = apiSecret;
      growwSource = "app";
      return;
    } catch {
      console.error("Saved Groww credentials could not be decrypted (SETTINGS_KEY changed?). Re-enter them in Settings.");
    }
  }
  if (ENV_GROWW.key) process.env.GROWW_API_KEY = ENV_GROWW.key; else delete process.env.GROWW_API_KEY;
  if (ENV_GROWW.secret) process.env.GROWW_API_SECRET = ENV_GROWW.secret; else delete process.env.GROWW_API_SECRET;
  growwSource = (ENV_GROWW.key && ENV_GROWW.secret) || process.env.GROWW_ACCESS_TOKEN ? "server" : null;
}

export function loadAppSecrets(): Promise<void> {
  loaded ??= storage.load()
    .then((value) => { stored = value ?? {}; applyGroww(); })
    .catch((error) => { loaded = null; throw error; });
  return loaded;
}

// ---- access code ----
const hashCode = (code: string, salt: Buffer) => scryptSync(code, salt, 32, { N: 16_384, r: 8, p: 1 });
export const MIN_CODE_LENGTH = 6;

/**
 * "open": no code anywhere and the request comes from this same machine (local development).
 * "setup": no code yet and the server is reachable from outside (Cloud Run, a tunnel, another site):
 * the first visitor must create one before anything else works.
 */
export async function accessMode(local = false): Promise<"env" | "stored" | "open" | "setup"> {
  if (ENV_ACCESS_CODE) return "env";
  await loadAppSecrets();
  if (stored.accessCode) return "stored";
  return HOSTED || !local ? "setup" : "open";
}

export async function checkAccessCode(given: string, local = false): Promise<boolean> {
  const mode = await accessMode(local);
  if (mode === "open") return true;
  if (mode === "setup" || !given) return false;
  if (mode === "env") return timingSafeEqual(sha(given), sha(ENV_ACCESS_CODE));
  const digest = sha(given);
  if (verified && timingSafeEqual(digest, verified)) return true;
  const { salt, hash } = stored.accessCode!;
  const ok = timingSafeEqual(hashCode(given, Buffer.from(salt, "base64")), Buffer.from(hash, "base64"));
  if (ok) verified = digest;
  return ok;
}

/** Creates (first run) or changes the app access code. The caller has already checked the current one. */
export async function setAccessCode(code: string): Promise<void> {
  if (ENV_ACCESS_CODE) throw new Error("The access code is set on the server (APP_ACCESS_CODE) and cannot be changed in the app.");
  if (typeof code !== "string" || code.trim().length < MIN_CODE_LENGTH) throw new Error(`The access code needs at least ${MIN_CODE_LENGTH} characters.`);
  await loadAppSecrets();
  const salt = randomBytes(16);
  stored = { ...stored, accessCode: { salt: salt.toString("base64"), hash: hashCode(code.trim(), salt).toString("base64"), updatedAt: new Date().toISOString() } };
  await storage.save(stored);
  verified = null;
}

// ---- Groww ----
export async function setGrowwCredentials(input: { apiKey?: unknown; apiSecret?: unknown; clear?: unknown }): Promise<void> {
  await loadAppSecrets();
  if (input.clear === true) {
    const { groww: _removed, ...rest } = stored;
    stored = rest;
  } else {
    const apiKey = String(input.apiKey ?? "").trim();
    const apiSecret = String(input.apiSecret ?? "").trim();
    if (apiKey.length < 8 || apiSecret.length < 8) throw new Error("Enter both the Groww API key and the API secret.");
    if (apiKey.length > 4096 || apiSecret.length > 4096 || /\s/.test(apiKey + apiSecret)) throw new Error("That does not look like a Groww API key / secret.");
    const key = settingsKey();
    if (!key) throw new Error("The server has no SETTINGS_KEY to encrypt credentials with (re-run deploy.sh).");
    stored = { ...stored, groww: { ...seal(JSON.stringify({ apiKey, apiSecret }), key), keyHint: apiKey.slice(-4), updatedAt: new Date().toISOString() } };
  }
  await storage.save(stored);
  applyGroww();
  // Drop any token generated with the previous key.
  const transport = (globalThis as typeof globalThis & { __tradepulseGrowwTransport?: { token?: unknown; tokenCooldownUntil?: number } }).__tradepulseGrowwTransport;
  if (transport) { transport.token = undefined; transport.tokenCooldownUntil = 0; }
}

/** What the app may know: no secret values. */
export async function credentialsStatus() {
  const mode = await accessMode(true);
  return {
    groww: {
      configured: growwSource !== null,
      source: growwSource,
      keyHint: growwSource === "app" ? stored.groww?.keyHint ?? null : null,
      updatedAt: growwSource === "app" ? stored.groww?.updatedAt ?? null : null,
      canSave: settingsKey() !== null,
    },
    accessCode: { set: mode === "env" || mode === "stored", source: mode === "env" ? "server" : mode === "stored" ? "app" : null, updatedAt: stored.accessCode?.updatedAt ?? null },
  };
}
