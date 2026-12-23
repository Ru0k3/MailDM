import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerMaildmStatusRoutes } from "./statusRoutes";

const ENV_KEYS = [
  "DISCORD_APPLICATION_ID",
  "DISCORD_PUBLIC_KEY",
  "DISCORD_BOT_TOKEN",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GOOGLE_REDIRECT_URI",
  "DATABASE_URL",
  "CREDENTIAL_ENCRYPTION_KEY",
] as const;
const original = Object.fromEntries(
  ENV_KEYS.map(key => [key, process.env[key]])
);

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (original[key] === undefined) delete process.env[key];
    else process.env[key] = original[key];
  }
});

function statusPayload() {
  let handler: ((req: unknown, res: unknown) => unknown) | undefined;
  const app = {
    get: vi.fn((_path: string, fn: typeof handler) => (handler = fn)),
  };
  registerMaildmStatusRoutes(app as never);
  const json = vi.fn();
  const res = { setHeader: vi.fn(), json };
  handler?.({}, res);
  return json.mock.calls[0][0] as {
    status: string;
    checks: Record<string, boolean>;
  };
}

describe("MailDM status route", () => {
  it("reports booleans only and ready when everything is validly configured", () => {
    process.env.DISCORD_APPLICATION_ID = "123456789012345678";
    process.env.DISCORD_PUBLIC_KEY = "a".repeat(64);
    process.env.DISCORD_BOT_TOKEN = "test-token";
    process.env.GOOGLE_CLIENT_ID = "client";
    process.env.GOOGLE_CLIENT_SECRET = "secret";
    process.env.GOOGLE_REDIRECT_URI =
      "https://maildm.example.com/api/auth/google/callback";
    process.env.DATABASE_URL = "mysql://maildm:change-me@localhost:3306/maildm";
    process.env.CREDENTIAL_ENCRYPTION_KEY = randomBytes(32).toString("base64");

    const payload = statusPayload();
    expect(payload.status).toBe("ready");
    expect(
      Object.values(payload.checks).every(value => typeof value === "boolean")
    ).toBe(true);
    expect(JSON.stringify(payload)).not.toContain("test-token");
  });

  it("is truthful about invalid keys and missing scheduler prerequisites", () => {
    process.env.DISCORD_APPLICATION_ID = "not-a-snowflake";
    process.env.DISCORD_PUBLIC_KEY = "short";
    process.env.DISCORD_BOT_TOKEN = "";
    process.env.DATABASE_URL = "";
    process.env.CREDENTIAL_ENCRYPTION_KEY = "tiny";

    const payload = statusPayload();
    expect(payload.status).toBe("setup_required");
    expect(payload.checks.discordInteractions).toBe(false);
    expect(payload.checks.credentialEncryption).toBe(false);
    expect(payload.checks.scheduledDelivery).toBe(false);
  });
});
