import { generateKeyPairSync, sign } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  claimInteractionId,
  commandOption,
  cooldownRemainingMs,
  DiscordDmClosedError,
  escapeDiscordMarkdown,
  interactionResponse,
  isDirectMessageInteraction,
  recordCooldown,
  resetDiscordInteractionStateForTests,
  sendDiscordDirectMessage,
  sendDiscordInteractionFollowup,
  verifyDiscordPayload,
  type DiscordInteraction,
} from "./discord";

const baseInteraction: DiscordInteraction = {
  id: "111111111111111111",
  type: 2,
  token: "token",
  context: 1,
  user: { id: "222222222222222222" },
  data: { options: [{ name: "account_id", value: 42 }] },
};

beforeEach(() => {
  resetDiscordInteractionStateForTests();
  // Keep DM-channel DB reuse out of unit tests; fetch is mocked instead.
  process.env.DATABASE_URL = "";
});

describe("MailDM Discord security", () => {
  it("accepts a current valid Discord Ed25519 signature and rejects expired/tampered requests", () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const publicDer = publicKey.export({
      format: "der",
      type: "spki",
    }) as Buffer;
    const publicKeyHex = publicDer.subarray(-32).toString("hex");
    const now = 1_786_000_000_000;
    const timestamp = String(Math.floor(now / 1000));
    const rawBody = Buffer.from('{"type":1}');
    const signatureHex = sign(
      null,
      Buffer.concat([Buffer.from(timestamp), rawBody]),
      privateKey
    ).toString("hex");

    expect(
      verifyDiscordPayload({
        publicKeyHex,
        timestamp,
        signatureHex,
        rawBody,
        nowMs: now,
      })
    ).toBe(true);
    expect(
      verifyDiscordPayload({
        publicKeyHex,
        timestamp,
        signatureHex,
        rawBody,
        nowMs: now + 301_000,
      })
    ).toBe(false);
    expect(
      verifyDiscordPayload({
        publicKeyHex,
        timestamp,
        signatureHex,
        rawBody: Buffer.from('{"type":2}'),
        nowMs: now,
      })
    ).toBe(false);
    expect(
      verifyDiscordPayload({
        publicKeyHex,
        timestamp: "1e9",
        signatureHex,
        rawBody,
        nowMs: now,
      })
    ).toBe(false);
    expect(
      verifyDiscordPayload({
        publicKeyHex: "zz".repeat(32),
        timestamp,
        signatureHex,
        rawBody,
        nowMs: now,
      })
    ).toBe(false);
  });

  it("supports numeric command options and gates on bot-DM context exactly", () => {
    expect(commandOption(baseInteraction, "account_id")).toBe("42");
    expect(isDirectMessageInteraction(baseInteraction)).toBe(true);
    expect(
      isDirectMessageInteraction({
        ...baseInteraction,
        context: 0,
        guild_id: "333333333333333333",
      })
    ).toBe(false);
    // Group DM / another user's DM (private channel) is not a bot DM.
    expect(isDirectMessageInteraction({ ...baseInteraction, context: 2 })).toBe(
      false
    );
    expect(
      isDirectMessageInteraction({ ...baseInteraction, context: undefined })
    ).toBe(false);
  });

  it("dedupes replayed interaction ids inside the TTL", () => {
    const now = 1_000_000;
    expect(claimInteractionId("abc", now)).toBe(true);
    expect(claimInteractionId("abc", now + 1_000)).toBe(false);
    expect(claimInteractionId("def", now + 1_000)).toBe(true);
    expect(claimInteractionId("abc", now + 11 * 60 * 1000)).toBe(true);
    expect(claimInteractionId("", now)).toBe(false);
  });

  it("enforces per-user cooldowns", () => {
    const now = 1_000_000;
    expect(cooldownRemainingMs("u1", "summary-now", 60_000, now)).toBe(0);
    recordCooldown("u1", "summary-now", now);
    expect(cooldownRemainingMs("u1", "summary-now", 60_000, now + 10_000)).toBe(
      50_000
    );
    expect(cooldownRemainingMs("u2", "summary-now", 60_000, now + 10_000)).toBe(
      0
    );
    expect(cooldownRemainingMs("u1", "summary-now", 60_000, now + 61_000)).toBe(
      0
    );
  });

  it("escapes markdown and mentions in email/model-derived text", () => {
    const escaped = escapeDiscordMarkdown(
      "**hi** @everyone <@123> `code` [x](https://evil.example)"
    );
    expect(escaped).not.toContain("**hi**");
    expect(escaped).not.toContain("@everyone");
    expect(escaped).not.toContain("<@123>");
    expect(escaped).toContain("\\*\\*hi\\*\\*");
  });

  it("replies ephemeral by default with mentions and embeds disabled", () => {
    const json = vi.fn();
    const res = { status: vi.fn(() => ({ json })) } as never;
    interactionResponse(res, "hello @everyone");
    const payload = json.mock.calls[0][0];
    expect(payload.type).toBe(4);
    expect(payload.data.allowed_mentions).toEqual({ parse: [] });
    expect(payload.data.flags & 64).toBe(64);
    expect(payload.data.flags & 4).toBe(4);
  });
});

describe("Discord API client", () => {
  const jsonResponse = (
    body: unknown,
    status = 200,
    headers: Record<string, string> = {}
  ) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json", ...headers },
    });

  it("edits @original via PATCH with allowed_mentions disabled", async () => {
    const request = vi.fn(async () => jsonResponse({ id: "1" }));
    await sendDiscordInteractionFollowup("tok/en", "done @everyone", {
      request: request as never,
      applicationId: "123456789012345678",
    });
    const [url, init] = request.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toContain("/messages/@original");
    expect(url).toContain("tok%2Fen");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(String(init.body)).allowed_mentions).toEqual({
      parse: [],
    });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("reuses the DM channel and sends an idempotency nonce", async () => {
    const request = vi.fn(async () =>
      jsonResponse({ id: "999999999999999999" })
    );
    const first = await sendDiscordDirectMessage(
      "222222222222222222",
      "brief",
      {
        request: request as never,
        botToken: "bot-token",
        dmChannelId: "444444444444444444",
      }
    );
    expect(first).toEqual({
      deliveryId: "999999999999999999",
      dmChannelId: "444444444444444444",
    });
    expect(request).toHaveBeenCalledTimes(1); // no channel-create call
    const body = JSON.parse(
      String(
        (request.mock.calls[0] as unknown as [string, RequestInit])[1].body
      )
    );
    expect(body.allowed_mentions).toEqual({ parse: [] });
    expect(body.enforce_nonce).toBe(true);
    expect(body.nonce.length).toBeLessThanOrEqual(25);

    // A caller-supplied deterministic nonce is passed through unchanged.
    await sendDiscordDirectMessage("222222222222222222", "brief again", {
      request: request as never,
      botToken: "bot-token",
      nonce: "deterministic-nonce-1",
    });
    const retryBody = JSON.parse(
      String(
        (request.mock.calls[1] as unknown as [string, RequestInit])[1].body
      )
    );
    expect(retryBody.nonce).toBe("deterministic-nonce-1");
    expect(retryBody.enforce_nonce).toBe(true);

    // Later sends reuse the cached channel too.
    await sendDiscordDirectMessage("222222222222222222", "brief 2", {
      request: request as never,
      botToken: "bot-token",
    });
    expect(request).toHaveBeenCalledTimes(3);
    expect(String((request.mock.calls[2] as unknown as [string])[0])).toContain(
      "/channels/444444444444444444/messages"
    );
  });

  it("honours 429 Retry-After once, then delivers", async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ retry_after: 0.01 }, 429, { "Retry-After": "0.01" })
      )
      .mockResolvedValueOnce(jsonResponse({ id: "999999999999999999" }));
    const result = await sendDiscordDirectMessage(
      "222222222222222222",
      "brief",
      {
        request: request as never,
        botToken: "bot-token",
        dmChannelId: "444444444444444444",
      }
    );
    expect(result.deliveryId).toBe("999999999999999999");
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("surfaces DM-closed (403/50007) as a distinct terminal error", async () => {
    const request = vi.fn(async () =>
      jsonResponse(
        { code: 50007, message: "Cannot send messages to this user" },
        403
      )
    );
    await expect(
      sendDiscordDirectMessage("222222222222222222", "brief", {
        request: request as never,
        botToken: "bot-token",
        dmChannelId: "444444444444444444",
      })
    ).rejects.toBeInstanceOf(DiscordDmClosedError);
  });

  it("recreates a vanished DM channel once on 404", async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ code: 10003 }, 404))
      .mockResolvedValueOnce(jsonResponse({ id: "555555555555555555" }))
      .mockResolvedValueOnce(jsonResponse({ id: "999999999999999999" }));
    const result = await sendDiscordDirectMessage(
      "222222222222222222",
      "brief",
      {
        request: request as never,
        botToken: "bot-token",
        dmChannelId: "444444444444444444",
      }
    );
    expect(result.dmChannelId).toBe("555555555555555555");
    expect(request).toHaveBeenCalledTimes(3);
  });
});
