import { describe, expect, it, vi } from "vitest";
import {
  discordCommandDefinitions,
  registerDiscordCommands,
} from "./discordCommandRegistration";

const config = {
  applicationId: "123456789012345678",
  botToken: "test-bot-token",
};
const jsonResponse = (
  body: unknown,
  status = 200,
  headers: Record<string, string> = {}
) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });

describe("Discord command registration", () => {
  it("registers every command as bot-DM only", () => {
    for (const command of discordCommandDefinitions) {
      expect(command.contexts).toEqual([1]);
      expect(command.integration_types).toEqual([0]);
    }
  });

  it("contains network failures instead of rejecting during server startup", async () => {
    const request = vi.fn(async () => {
      throw new TypeError("self-signed certificate");
    });
    const result = await registerDiscordCommands(request as never, {
      ...config,
      mode: "force",
    });
    expect(result).toEqual({ ok: false, reason: "network_error" });
    expect(request).toHaveBeenCalledTimes(2); // one retry, then contained
  });

  it("reports missing configuration without calling Discord", async () => {
    const request = vi.fn();
    const result = await registerDiscordCommands(request as never, {
      applicationId: "",
      botToken: "",
    });
    expect(result).toEqual({ ok: false, reason: "missing_configuration" });
    expect(request).not.toHaveBeenCalled();
  });

  it("skips the bulk PUT when Discord's command set already matches", async () => {
    // Discord echoes definitions back with server fields added.
    const existing = discordCommandDefinitions.map((command, index) => ({
      ...command,
      id: String(1000 + index),
      application_id: config.applicationId,
      version: "1",
      type: 1,
      nsfw: false,
    }));
    const request = vi.fn(async () => jsonResponse(existing));
    const result = await registerDiscordCommands(request as never, config);
    expect(result).toEqual({ ok: true, skipped: true });
    expect(request).toHaveBeenCalledTimes(1);
    expect(
      (request.mock.calls[0] as unknown as [string, RequestInit])[1].method
    ).toBe("GET");
  });

  it("PUTs when definitions differ, with DM-only contexts in the payload", async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse([]))
      .mockResolvedValueOnce(jsonResponse(discordCommandDefinitions));
    const result = await registerDiscordCommands(request as never, config);
    expect(result).toEqual({ ok: true });
    const [, putInit] = request.mock.calls[1] as unknown as [
      string,
      RequestInit,
    ];
    expect(putInit.method).toBe("PUT");
    const payload = JSON.parse(String(putInit.body)) as Array<{
      contexts: number[];
    }>;
    expect(
      payload.every(
        command => command.contexts.length === 1 && command.contexts[0] === 1
      )
    ).toBe(true);
    expect(putInit.signal).toBeInstanceOf(AbortSignal);
  });

  it("retries once on 429 honouring Retry-After, and reports Discord errors", async () => {
    const rateLimited = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ retry_after: 0.01 }, 429, { "Retry-After": "0.01" })
      )
      .mockResolvedValueOnce(jsonResponse(discordCommandDefinitions));
    expect(
      await registerDiscordCommands(rateLimited as never, {
        ...config,
        mode: "force",
      })
    ).toEqual({ ok: true });

    const unauthorized = vi.fn(async () => jsonResponse({ code: 0 }, 401));
    expect(
      await registerDiscordCommands(unauthorized as never, {
        ...config,
        mode: "force",
      })
    ).toEqual({
      ok: false,
      reason: "discord_error",
    });
  });

  it("does nothing when registration is disabled", async () => {
    const request = vi.fn();
    expect(
      await registerDiscordCommands(request as never, {
        ...config,
        mode: "off",
      })
    ).toEqual({ ok: true, skipped: true });
    expect(request).not.toHaveBeenCalled();
  });
});
