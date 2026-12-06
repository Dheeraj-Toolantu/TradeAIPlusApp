import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { accessMode, checkAccessCode, validateGrowwInput, configureAppSecrets, credentialsStatus, setAccessCode, setGrowwCredentials } from "../src/lib/app-secrets";

let saved: Record<string, unknown> | null = null;
beforeEach(() => {
  saved = null;
  process.env.SETTINGS_KEY = "test-settings-key";
  delete process.env.GROWW_API_KEY; delete process.env.GROWW_API_SECRET;
  configureAppSecrets({ reset: true, load: async () => saved as never, save: async (value) => { saved = JSON.parse(JSON.stringify(value)); } });
});
afterEach(() => { delete process.env.GROWW_ACCESS_TOKEN; delete process.env.SETTINGS_KEY; delete process.env.GROWW_API_KEY; delete process.env.GROWW_API_SECRET; });

describe("credentials entered in Settings", () => {
  it("encrypts the Groww key and secret at rest and applies them to the transport", async () => {
    await setGrowwCredentials({ apiKey: "growwKey-ABCD1234", apiSecret: "growwSecret-XYZ987" });
    const raw = JSON.stringify(saved);
    expect(raw).not.toContain("growwKey-ABCD1234");
    expect(raw).not.toContain("growwSecret-XYZ987");
    expect(process.env.GROWW_API_KEY).toBe("growwKey-ABCD1234");
    expect(process.env.GROWW_API_SECRET).toBe("growwSecret-XYZ987");
    const status = await credentialsStatus();
    expect(status.groww).toMatchObject({ configured: true, source: "app", keyHint: "1234" });
    expect(JSON.stringify(status)).not.toContain("growwSecret");

    // A restart decrypts them again from the database.
    delete process.env.GROWW_API_KEY; delete process.env.GROWW_API_SECRET;
    configureAppSecrets({ reset: true });
    await credentialsStatus();
    expect(process.env.GROWW_API_SECRET).toBe("growwSecret-XYZ987");

    await setGrowwCredentials({ clear: true });
    expect(process.env.GROWW_API_KEY).toBeUndefined();
    expect((await credentialsStatus()).groww.configured).toBe(false);
  });

  it("accepts a Groww access token instead of the key and secret", async () => {
    const jwt = (exp: number) => `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ exp })).toString("base64url")}.c2lnbmF0dXJlLXNpZ25hdHVyZQ`;
    const token = jwt(Math.floor(Date.now() / 1000) + 3600);
    await setGrowwCredentials({ accessToken: `Bearer ${token}` });
    expect(JSON.stringify(saved)).not.toContain(token);
    expect(process.env.GROWW_ACCESS_TOKEN).toBe(token);
    expect(process.env.GROWW_API_KEY).toBeUndefined();
    const status = await credentialsStatus();
    expect(status.groww).toMatchObject({ configured: true, hasToken: true, hasKey: false });
    expect(status.groww.tokenExpiresAt).toBeGreaterThan(Date.now());
    expect(() => validateGrowwInput({ accessToken: jwt(Math.floor(Date.now() / 1000) - 60) })).toThrow(/expired/);
    expect(() => validateGrowwInput({})).toThrow(/access token/);
    await setGrowwCredentials({ clear: true });
    expect(process.env.GROWW_ACCESS_TOKEN).toBeUndefined();
  });

  it("rejects incomplete Groww credentials", async () => {
    await expect(setGrowwCredentials({ apiKey: "growwKey-ABCD1234", apiSecret: "" })).rejects.toThrow(/both/);
  });

  it("stores only a hash of the access code and checks it", async () => {
    await expect(setAccessCode("12345")).rejects.toThrow(/6 characters/);
    await setAccessCode("tiger-2026");
    expect(JSON.stringify(saved)).not.toContain("tiger-2026");
    expect(await checkAccessCode("tiger-2026")).toBe(true);
    expect(await checkAccessCode("tiger-2027")).toBe(false);
    expect(await checkAccessCode("")).toBe(false);
    await setAccessCode("lion-2026!");
    expect(await checkAccessCode("tiger-2026")).toBe(false);
    expect(await checkAccessCode("lion-2026!")).toBe(true);
    expect((await credentialsStatus()).accessCode).toMatchObject({ set: true, source: "app" });
  });

  it("is open only to this machine until a code is set; remote callers must create one first", async () => {
    expect(await checkAccessCode("", true)).toBe(true);
    expect(await checkAccessCode("")).toBe(false);
    expect(await accessMode()).toBe("setup");
    expect((await credentialsStatus()).accessCode.set).toBe(false);
  });
});
