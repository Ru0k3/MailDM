import { afterEach, describe, expect, it } from "vitest";
import { registerMaildmStatusRoutes } from "./statusRoutes";

type Handler = (req: unknown, res: FakeRes) => unknown;

class FakeRes {
  headers: Record<string, string> = {};
  body: Record<string, unknown> | undefined;
  setHeader(name: string, value: string) {
    this.headers[name] = value;
    return this;
  }
  json(payload: Record<string, unknown>) {
    this.body = payload;
    return this;
  }
}

function statusHandler(): Handler {
  let handler: Handler | undefined;
  const app = {
    get(path: string, fn: Handler) {
      expect(path).toBe("/api/maildm/status");
      handler = fn;
    },
  };
  registerMaildmStatusRoutes(app as never);
  if (!handler) throw new Error("status route was not registered");
  return handler;
}

const KEYS = [
  "DISCORD_APPLICATION_ID",
  "DISCORD_PUBLIC_KEY",
  "DISCORD_BOT_TOKEN",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GOOGLE_REDIRECT_URI",
  "DATABASE_URL",
  "CREDENTIAL_ENCRYPTION_KEY",
];
const saved = new Map(KEYS.map(k => [k, process.env[k]]));

function setAll(overrides: Record<string, string | undefined> = {}) {
  const valid: Record<string, string> = {
    DISCORD_APPLICATION_ID: "123456789012345678",
    DISCORD_PUBLIC_KEY: "cd".repeat(32),
    DISCORD_BOT_TOKEN: "fake-token",
    GOOGLE_CLIENT_ID: "id",
    GOOGLE_CLIENT_SECRET: "secret",
    GOOGLE_REDIRECT_URI: "https://maildm.example.com/cb",
    DATABASE_URL: "mysql://u:p@host/db",
    CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 3).toString("base64"),
  };
  for (const key of KEYS) {
    const value = key in overrides ? overrides[key] : valid[key];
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

describe("GET /api/maildm/status (coverage edges)", () => {
  it("reports ready with no-store and leaks no secret values", () => {
    setAll();
    const res = new FakeRes();
    statusHandler()({}, res);
    expect(res.headers["Cache-Control"]).toBe("no-store");
    expect(res.body).toMatchObject({
      service: "MailDM",
      status: "ready",
      checks: {
        discordInteractions: true,
        gmailOAuth: true,
        credentialEncryption: true,
        scheduledDelivery: true,
      },
    });
    expect(typeof res.body?.generatedAt).toBe("string");
    expect(JSON.stringify(res.body)).not.toContain("fake-token");
    expect(JSON.stringify(res.body)).not.toContain("secret");
  });

  it("flips each check independently when its prerequisite breaks", () => {
    const cases: Array<[Record<string, string | undefined>, string]> = [
      [{ DISCORD_APPLICATION_ID: "abc" }, "discordInteractions"],
      [{ DISCORD_PUBLIC_KEY: "short" }, "discordInteractions"],
      [{ DISCORD_BOT_TOKEN: undefined }, "discordInteractions"],
      [{ GOOGLE_CLIENT_SECRET: undefined }, "gmailOAuth"],
      [{ CREDENTIAL_ENCRYPTION_KEY: "not-a-key" }, "credentialEncryption"],
      [{ DATABASE_URL: undefined }, "scheduledDelivery"],
    ];
    for (const [overrides, check] of cases) {
      setAll(overrides);
      const res = new FakeRes();
      statusHandler()({}, res);
      expect(res.body?.status).toBe("setup_required");
      expect((res.body?.checks as Record<string, boolean>)[check]).toBe(false);
    }
  });

  it("reports setup_required with every check false when nothing is configured", () => {
    setAll(Object.fromEntries(KEYS.map(k => [k, undefined])));
    const res = new FakeRes();
    statusHandler()({}, res);
    expect(res.body).toMatchObject({
      status: "setup_required",
      checks: {
        discordInteractions: false,
        gmailOAuth: false,
        credentialEncryption: false,
        scheduledDelivery: false,
      },
    });
  });
});
