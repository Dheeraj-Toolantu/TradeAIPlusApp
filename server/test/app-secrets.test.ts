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
  const jwt = (exp: number) => `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ exp })).toString("base64url")}.c2lnbmF0dXJlLXNpZ25hdHVyZQ`;

  it("uses GROWW_ACCESS_TOKEN, GROWW_API_KEY and GROWW_API_SECRET together, encrypted at rest", async () => {
    const token = jwt(Math.floor(Date.now() / 1000) + 3600);
    await expect(setGrowwCredentials({ apiKey: "growwKey-ABCD1234", apiSecret: "growwSecret-XYZ987" })).rejects.toThrow(/GROWW_ACCESS_TOKEN/);
    await expect(setGrowwCredentials({ accessToken: token })).rejects.toThrow(/GROWW_API_KEY, GROWW_API_SECRET/);
    await setGrowwCredentials({ accessToken: `Bearer ${token}`, apiKey: "growwKey-ABCD1234", apiSecret: "growwSecret-XYZ987" });
    const raw = JSON.stringify(saved);
    for (const secret of [token, "growwKey-ABCD1234", "growwSecret-XYZ987"]) expect(raw).not.toContain(secret);
    expect(process.env).toMatchObject({ GROWW_ACCESS_TOKEN: token, GROWW_API_KEY: "growwKey-ABCD1234", GROWW_API_SECRET: "growwSecret-XYZ987" });
    const status = await credentialsStatus();
    expect(status.groww).toMatchObject({ configured: true, source: "app", hasToken: true, hasKey: true, keyHint: "1234" });
    expect(status.groww.tokenExpiresAt).toBeGreaterThan(Date.now());
    expect(JSON.stringify(status)).not.toContain("growwSecret");

    // The daily token can be replaced on its own: the key and secret stay.
    const next = jwt(Math.floor(Date.now() / 1000) + 7200);
    await setGrowwCredentials({ accessToken: next });
    expect(process.env).toMatchObject({ GROWW_ACCESS_TOKEN: next, GROWW_API_KEY: "growwKey-ABCD1234", GROWW_API_SECRET: "growwSecret-XYZ987" });

    // A restart decrypts all three again from the database.
    for (const name of ["GROWW_ACCESS_TOKEN", "GROWW_API_KEY", "GROWW_API_SECRET"]) delete process.env[name];
    configureAppSecrets({ reset: true });
    await credentialsStatus();
    expect(process.env).toMatchObject({ GROWW_ACCESS_TOKEN: next, GROWW_API_SECRET: "growwSecret-XYZ987" });

    expect(() => validateGrowwInput({ accessToken: jwt(Math.floor(Date.now() / 1000) - 60) })).toThrow(/expired/);
    await setGrowwCredentials({ clear: true });
    expect(process.env.GROWW_ACCESS_TOKEN).toBeUndefined();
    expect(process.env.GROWW_API_KEY).toBeUndefined();
    expect((await credentialsStatus()).groww.configured).toBe(false);
  });

  it("rejects incomplete Groww credentials", async () => {
    await expect(setGrowwCredentials({ apiKey: "growwKey-ABCD1234", apiSecret: "" })).rejects.toThrow(/GROWW_API_KEY and GROWW_API_SECRET/);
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
