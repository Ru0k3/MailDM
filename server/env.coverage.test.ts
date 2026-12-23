import { afterEach, describe, expect, it } from "vitest";
import { ENV, validateEnv } from "./env";

// A fully-valid baseline; each case breaks exactly one thing so the error
// message can be pinned to that variable. Values are fakes.
const VALID: Record<string, string> = {
  DISCORD_APPLICATION_ID: "123456789012345678",
  DISCORD_PUBLIC_KEY: "ab".repeat(32),
  DISCORD_BOT_TOKEN: "fake-bot-token",
  GOOGLE_CLIENT_ID: "fake-client-id",
  GOOGLE_CLIENT_SECRET: "fake-client-secret",
  GOOGLE_REDIRECT_URI: "https://maildm.example.com/api/auth/google/callback",
  DATABASE_URL: "mysql://user:pass@db.example.com:3306/maildm?ssl=true",
  CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
  CREDENTIAL_ENCRYPTION_KEY_PREVIOUS: Buffer.alloc(32, 9).toString("base64"),
  TRUST_PROXY: "1",
  NODE_ENV: "production",
  PORT: "8080",
};
const KEYS = Object.keys(VALID);
const saved = new Map(KEYS.map(k => [k, process.env[k]]));

function setEnv(overrides: Record<string, string | undefined> = {}) {
  for (const key of KEYS) {
    const value = key in overrides ? overrides[key] : VALID[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

afterEach(() => {
  for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("ENV accessors", () => {
  it("reads lazily from process.env; TRUST_PROXY defaults to 1 hop", () => {
    setEnv({ PORT: "4321", TRUST_PROXY: "2" });
    expect(ENV.discordApplicationId).toBe(VALID.DISCORD_APPLICATION_ID);
    expect(ENV.trustProxy).toBe(2);
    expect(ENV.port).toBe(4321);
    expect(ENV.isProduction).toBe(true);

    setEnv({
      NODE_ENV: "development",
      TRUST_PROXY: undefined,
      PORT: undefined,
    });
    expect(ENV.isProduction).toBe(false);
    expect(ENV.trustProxy).toBe(1);
    expect(ENV.port).toBe(3000);

    setEnv({ TRUST_PROXY: "0" });
    expect(ENV.trustProxy).toBe(0);
    // Invalid values fall back to 1 in the getter; validateEnv rejects them.
    setEnv({ TRUST_PROXY: "banana" });
    expect(ENV.trustProxy).toBe(1);
  });

  it("defaults every secret to empty and NODE_ENV to development when unset", () => {
    setEnv(Object.fromEntries(KEYS.map(k => [k, undefined])));
    expect(ENV.discordBotToken).toBe("");
    expect(ENV.googleClientSecret).toBe("");
    expect(ENV.databaseUrl).toBe("");
    expect(ENV.credentialEncryptionKey).toBe("");
    expect(ENV.nodeEnv).toBe("development");
  });
});

describe("validateEnv", () => {
  it("accepts a complete valid configuration (http redirect + mysql2 URL too)", () => {
    setEnv();
    expect(() => validateEnv()).not.toThrow();
    setEnv({
      GOOGLE_REDIRECT_URI: "http://localhost:3000/api/auth/google/callback",
      DATABASE_URL: "mysql2://user:pass@localhost/maildm",
      CREDENTIAL_ENCRYPTION_KEY_PREVIOUS: undefined,
      TRUST_PROXY: undefined,
      NODE_ENV: "test",
      PORT: "1",
    });
    expect(() => validateEnv()).not.toThrow();
  });

  it("collects every missing variable in one error, naming variables not values", () => {
    setEnv(Object.fromEntries(KEYS.map(k => [k, undefined])));
    let message = "";
    try {
      validateEnv();
    } catch (error) {
      message = (error as Error).message;
    }
    for (const name of [
      "DISCORD_APPLICATION_ID",
      "DISCORD_BOT_TOKEN",
      "DISCORD_PUBLIC_KEY",
      "GOOGLE_CLIENT_ID",
      "GOOGLE_CLIENT_SECRET",
      "GOOGLE_REDIRECT_URI",
      "DATABASE_URL",
      "CREDENTIAL_ENCRYPTION_KEY",
    ]) {
      expect(message).toContain(`${name} is required`);
    }
    expect(message).toContain("Invalid MailDM configuration");
  });

  it("treats whitespace-only values as missing", () => {
    setEnv({ DISCORD_BOT_TOKEN: "   " });
    expect(() => validateEnv()).toThrow("DISCORD_BOT_TOKEN is required");
  });

  it.each([
    [
      "DISCORD_APPLICATION_ID",
      "not-numeric",
      "DISCORD_APPLICATION_ID must be the numeric",
    ],
    [
      "DISCORD_APPLICATION_ID",
      "123",
      "DISCORD_APPLICATION_ID must be the numeric",
    ],
    [
      "DISCORD_PUBLIC_KEY",
      "abcd",
      "DISCORD_PUBLIC_KEY must be 64 hex characters",
    ],
    [
      "DISCORD_PUBLIC_KEY",
      "zz".repeat(32),
      "DISCORD_PUBLIC_KEY must be 64 hex characters",
    ],
    [
      "GOOGLE_REDIRECT_URI",
      "not a url",
      "GOOGLE_REDIRECT_URI must be a valid http(s) URL",
    ],
    [
      "GOOGLE_REDIRECT_URI",
      "ftp://example.com/cb",
      "GOOGLE_REDIRECT_URI must be a valid http(s) URL",
    ],
    [
      "DATABASE_URL",
      "postgres://user:pass@host/db",
      "DATABASE_URL must be a mysql://",
    ],
    ["DATABASE_URL", "://broken", "DATABASE_URL must be a mysql://"],
    [
      "CREDENTIAL_ENCRYPTION_KEY",
      Buffer.alloc(16).toString("base64"),
      "CREDENTIAL_ENCRYPTION_KEY must be canonical base64",
    ],
    [
      "GOOGLE_REDIRECT_URI",
      "http://maildm.example.com/api/auth/google/callback",
      "GOOGLE_REDIRECT_URI must use https:// in production",
    ],
    [
      "CREDENTIAL_ENCRYPTION_KEY",
      // Junk the lenient decoder ignores: decodes to 32 bytes, not canonical.
      `${Buffer.alloc(32, 7).toString("base64")}!`,
      "CREDENTIAL_ENCRYPTION_KEY must be canonical base64",
    ],
    [
      "CREDENTIAL_ENCRYPTION_KEY",
      // Missing padding.
      Buffer.alloc(32, 7).toString("base64").replace(/=+$/, ""),
      "CREDENTIAL_ENCRYPTION_KEY must be canonical base64",
    ],
    [
      "CREDENTIAL_ENCRYPTION_KEY",
      // Trailing whitespace: runtime parseKey would reject this too.
      `${Buffer.alloc(32, 7).toString("base64")} `,
      "CREDENTIAL_ENCRYPTION_KEY must be canonical base64",
    ],
    [
      "CREDENTIAL_ENCRYPTION_KEY_PREVIOUS",
      "not-a-key",
      "CREDENTIAL_ENCRYPTION_KEY_PREVIOUS must be canonical base64",
    ],
    [
      "CREDENTIAL_ENCRYPTION_KEY_PREVIOUS",
      Buffer.alloc(16).toString("base64"),
      "CREDENTIAL_ENCRYPTION_KEY_PREVIOUS must be canonical base64",
    ],
    ["TRUST_PROXY", "-1", "TRUST_PROXY must be an integer between 0 and 10"],
    ["TRUST_PROXY", "1.5", "TRUST_PROXY must be an integer between 0 and 10"],
    ["TRUST_PROXY", "true", "TRUST_PROXY must be an integer between 0 and 10"],
    ["PORT", "0", "PORT must be an integer between 1 and 65535"],
    ["PORT", "65536", "PORT must be an integer between 1 and 65535"],
    ["PORT", "abc", "PORT must be an integer between 1 and 65535"],
    ["PORT", "80.5", "PORT must be an integer between 1 and 65535"],
    [
      "NODE_ENV",
      "staging",
      "NODE_ENV must be development, test, or production",
    ],
  ])("rejects %s=%s", (name, value, fragment) => {
    setEnv({ [name]: value });
    expect(() => validateEnv()).toThrow(fragment);
  });

  it("names the unsupported NODE_ENV value; empty NODE_ENV means development", () => {
    setEnv({ NODE_ENV: "staging" });
    expect(() => validateEnv()).toThrow(
      'NODE_ENV must be development, test, or production; got "staging"'
    );
    setEnv({ NODE_ENV: "" });
    expect(ENV.nodeEnv).toBe("development");
    expect(() => validateEnv()).not.toThrow();
  });

  it("allows an http redirect URI outside production only", () => {
    setEnv({
      NODE_ENV: "development",
      GOOGLE_REDIRECT_URI: "http://localhost:3000/api/auth/google/callback",
    });
    expect(() => validateEnv()).not.toThrow();
    setEnv({
      NODE_ENV: "production",
      GOOGLE_REDIRECT_URI: "http://localhost:3000/api/auth/google/callback",
    });
    expect(() => validateEnv()).toThrow(
      "GOOGLE_REDIRECT_URI must use https:// in production"
    );
  });

  it("never echoes secret values in the error", () => {
    setEnv({
      DISCORD_APPLICATION_ID: "bad",
      GOOGLE_CLIENT_SECRET: "super-secret-value",
    });
    try {
      validateEnv();
      expect.unreachable();
    } catch (error) {
      expect((error as Error).message).not.toContain("super-secret-value");
    }
  });
});
