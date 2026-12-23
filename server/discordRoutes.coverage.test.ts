import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  verifyDiscordRequest: vi.fn(),
  claimInteractionId: vi.fn(),
  cooldownRemainingMs: vi.fn(),
  recordCooldown: vi.fn(),
  sendDiscordInteractionFollowup: vi.fn(),
  upsertDiscordUser: vi.fn(),
  listConnectedAccounts: vi.fn(),
  getGmailAccount: vi.fn(),
  disconnectAccount: vi.fn(),
  deleteDiscordUserData: vi.fn(),
  createOAuthState: vi.fn(),
  recordAuditEvent: vi.fn(),
  recordSummaryFeedback: vi.fn(),
  setAiSelection: vi.fn(),
  upsertAiCredential: vi.fn(),
  upsertSchedulePreference: vi.fn(),
  getScheduleByDiscordUserId: vi.fn(),
  createGmailAuthorizationUrl: vi.fn(),
  revokeGoogleRefreshToken: vi.fn(),
  validateCredential: vi.fn(),
  runDigestForSchedule: vi.fn(),
  getDb: vi.fn(),
}));

vi.mock("./discord", () => ({
  verifyDiscordRequest: mocks.verifyDiscordRequest,
  claimInteractionId: mocks.claimInteractionId,
  cooldownRemainingMs: mocks.cooldownRemainingMs,
  recordCooldown: mocks.recordCooldown,
  sendDiscordInteractionFollowup: mocks.sendDiscordInteractionFollowup,
  commandOption: (
    interaction: {
      data?: { options?: Array<{ name: string; value?: unknown }> };
    },
    name: string
  ) => {
    const value = interaction.data?.options?.find(o => o.name === name)?.value;
    return typeof value === "string" || typeof value === "number"
      ? String(value)
      : undefined;
  },
  componentAcknowledgement: (res: FakeRes) => res.status(200).json({ type: 6 }),
  deferredInteractionResponse: (res: FakeRes) =>
    res.status(200).json({ type: 5 }),
  escapeDiscordMarkdown: (text: string) => text,
  interactionResponse: (res: FakeRes, content: string) =>
    res.status(200).json({ type: 4, data: { content } }),
  interactionUser: (interaction: {
    user?: { id: string; username?: string };
  }) => {
    if (!interaction.user?.id)
      throw new Error("Discord interaction is missing a user");
    return {
      id: interaction.user.id,
      displayName: interaction.user.username ?? null,
    };
  },
  isDirectMessageInteraction: (interaction: {
    context?: number;
    guild_id?: string;
  }) => interaction.context === 1 && !interaction.guild_id,
}));
vi.mock("./maildmDb", () => ({
  createOAuthState: mocks.createOAuthState,
  deleteDiscordUserData: mocks.deleteDiscordUserData,
  disconnectAccount: mocks.disconnectAccount,
  getGmailAccount: mocks.getGmailAccount,
  getScheduleByDiscordUserId: mocks.getScheduleByDiscordUserId,
  listConnectedAccounts: mocks.listConnectedAccounts,
  recordAuditEvent: mocks.recordAuditEvent,
  recordSummaryFeedback: mocks.recordSummaryFeedback,
  setAiSelection: mocks.setAiSelection,
  upsertAiCredential: mocks.upsertAiCredential,
  upsertDiscordUser: mocks.upsertDiscordUser,
  upsertSchedulePreference: mocks.upsertSchedulePreference,
}));
vi.mock("./gmailOAuth", () => ({
  createGmailAuthorizationUrl: mocks.createGmailAuthorizationUrl,
  MAX_GMAIL_ACCOUNTS_PER_USER: 5,
  revokeGoogleRefreshToken: mocks.revokeGoogleRefreshToken,
  revokePendingGrantsForUser: vi.fn(async () => 0),
}));
vi.mock("./aiProviders", () => ({
  getAiAdapter: () => ({ validateCredential: mocks.validateCredential }),
}));
vi.mock("./maildmWorkflow", () => ({
  deliveryDateString: () => "2026-08-28",
  runDigestForSchedule: mocks.runDigestForSchedule,
}));
vi.mock("./db", () => ({ getDb: mocks.getDb }));

import { registerDiscordInteractionRoutes } from "./discordRoutes";

class FakeRes {
  statusCode = 0;
  body: {
    type?: number;
    data?: { content?: string; custom_id?: string };
    error?: string;
  } = {};
  headersSent = false;
  status(code: number) {
    this.statusCode = code;
    return this;
  }
  json(payload: FakeRes["body"]) {
    this.body = payload;
    this.headersSent = true;
    return this;
  }
}

type Handler = (req: unknown, res: FakeRes) => Promise<unknown>;
let handler: Handler;
let seq = 0;

function interaction(over: Record<string, unknown> = {}) {
  return {
    id: `ix-${++seq}`,
    type: 2,
    token: "interaction-token",
    context: 1,
    user: { id: "123456789", username: "ada" },
    data: { name: "help" },
    ...over,
  };
}
const command = (
  name: string,
  options: Array<{ name: string; value: string | number }> = []
) => interaction({ data: { name, options } });

let followupBaseline = 0;
async function dispatch(payload: unknown, raw?: Buffer) {
  followupBaseline = mocks.sendDiscordInteractionFollowup.mock.calls.length;
  const res = new FakeRes();
  await handler(
    { body: raw ?? Buffer.from(JSON.stringify(payload)), header: () => "" },
    res
  );
  return res;
}
/** Content of the deferred follow-up edit, once the async work lands. */
async function followupContent() {
  await vi.waitFor(() =>
    expect(
      mocks.sendDiscordInteractionFollowup.mock.calls.length
    ).toBeGreaterThan(followupBaseline)
  );
  return String(
    mocks.sendDiscordInteractionFollowup.mock.calls.at(-1)?.[1] ?? ""
  );
}

const DB_USER = {
  id: 42,
  discordUserId: "123456789",
  activeAiProvider: "openai",
  activeModel: "gpt-6-luna",
};

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.verifyDiscordRequest.mockReturnValue(true);
  mocks.claimInteractionId.mockReturnValue(true);
  mocks.cooldownRemainingMs.mockReturnValue(0);
  mocks.sendDiscordInteractionFollowup.mockResolvedValue(undefined);
  mocks.upsertDiscordUser.mockResolvedValue(DB_USER);
  mocks.listConnectedAccounts.mockResolvedValue([]);
  mocks.createGmailAuthorizationUrl.mockResolvedValue(
    "https://accounts.google.com/auth?x=1"
  );
  mocks.revokeGoogleRefreshToken.mockResolvedValue(true);
  mocks.validateCredential.mockResolvedValue({ valid: true });
  mocks.upsertSchedulePreference.mockResolvedValue({ id: 5 });
  mocks.getScheduleByDiscordUserId.mockResolvedValue(null);
  mocks.runDigestForSchedule.mockResolvedValue({
    status: "delivered",
    itemCount: 1,
  });
  mocks.recordSummaryFeedback.mockResolvedValue(true);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);

  let captured: Handler | undefined;
  registerDiscordInteractionRoutes({
    post: (_path: string, _middleware: unknown, fn: Handler) => {
      captured = fn;
    },
  } as never);
  if (!captured) throw new Error("interactions route not registered");
  handler = captured;
});

describe("Discord interaction route gates", () => {
  it("rejects bad signatures, malformed JSON, wrong application, and replays", async () => {
    mocks.verifyDiscordRequest.mockReturnValue(false);
    expect((await dispatch(interaction())).statusCode).toBe(401);

    mocks.verifyDiscordRequest.mockReturnValue(true);
    expect((await dispatch(null, Buffer.from("{nope"))).statusCode).toBe(400);
    expect((await dispatch(interaction({ type: 1 }))).body).toEqual({
      type: 1,
    });
    expect(
      (await dispatch(interaction({ application_id: "999999999" }))).statusCode
    ).toBe(401);

    mocks.claimInteractionId.mockReturnValue(false);
    const replay = await dispatch(command("help"));
    expect(replay.body.data?.content).toContain("already received");
    const replayButton = await dispatch(
      interaction({
        type: 3,
        data: { custom_id: "maildm:feedback:up:1" },
        message: { id: "m" },
      })
    );
    expect(replayButton.body).toEqual({ type: 6 });
  });

  it("guild and group-DM interactions get the DM-only reply before any DB work", async () => {
    const guild = await dispatch(interaction({ context: 0, guild_id: "g1" }));
    expect(guild.body.data?.content).toContain("direct message");
    const group = await dispatch(interaction({ context: 2 }));
    expect(group.body.data?.content).toContain("direct message");
    expect(mocks.upsertDiscordUser).not.toHaveBeenCalled();
  });

  it("unsupported interaction types and unknown commands are answered, not crashed", async () => {
    expect((await dispatch(interaction({ type: 4 }))).statusCode).toBe(400);
    const unknown = await dispatch(command("frobnicate"));
    expect(unknown.body.data?.content).toContain("not configured yet");
  });

  it("start/help/sample answer immediately", async () => {
    expect((await dispatch(command("start"))).body.data?.content).toContain(
      "Welcome to MailDM"
    );
    expect((await dispatch(command("sample"))).body.data?.content).toContain(
      "sample MailDM brief"
    );
  });
});

describe("Discord commands (deferred work)", () => {
  it("connect mints a Google link; non-Gmail providers are refused", async () => {
    const refused = await dispatch(
      command("connect", [{ name: "provider", value: "outlook" }])
    );
    expect(refused.body.data?.content).toContain("only source enabled");

    await dispatch(
      command("connect", [
        { name: "provider", value: "gmail" },
        { name: "label", value: "Work <script>" },
      ])
    );
    expect(await followupContent()).toContain("accounts.google.com");
    expect(await followupContent()).toContain("Do not share this link");
    expect(mocks.createGmailAuthorizationUrl).toHaveBeenCalledWith(
      42,
      "Work script",
      mocks.createOAuthState
    );
  });

  it("accounts lists connected accounts and the empty state", async () => {
    await dispatch(command("accounts"));
    expect(await followupContent()).toContain("No Gmail accounts");

    mocks.listConnectedAccounts.mockResolvedValue([
      {
        id: 1,
        label: "Work",
        accountEmail: "u@example.com",
        status: "connected",
      },
    ]);
    await dispatch(command("accounts"));
    expect(await followupContent()).toContain(
      "#1 · Work — u@example.com (connected)"
    );
  });

  it("disconnect and reauthorize are owner-scoped", async () => {
    expect(
      (
        await dispatch(
          command("disconnect", [{ name: "account_id", value: "abc" }])
        )
      ).body.data?.content
    ).toContain("could not be found");

    mocks.getGmailAccount.mockResolvedValue({
      id: 7,
      discordUserId: 999,
      label: "Work",
    });
    await dispatch(command("disconnect", [{ name: "account_id", value: 7 }]));
    expect(await followupContent()).toContain("could not be found");
    expect(mocks.disconnectAccount).not.toHaveBeenCalled();

    mocks.getGmailAccount.mockResolvedValue({
      id: 7,
      discordUserId: 42,
      label: "Work",
      encryptedRefreshToken: "enc",
    });
    await dispatch(command("reauthorize", [{ name: "account_id", value: 7 }]));
    expect(await followupContent()).toContain("reauthorize Work");

    await dispatch(command("disconnect", [{ name: "account_id", value: 7 }]));
    expect(await followupContent()).toContain(
      "disconnected and its Google access revoked"
    );
    expect(mocks.disconnectAccount).toHaveBeenCalledWith(42, 7);
  });

  it("provider/model selection validates against the catalogue", async () => {
    expect(
      (
        await dispatch(
          command("set-ai-provider", [{ name: "provider", value: "bogus" }])
        )
      ).body.data?.content
    ).toContain("supported provider");

    await dispatch(
      command("set-ai-provider", [{ name: "provider", value: "anthropic" }])
    );
    expect(await followupContent()).toContain("anthropic selected");
    expect(mocks.setAiSelection).toHaveBeenCalled();

    mocks.upsertDiscordUser.mockResolvedValue({
      ...DB_USER,
      activeAiProvider: null,
    });
    await dispatch(
      command("set-model", [{ name: "model", value: "gpt-6-luna" }])
    );
    expect(await followupContent()).toContain("First choose a provider");

    mocks.upsertDiscordUser.mockResolvedValue(DB_USER);
    await dispatch(
      command("set-model", [{ name: "model", value: "not-a-model" }])
    );
    expect(await followupContent()).toContain("not a recommended openai model");
  });

  it("set-ai-key opens the modal only after a provider is chosen", async () => {
    mocks.upsertDiscordUser.mockResolvedValue({
      ...DB_USER,
      activeAiProvider: null,
    });
    expect(
      (await dispatch(command("set-ai-key"))).body.data?.content
    ).toContain("First choose a provider");
    mocks.upsertDiscordUser.mockResolvedValue(DB_USER);
    const modal = await dispatch(command("set-ai-key"));
    expect(modal.body.type).toBe(9);
    expect(modal.body.data?.custom_id).toBe("maildm:api-key:openai");
  });

  it("api-key modal validates, encrypts, and refuses stale-provider forms", async () => {
    const modalSubmit = (provider: string, key: string) =>
      interaction({
        type: 5,
        data: {
          custom_id: `maildm:api-key:${provider}`,
          components: [{ components: [{ custom_id: "api_key", value: key }] }],
        },
      });

    expect(
      (await dispatch(modalSubmit("bogus", "key"))).body.data?.content
    ).toContain("expired");

    await dispatch(modalSubmit("anthropic", "sk-test-key-123"));
    expect(await followupContent()).toContain("selected provider is openai");
    expect(mocks.upsertAiCredential).not.toHaveBeenCalled();

    mocks.validateCredential.mockResolvedValue({ valid: false });
    await dispatch(modalSubmit("openai", "sk-bad-key-123"));
    expect(await followupContent()).toContain("could not validate");
    expect(mocks.upsertAiCredential).not.toHaveBeenCalled();

    mocks.validateCredential.mockResolvedValue({ valid: true });
    await dispatch(modalSubmit("openai", "sk-good-key-123"));
    expect(await followupContent()).toContain("validated and stored encrypted");
    // Key validation must pass the selected model, not just the key.
    expect(mocks.validateCredential).toHaveBeenCalledWith("sk-good-key-123", {
      model: "gpt-6-luna",
    });
    const stored = mocks.upsertAiCredential.mock.calls[0][0];
    expect(stored.encryptedApiKey).not.toContain("sk-good-key-123");
    expect(stored.encryptedApiKey.startsWith("v2.")).toBe(true);
  });

  it("feedback buttons ack immediately and record owner-scoped feedback", async () => {
    const res = await dispatch(
      interaction({
        type: 3,
        data: { custom_id: "maildm:feedback:down:99" },
        message: { id: "msg-1" },
      })
    );
    expect(res.body).toEqual({ type: 6 });
    expect(mocks.recordSummaryFeedback).toHaveBeenCalledWith(
      "123456789",
      "msg-1",
      "down"
    );
  });

  it("set-time validates the schedule input", async () => {
    expect(
      (
        await dispatch(
          command("set-time", [
            { name: "time", value: "25:00" },
            { name: "timezone", value: "Asia/Kolkata" },
          ])
        )
      ).body.data?.content
    ).toContain("24-hour time");
    expect(
      (
        await dispatch(
          command("set-time", [
            { name: "time", value: "08:00" },
            { name: "timezone", value: "Not/AZone" },
          ])
        )
      ).body.data?.content
    ).toContain("IANA timezone");

    await dispatch(
      command("set-time", [
        { name: "time", value: "08:00" },
        { name: "timezone", value: "Asia/Kolkata" },
      ])
    );
    expect(await followupContent()).toContain(
      "Daily delivery is set for 08:00"
    );
    expect(mocks.upsertSchedulePreference).toHaveBeenCalledWith(
      42,
      "08:00",
      "Asia/Kolkata"
    );
  });

  it("settings shows current state and applies combined updates", async () => {
    expect(
      (
        await dispatch(
          command("settings", [{ name: "provider", value: "bogus" }])
        )
      ).body.data?.content
    ).toContain("supported provider");
    expect(
      (await dispatch(command("settings", [{ name: "time", value: "08:00" }])))
        .body.data?.content
    ).toContain("both time and timezone");

    await dispatch(command("settings"));
    expect(await followupContent()).toContain("Your MailDM settings");

    await dispatch(
      command("settings", [
        { name: "provider", value: "nvidia" },
        { name: "time", value: "07:30" },
        { name: "timezone", value: "UTC" },
      ])
    );
    const updated = await followupContent();
    expect(updated).toContain("settings updated");
    expect(updated).toContain("Daily delivery: 07:30");
  });

  it("summary-now needs a schedule, then delivers via the workflow", async () => {
    await dispatch(command("summary-now"));
    expect(await followupContent()).toContain("Set your delivery time first");

    mocks.getScheduleByDiscordUserId.mockResolvedValue({
      id: 5,
      timezone: "Asia/Kolkata",
    });
    await dispatch(command("summary-now"));
    expect(await followupContent()).toContain("sent by direct message");
    expect(mocks.runDigestForSchedule).toHaveBeenCalledWith(
      expect.objectContaining({
        scheduleId: 5,
        discordUserId: 42,
        localDate: "2026-08-28",
        kind: "manual",
      })
    );
  });

  it("delete-my-data requires DELETE confirmation and revokes grants first", async () => {
    expect(
      (
        await dispatch(
          command("delete-my-data", [{ name: "confirm", value: "yes" }])
        )
      ).body.data?.content
    ).toContain("confirm set to DELETE");

    const chain = {
      select: () => chain,
      from: () => chain,
      where: () =>
        Promise.resolve([
          { id: 1, label: "Work", encryptedRefreshToken: "enc" },
        ]),
    };
    mocks.getDb.mockResolvedValue(chain);
    await dispatch(
      command("delete-my-data", [{ name: "confirm", value: "DELETE" }])
    );
    expect(await followupContent()).toContain("permanently deleted");
    expect(mocks.revokeGoogleRefreshToken).toHaveBeenCalledWith("enc", 42);
    expect(mocks.deleteDiscordUserData).toHaveBeenCalledWith("123456789");
  });

  it("cooldowns reply with a wait message instead of running the command", async () => {
    mocks.cooldownRemainingMs.mockReturnValue(30_000);
    const res = await dispatch(command("summary-now"));
    expect(res.body.data?.content).toContain("Please wait 30 seconds");
    expect(mocks.runDigestForSchedule).not.toHaveBeenCalled();
  });

  it("deferred failures surface a generic message, never internals", async () => {
    mocks.listConnectedAccounts.mockRejectedValue(
      new Error("db exploded with secrets")
    );
    await dispatch(command("accounts"));
    const content = await followupContent();
    expect(content).toContain("could not complete that request");
    expect(content).not.toContain("secrets");
  });
});
