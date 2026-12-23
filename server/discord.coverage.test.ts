import { generateKeyPairSync, sign } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./db", () => ({ getDb: vi.fn().mockResolvedValue(null) }));

import {
  claimInteractionId,
  commandOption,
  cooldownRemainingMs,
  deferredInteractionResponse,
  discordFetch,
  escapeDiscordMarkdown,
  interactionResponse,
  interactionUser,
  isDirectMessageInteraction,
  recordCooldown,
  resetDiscordInteractionStateForTests,
  sendDiscordDirectMessage,
  sendDiscordInteractionFollowup,
  verifyDiscordPayload,
  verifyDiscordRequest,
  DiscordApiError,
  type DiscordInteraction,
} from "./discord";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const publicKeyHex = (
  publicKey.export({ format: "der", type: "spki" }) as Buffer
)
  .subarray(-32)
  .toString("hex");
const NOW = 1_786_000_000_000;
const TS = String(Math.floor(NOW / 1000));
const BODY = Buffer.from('{"type":2}');
const SIG = sign(
  null,
  Buffer.concat([Buffer.from(TS), BODY]),
  privateKey
).toString("hex");

const savedEnv = {
  DISCORD_PUBLIC_KEY: process.env.DISCORD_PUBLIC_KEY,
  DISCORD_APPLICATION_ID: process.env.DISCORD_APPLICATION_ID,
  DISCORD_BOT_TOKEN: process.env.DISCORD_BOT_TOKEN,
};

beforeEach(() => resetDiscordInteractionStateForTests());
afterEach(() => {
  vi.restoreAllMocks();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("Discord signature verification (coverage edges)", () => {
  it("rejects malformed timestamps, signatures, and public keys", () => {
    const base = {
      publicKeyHex,
      timestamp: TS,
      signatureHex: SIG,
      rawBody: BODY,
      nowMs: NOW,
    };
    expect(verifyDiscordPayload(base)).toBe(true);
    expect(verifyDiscordPayload({ ...base, timestamp: "" })).toBe(false);
    expect(verifyDiscordPayload({ ...base, timestamp: "not-a-number" })).toBe(
      false
    );
    expect(verifyDiscordPayload({ ...base, timestamp: "-1" })).toBe(false);
    expect(verifyDiscordPayload({ ...base, signatureHex: "" })).toBe(false);
    expect(verifyDiscordPayload({ ...base, signatureHex: "abcd" })).toBe(false);
    expect(
      verifyDiscordPayload({ ...base, signatureHex: "zz".repeat(64) })
    ).toBe(false);
    expect(verifyDiscordPayload({ ...base, publicKeyHex: "short" })).toBe(
      false
    );
    expect(
      verifyDiscordPayload({ ...base, publicKeyHex: "ab".repeat(32) })
    ).toBe(false);
  });

  it("rejects future-dated and tampered payloads, accepts inside the window", () => {
    const base = {
      publicKeyHex,
      timestamp: TS,
      signatureHex: SIG,
      rawBody: BODY,
    };
    expect(verifyDiscordPayload({ ...base, nowMs: NOW - 301_000 })).toBe(false);
    expect(verifyDiscordPayload({ ...base, nowMs: NOW + 299_000 })).toBe(true);
    expect(
      verifyDiscordPayload({
        ...base,
        rawBody: Buffer.from('{"type":3}'),
        nowMs: NOW,
      })
    ).toBe(false);
  });

  it("verifyDiscordRequest reads headers and fails closed when they are absent", () => {
    process.env.DISCORD_PUBLIC_KEY = publicKeyHex;
    const reqWith = (headers: Record<string, string>) =>
      ({ header: (name: string) => headers[name] }) as never;
    // Real-clock timestamp so the request-level check (no nowMs) is in-window.
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = sign(
      null,
      Buffer.concat([Buffer.from(ts), BODY]),
      privateKey
    ).toString("hex");
    expect(
      verifyDiscordRequest(
        reqWith({ "x-signature-timestamp": ts, "x-signature-ed25519": sig }),
        BODY
      )
    ).toBe(true);
    expect(verifyDiscordRequest(reqWith({}), BODY)).toBe(false);
    process.env.DISCORD_PUBLIC_KEY = "";
    expect(
      verifyDiscordRequest(
        reqWith({ "x-signature-timestamp": ts, "x-signature-ed25519": sig }),
        BODY
      )
    ).toBe(false);
  });
});

describe("Discord interaction helpers (coverage edges)", () => {
  const interaction = (
    over: Partial<DiscordInteraction>
  ): DiscordInteraction => ({
    id: "1",
    type: 2,
    token: "tok",
    ...over,
  });

  it("commandOption returns strings/numbers only", () => {
    const ix = interaction({
      data: {
        options: [
          { name: "s", value: "text" },
          { name: "n", value: 7 },
          { name: "b", value: true },
        ],
      },
    });
    expect(commandOption(ix, "s")).toBe("text");
    expect(commandOption(ix, "n")).toBe("7");
    expect(commandOption(ix, "b")).toBeUndefined();
    expect(commandOption(ix, "missing")).toBeUndefined();
    expect(commandOption(interaction({}), "s")).toBeUndefined();
  });

  it("interactionUser prefers user, falls back to member, rejects bots and bad ids", () => {
    expect(
      interactionUser(
        interaction({ user: { id: "123456789", global_name: "Ada" } })
      )
    ).toEqual({ id: "123456789", displayName: "Ada" });
    expect(
      interactionUser(
        interaction({ member: { user: { id: "987654321", username: "ada" } } })
      )
    ).toEqual({ id: "987654321", displayName: "ada" });
    expect(
      interactionUser(interaction({ user: { id: "123456789" } })).displayName
    ).toBeNull();
    expect(() => interactionUser(interaction({}))).toThrow("missing a user");
    expect(() =>
      interactionUser(interaction({ user: { id: "abc" } }))
    ).toThrow();
    expect(() =>
      interactionUser(interaction({ user: { id: "123456789", bot: true } }))
    ).toThrow();
  });

  it("DM gate requires bot-DM context and no guild", () => {
    expect(isDirectMessageInteraction(interaction({ context: 1 }))).toBe(true);
    expect(
      isDirectMessageInteraction(interaction({ context: 1, guild_id: "g" }))
    ).toBe(false);
    expect(isDirectMessageInteraction(interaction({ context: 0 }))).toBe(false);
    expect(isDirectMessageInteraction(interaction({ context: 2 }))).toBe(false);
    expect(isDirectMessageInteraction(interaction({}))).toBe(false);
  });

  it("claimInteractionId dedupes, expires, and rejects empty ids", () => {
    expect(claimInteractionId("", NOW)).toBe(false);
    expect(claimInteractionId("a", NOW)).toBe(true);
    expect(claimInteractionId("a", NOW + 1_000)).toBe(false);
    expect(claimInteractionId("b", NOW + 1_000)).toBe(true);
    // After the 10-minute TTL the same id may be claimed again.
    expect(claimInteractionId("a", NOW + 10 * 60_000 + 1)).toBe(true);
  });

  it("cooldowns are per user+action and expire", () => {
    expect(cooldownRemainingMs("u1", "summary", 60_000, NOW)).toBe(0);
    recordCooldown("u1", "summary", NOW);
    expect(cooldownRemainingMs("u1", "summary", 60_000, NOW + 15_000)).toBe(
      45_000
    );
    expect(cooldownRemainingMs("u1", "summary", 60_000, NOW + 60_000)).toBe(0);
    expect(cooldownRemainingMs("u2", "summary", 60_000, NOW)).toBe(0);
    expect(cooldownRemainingMs("u1", "connect", 60_000, NOW)).toBe(0);
  });

  it("escapes markdown, mentions, and backslashes", () => {
    expect(escapeDiscordMarkdown("**bold** _it_ `code`")).toBe(
      "\\*\\*bold\\*\\* \\_it\\_ \\`code\\`"
    );
    expect(
      escapeDiscordMarkdown("@everyone @here <@123> <#456>")
    ).not.toContain("@everyone");
    expect(escapeDiscordMarkdown("a\\b")).toBe("a\\\\b");
    expect(escapeDiscordMarkdown("plain text")).toBe("plain text");
  });

  it("response helpers set type/flags and cap content length", () => {
    const calls: unknown[] = [];
    const res = {
      status(code: number) {
        calls.push(code);
        return this;
      },
      json(payload: unknown) {
        calls.push(payload);
        return this;
      },
    } as never;
    interactionResponse(res, "hello");
    expect(calls[1]).toMatchObject({ type: 4, data: { content: "hello" } });
    deferredInteractionResponse(res, { ephemeral: false });
    expect(calls[3]).toEqual({ type: 5, data: undefined });
    interactionResponse(res, "x".repeat(5_000), { ephemeral: false });
    const long = calls[5] as { data: { content: string } };
    expect(long.data.content.length).toBeLessThanOrEqual(1_900);
    expect(long.data.content.endsWith("…")).toBe(true);
  });
});

describe("Discord API client (coverage edges)", () => {
  it("discordFetch retries a network failure once, then gives up", async () => {
    const flaky = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce(new Response("{}", { status: 200 }));
    const ok = await discordFetch(
      "https://discord.example/x",
      {},
      flaky as never
    );
    expect(ok.status).toBe(200);
    expect(flaky).toHaveBeenCalledTimes(2);

    const dead = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    await expect(
      discordFetch("https://discord.example/x", {}, dead as never)
    ).rejects.toThrow("fetch failed");
    expect(dead).toHaveBeenCalledTimes(2);
  });

  it("discordFetch returns the second 429 instead of looping", async () => {
    const limited = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ retry_after: 0.001 }), { status: 429 })
      );
    const res = await discordFetch(
      "https://discord.example/x",
      {},
      limited as never
    );
    expect(res.status).toBe(429);
    expect(limited).toHaveBeenCalledTimes(2);
  });

  it("followup requires an application id and surfaces Discord errors", async () => {
    await expect(
      sendDiscordInteractionFollowup("tok", "hi", { applicationId: "" })
    ).rejects.toThrow("application ID is not configured");
    const failing = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ code: 50035 }), { status: 400 })
      );
    await expect(
      sendDiscordInteractionFollowup("tok", "hi", {
        applicationId: "123456789",
        request: failing as never,
      })
    ).rejects.toBeInstanceOf(DiscordApiError);
  });

  it("DM send validates the user id and bot token before any request", async () => {
    await expect(sendDiscordDirectMessage("not-numeric", "hi")).rejects.toThrow(
      "user id is invalid"
    );
    await expect(
      sendDiscordDirectMessage("123456789", "hi", { botToken: "" })
    ).rejects.toThrow("bot token is not configured");
  });

  it("DM send fails clearly when Discord returns no channel or message id", async () => {
    const noChannel = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
    await expect(
      sendDiscordDirectMessage("123456789", "hi", {
        botToken: "t",
        request: noChannel as never,
      })
    ).rejects.toThrow("DM channel was not returned");

    const noMessage = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: "555555555" }), { status: 200 })
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 200 }));
    await expect(
      sendDiscordDirectMessage("123456789", "hi", {
        botToken: "t",
        request: noMessage as never,
      })
    ).rejects.toThrow("message identifier");
  });

  it("DM send surfaces a channel-creation HTTP error with its status", async () => {
    const failing = vi
      .fn()
      .mockResolvedValue(new Response("nope", { status: 500 }));
    await expect(
      sendDiscordDirectMessage("123456789", "hi", {
        botToken: "t",
        request: failing as never,
      })
    ).rejects.toMatchObject({ status: 500 });
  });
});
