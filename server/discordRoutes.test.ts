import { generateKeyPairSync, sign } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetDiscordInteractionStateForTests } from "./discord";

const mocks = vi.hoisted(() => ({
  upsertDiscordUser: vi.fn(),
  getScheduleByDiscordUserId: vi.fn(),
  getGmailAccount: vi.fn(),
  disconnectAccount: vi.fn(),
  deleteDiscordUserData: vi.fn(),
  recordAuditEvent: vi.fn(),
  listConnectedAccounts: vi.fn(),
  revokeGoogleRefreshToken: vi.fn(),
  runDigestForSchedule: vi.fn(),
  getDb: vi.fn(),
}));

vi.mock("./maildmDb", () => ({
  createOAuthState: vi.fn(),
  deleteDiscordUserData: mocks.deleteDiscordUserData,
  disconnectAccount: mocks.disconnectAccount,
  getGmailAccount: mocks.getGmailAccount,
  getScheduleByDiscordUserId: mocks.getScheduleByDiscordUserId,
  listConnectedAccounts: mocks.listConnectedAccounts,
  recordAuditEvent: mocks.recordAuditEvent,
  recordSummaryFeedback: vi.fn(),
  setAiSelection: vi.fn(),
  upsertAiCredential: vi.fn(),
  upsertDiscordUser: mocks.upsertDiscordUser,
  upsertSchedulePreference: vi.fn(),
}));
vi.mock("./gmailOAuth", () => ({
  createGmailAuthorizationUrl: vi.fn(
    async () => "https://accounts.google.com/example"
  ),
  MAX_GMAIL_ACCOUNTS_PER_USER: 5,
  revokeGoogleRefreshToken: mocks.revokeGoogleRefreshToken,
  revokePendingGrantsForUser: vi.fn(async () => 0),
}));
vi.mock("./aiProviders", () => ({
  getAiAdapter: vi.fn(() => ({
    validateCredential: vi.fn(async () => ({ valid: true })),
  })),
}));
vi.mock("./maildmWorkflow", () => ({
  deliveryDateString: vi.fn(() => "2026-12-24"),
  runDigestForSchedule: mocks.runDigestForSchedule,
}));
vi.mock("./db", () => ({ getDb: mocks.getDb }));

import { registerDiscordInteractionRoutes } from "./discordRoutes";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const publicKeyHex = (
  publicKey.export({ format: "der", type: "spki" }) as Buffer
)
  .subarray(-32)
  .toString("hex");

let handler: (req: unknown, res: unknown) => Promise<unknown>;
let followups: Array<{
  url: string;
  body: { content: string; allowed_mentions: unknown };
}>;

function fakeRes() {
  const res = {
    headersSent: false,
    statusCode: 0,
    payload: undefined as unknown,
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(payload: unknown) {
      res.headersSent = true;
      res.payload = payload;
      return res;
    },
  };
  return res;
}

async function dispatch(interaction: Record<string, unknown>) {
  const rawBody = Buffer.from(JSON.stringify(interaction));
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = sign(
    null,
    Buffer.concat([Buffer.from(timestamp), rawBody]),
    privateKey
  ).toString("hex");
  const req = {
    body: rawBody,
    header: (name: string) =>
      name === "x-signature-timestamp"
        ? timestamp
        : name === "x-signature-ed25519"
          ? signature
          : undefined,
  };
  const res = fakeRes();
  await handler(req, res);
  // Let deferred work + follow-up edit settle.
  await new Promise(resolve => setTimeout(resolve, 10));
  return res;
}

const command = (
  id: string,
  name: string,
  options: Array<{ name: string; value: string | number }> = [],
  context = 1
) => ({
  id,
  type: 2,
  token: "interaction-token",
  context,
  user: { id: "222222222222222222", username: "tester" },
  data: { name, options },
});

beforeEach(() => {
  vi.clearAllMocks();
  resetDiscordInteractionStateForTests();
  process.env.DISCORD_PUBLIC_KEY = publicKeyHex;
  process.env.DISCORD_APPLICATION_ID = "123456789012345678";
  followups = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      followups.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ id: "1" }), { status: 200 });
    })
  );
  mocks.upsertDiscordUser.mockResolvedValue({
    id: 7,
    activeAiProvider: "openai",
    activeModel: "model",
  });
  mocks.getScheduleByDiscordUserId.mockResolvedValue({
    id: 3,
    timezone: "Asia/Kolkata",
    localTime: "08:00",
  });
  mocks.runDigestForSchedule.mockResolvedValue({ status: "delivered" });
  mocks.recordAuditEvent.mockResolvedValue(undefined);
  const app = {
    post: vi.fn(
      (_path: string, _raw: unknown, fn: typeof handler) => (handler = fn)
    ),
  };
  registerDiscordInteractionRoutes(app as never);
});

describe("Discord interaction routes", () => {
  it("gates guild and group-DM interactions before any DB write", async () => {
    const guild = await dispatch({
      ...command("100000000000000001", "start", [], 0),
      guild_id: "333333333333333333",
    });
    expect(
      (guild.payload as { data: { content: string } }).data.content
    ).toContain("direct message");
    const groupDm = await dispatch(
      command(
        "100000000000000002",
        "connect",
        [{ name: "provider", value: "gmail" }],
        2
      )
    );
    expect(
      (groupDm.payload as { data: { content: string } }).data.content
    ).toContain("direct message");
    expect(mocks.upsertDiscordUser).not.toHaveBeenCalled();
  });

  it("defers summary-now, dedupes replays, and cools down repeats", async () => {
    const first = await dispatch(command("100000000000000003", "summary-now"));
    expect((first.payload as { type: number }).type).toBe(5);
    expect(mocks.runDigestForSchedule).toHaveBeenCalledTimes(1);
    expect(followups[0].url).toContain("/messages/@original");
    expect(followups[0].body.allowed_mentions).toEqual({ parse: [] });

    const replay = await dispatch(command("100000000000000003", "summary-now"));
    expect(
      (replay.payload as { data: { content: string } }).data.content
    ).toContain("already received");
    expect(mocks.runDigestForSchedule).toHaveBeenCalledTimes(1);

    const cooled = await dispatch(command("100000000000000004", "summary-now"));
    expect(
      (cooled.payload as { data: { content: string } }).data.content
    ).toContain("Please wait");
    expect(mocks.runDigestForSchedule).toHaveBeenCalledTimes(1);
  });

  it("revokes Google grants on delete-my-data and reports failure honestly", async () => {
    mocks.getDb.mockResolvedValue({
      select: () => ({
        from: () => ({
          where: async () => [
            { id: 1, label: "Work", encryptedRefreshToken: "enc" },
          ],
        }),
      }),
    });
    mocks.revokeGoogleRefreshToken.mockResolvedValue(false);
    mocks.deleteDiscordUserData.mockResolvedValue(undefined);

    const res = await dispatch(
      command("100000000000000005", "delete-my-data", [
        { name: "confirm", value: "DELETE" },
      ])
    );
    expect((res.payload as { type: number }).type).toBe(5);
    expect(mocks.revokeGoogleRefreshToken).toHaveBeenCalledWith("enc", 7);
    expect(mocks.deleteDiscordUserData).toHaveBeenCalledWith(
      "222222222222222222"
    );
    expect(followups[0].body.content).toContain(
      "myaccount.google.com/permissions"
    );
  });

  it("disconnect surfaces a failed Google revocation instead of claiming success", async () => {
    mocks.getGmailAccount.mockResolvedValue({
      id: 1,
      discordUserId: 7,
      label: "Work",
      encryptedRefreshToken: "enc",
    });
    mocks.revokeGoogleRefreshToken.mockResolvedValue(false);
    mocks.disconnectAccount.mockResolvedValue(undefined);

    await dispatch(
      command("100000000000000006", "disconnect", [
        { name: "account_id", value: 1 },
      ])
    );
    expect(mocks.disconnectAccount).toHaveBeenCalledWith(7, 1);
    expect(followups[0].body.content).toContain("did not confirm revoking");
    expect(followups[0].body.content).not.toContain("will no longer access");
    expect(mocks.revokeGoogleRefreshToken).toHaveBeenCalledWith("enc", 7);
  });

  it("connect link warns not to share it; account cap blocks a sixth link", async () => {
    mocks.listConnectedAccounts.mockResolvedValue([]);
    await dispatch(
      command("100000000000000007", "connect", [
        { name: "provider", value: "gmail" },
      ])
    );
    expect(followups[0].body.content).toContain("Do not share this link");

    mocks.listConnectedAccounts.mockResolvedValue(
      [1, 2, 3, 4, 5].map(id => ({ id }))
    );
    resetDiscordInteractionStateForTests(); // clear the oauth-link cooldown
    await dispatch(
      command("100000000000000008", "connect", [
        { name: "provider", value: "gmail" },
      ])
    );
    expect(followups.at(-1)?.body.content).toContain(
      "already have 5 Gmail accounts"
    );
    expect(followups.at(-1)?.body.content).not.toContain("accounts.google");
  });

  it("reauthorize is cooled down and shares the oauth-link bucket", async () => {
    mocks.getGmailAccount.mockResolvedValue({
      id: 1,
      discordUserId: 7,
      label: "Work",
      encryptedRefreshToken: "enc",
    });
    await dispatch(
      command("100000000000000009", "reauthorize", [
        { name: "account_id", value: 1 },
      ])
    );
    expect(followups[0].body.content).toContain("Do not share this link");
    const cooled = await dispatch(
      command("100000000000000010", "reauthorize", [
        { name: "account_id", value: 1 },
      ])
    );
    expect(
      (cooled.payload as { data: { content: string } }).data.content
    ).toContain("Please wait");
    // Alternating to /connect does not dodge the shared bucket.
    const cooledConnect = await dispatch(
      command("100000000000000011", "connect", [
        { name: "provider", value: "gmail" },
      ])
    );
    expect(
      (cooledConnect.payload as { data: { content: string } }).data.content
    ).toContain("Please wait");
  });
});
