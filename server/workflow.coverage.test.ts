import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createOrGetSummaryJob: vi.fn(),
  claimSummaryJob: vi.fn(),
  completeSummaryJob: vi.fn(),
  failSummaryJob: vi.fn(),
  getActiveAiCredential: vi.fn(),
  getDiscordUserById: vi.fn(),
  getProcessedExternalIds: vi.fn(),
  listActiveGmailAccounts: vi.fn(),
  markAccountNeedsReauthorization: vi.fn(),
  fetchUnreadItems: vi.fn(),
  sendDiscordDirectMessage: vi.fn(),
  createBrief: vi.fn(),
}));

vi.mock("./maildmDb", () => ({
  createOrGetSummaryJob: mocks.createOrGetSummaryJob,
  claimSummaryJob: mocks.claimSummaryJob,
  completeSummaryJob: mocks.completeSummaryJob,
  failSummaryJob: mocks.failSummaryJob,
  getActiveAiCredential: mocks.getActiveAiCredential,
  getDiscordUserById: mocks.getDiscordUserById,
  getProcessedExternalIds: mocks.getProcessedExternalIds,
  listActiveGmailAccounts: mocks.listActiveGmailAccounts,
  markAccountNeedsReauthorization: mocks.markAccountNeedsReauthorization,
}));
vi.mock("./gmail", () => ({
  gmailSourceAdapter: {
    provider: "gmail",
    fetchUnreadItems: mocks.fetchUnreadItems,
  },
}));
vi.mock("./discord", () => ({
  sendDiscordDirectMessage: mocks.sendDiscordDirectMessage,
}));
vi.mock("./maildmCrypto", () => ({
  decryptCredential: (value: string) => `plain:${value}`,
}));
vi.mock("./aiProviders", () => ({
  capItemsForBrief: (items: unknown[]) => items,
  resolveSupportedModel: (_provider: string, model: string) => ({ model }),
  screenModelText: (value: string, max: number) => value.slice(0, max),
  getAiAdapter: () => ({ createBrief: mocks.createBrief }),
}));

import { MaildmError, type NormalizedSourceItem } from "./maildmTypes";
import {
  deliveryDateString,
  escapeDiscordText,
  formatBrief,
  runDigestForSchedule,
} from "./maildmWorkflow";

const INPUT = { scheduleId: 5, discordUserId: 42, localDate: "2026-08-28" };
const mailItem = (accountId = 1): NormalizedSourceItem => ({
  sourceProvider: "gmail",
  sourceAccountId: accountId,
  externalId: "m1",
  sourceLabel: "",
  sender: "Sender",
  subject: "Subject",
  receivedAt: new Date("2026-08-28T00:00:00.000Z"),
  text: "Body",
});

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.createOrGetSummaryJob.mockResolvedValue({
    id: 99,
    status: "pending",
    attemptCount: 0,
    lastSafeErrorCode: null,
  });
  mocks.claimSummaryJob.mockResolvedValue("claim-token");
  mocks.completeSummaryJob.mockResolvedValue(undefined);
  mocks.failSummaryJob.mockResolvedValue(true);
  mocks.getDiscordUserById.mockResolvedValue({
    id: 42,
    discordUserId: "123456789",
  });
  mocks.listActiveGmailAccounts.mockResolvedValue([
    { id: 1, label: "Work", encryptedRefreshToken: "enc" },
  ]);
  mocks.getProcessedExternalIds.mockResolvedValue(new Map());
  mocks.fetchUnreadItems.mockResolvedValue([]);
  mocks.sendDiscordDirectMessage.mockResolvedValue({
    deliveryId: "d1",
    dmChannelId: "c1",
  });
  mocks.getActiveAiCredential.mockResolvedValue({
    provider: "openai",
    model: "model-x",
    encryptedApiKey: "enc-key",
  });
  mocks.createBrief.mockResolvedValue({
    headline: "Headline",
    overview: "Overview",
    noImportantMail: false,
    items: [
      {
        itemId: "item-1",
        sourceLabel: "Work",
        subject: "Subject",
        sender: "Sender",
        priority: "high",
        summary: "Summary",
        reason: "Reason",
      },
    ],
  });
});

describe("formatBrief / escapeDiscordText / deliveryDateString", () => {
  it("renders the exact no-mail message, with warnings appended", () => {
    const brief = {
      headline: "H",
      overview: "O",
      items: [],
      noImportantMail: true,
    };
    expect(formatBrief(brief)).toBe("No important unread mail today");
    expect(formatBrief(brief, { warnings: ["Reauthorize #1 Work"] })).toContain(
      "No important unread mail today\n\nReauthorize \\#1 Work"
    );
  });

  it("escapes markdown in model/email-derived fields and fits the Discord cap", () => {
    const items = Array.from({ length: 8 }, (_, i) => ({
      itemId: `item-${i + 1}`,
      sourceLabel: "Work",
      subject: `**Subject ${i}** ${"s".repeat(200)}`,
      sender: "Sender",
      priority: "high" as const,
      summary: "x".repeat(600),
      reason: "r".repeat(320),
    }));
    const rendered = formatBrief({
      headline: "H",
      overview: "O",
      items,
      noImportantMail: false,
    });
    expect(rendered.length).toBeLessThanOrEqual(1_900);
    expect(rendered).toContain("\\*\\*Subject");
    expect(rendered).toMatch(/more items?\./);
  });

  it("escapeDiscordText caps and escapes; deliveryDateString is timezone-aware", () => {
    expect(escapeDiscordText("a*b_c", 100)).toBe("a\\*b\\_c");
    expect(escapeDiscordText("x".repeat(50), 10)).toHaveLength(10);
    // 20:00Z is already the next day in Kolkata, still the same day in UTC.
    const instant = new Date("2026-08-28T20:00:00.000Z");
    expect(deliveryDateString(instant, "Asia/Kolkata")).toBe("2026-08-29");
    expect(deliveryDateString(instant, "UTC")).toBe("2026-08-28");
  });
});

describe("runDigestForSchedule", () => {
  it("short-circuits delivered, permanent-failed, exhausted, and claimed jobs", async () => {
    mocks.createOrGetSummaryJob.mockResolvedValue(null);
    await expect(runDigestForSchedule(INPUT)).resolves.toEqual({
      status: "already_delivered",
    });

    mocks.createOrGetSummaryJob.mockResolvedValue({
      id: 1,
      status: "failed",
      attemptCount: 1,
      lastSafeErrorCode: "permanent_ai_auth_failed",
    });
    await expect(runDigestForSchedule(INPUT)).resolves.toMatchObject({
      status: "failed_permanent",
    });

    mocks.createOrGetSummaryJob.mockResolvedValue({
      id: 1,
      status: "failed",
      attemptCount: 4,
      lastSafeErrorCode: "gmail_fetch_transient",
    });
    await expect(runDigestForSchedule(INPUT)).resolves.toMatchObject({
      status: "attempts_exhausted",
      attemptCount: 4,
    });

    mocks.createOrGetSummaryJob.mockResolvedValue({
      id: 1,
      status: "pending",
      attemptCount: 0,
      lastSafeErrorCode: null,
    });
    mocks.claimSummaryJob.mockResolvedValue(null);
    await expect(runDigestForSchedule(INPUT)).resolves.toEqual({
      status: "already_claimed",
    });
    expect(mocks.sendDiscordDirectMessage).not.toHaveBeenCalled();
  });

  it("manual runs use a separate idempotency key", async () => {
    await runDigestForSchedule({
      ...INPUT,
      kind: "manual",
      manualRunId: "run-1",
    });
    expect(mocks.createOrGetSummaryJob).toHaveBeenCalledWith(
      5,
      42,
      "2026-08-28",
      "digest-manual:5:2026-08-28:run-1"
    );
  });

  it("delivers the no-mail brief without calling the AI provider", async () => {
    const result = await runDigestForSchedule(INPUT);
    expect(result).toEqual({ status: "delivered", itemCount: 0 });
    expect(mocks.createBrief).not.toHaveBeenCalled();
    expect(mocks.sendDiscordDirectMessage).toHaveBeenCalledWith(
      "123456789",
      "No important unread mail today",
      expect.anything()
    );
    expect(mocks.completeSummaryJob).toHaveBeenCalledWith(
      expect.objectContaining({
        noImportantMail: true,
        claimToken: "claim-token",
      })
    );
  });

  it("delivers a grounded brief and records processed items transactionally", async () => {
    mocks.fetchUnreadItems.mockResolvedValue([mailItem()]);
    const result = await runDigestForSchedule(INPUT);
    expect(result).toEqual({ status: "delivered", itemCount: 1 });
    expect(mocks.createBrief).toHaveBeenCalledWith(
      expect.objectContaining({ apiKey: "plain:enc-key", model: "model-x" })
    );
    expect(mocks.completeSummaryJob).toHaveBeenCalledWith(
      expect.objectContaining({
        processedByAccount: [{ accountId: 1, externalIds: ["m1"] }],
      })
    );
  });

  it("setup-incomplete notices: no Gmail account, then no AI key", async () => {
    mocks.listActiveGmailAccounts.mockResolvedValue([]);
    await expect(runDigestForSchedule(INPUT)).resolves.toMatchObject({
      status: "delivered",
      setupIncomplete: true,
    });
    expect(mocks.sendDiscordDirectMessage.mock.calls[0][1]).toContain(
      "setup is incomplete"
    );

    mocks.listActiveGmailAccounts.mockResolvedValue([
      { id: 1, label: "Work", encryptedRefreshToken: "enc" },
    ]);
    mocks.fetchUnreadItems.mockResolvedValue([mailItem()]);
    mocks.getActiveAiCredential.mockResolvedValue(null);
    await expect(runDigestForSchedule(INPUT)).resolves.toMatchObject({
      setupIncomplete: true,
    });
    expect(mocks.createBrief).not.toHaveBeenCalled();
  });

  it("only invalid_grant (reauth) sidelines an account; transient failures stay retryable", async () => {
    mocks.fetchUnreadItems.mockRejectedValue(
      new MaildmError("grant dead", "reauth", "google_invalid_grant")
    );
    await expect(runDigestForSchedule(INPUT)).resolves.toEqual({
      status: "reauthorization_required",
      itemCount: 0,
    });
    expect(mocks.markAccountNeedsReauthorization).toHaveBeenCalledWith(
      1,
      "google_invalid_grant"
    );

    mocks.markAccountNeedsReauthorization.mockClear();
    mocks.fetchUnreadItems.mockRejectedValue(
      new MaildmError("upstream", "transient", "gmail_http_503")
    );
    await expect(runDigestForSchedule(INPUT)).rejects.toMatchObject({
      kind: "transient",
    });
    expect(mocks.markAccountNeedsReauthorization).not.toHaveBeenCalled();
    expect(mocks.failSummaryJob).toHaveBeenCalled();
  });

  it("permanent AI failure is terminal and recorded with the permanent_ prefix", async () => {
    mocks.fetchUnreadItems.mockResolvedValue([mailItem()]);
    mocks.createBrief.mockRejectedValue(
      new MaildmError("bad key", "permanent", "ai_auth_failed")
    );
    await expect(runDigestForSchedule(INPUT)).resolves.toEqual({
      status: "failed_permanent",
      safeCode: "permanent_ai_auth_failed",
    });
    expect(mocks.failSummaryJob).toHaveBeenCalledWith(
      99,
      "permanent_ai_auth_failed",
      "claim-token"
    );
  });

  it("Discord DM-closed is permanent; a lost claim reads as already delivered", async () => {
    mocks.sendDiscordDirectMessage.mockRejectedValue(
      Object.assign(new Error("closed"), { status: 403, code: 50007 })
    );
    await expect(runDigestForSchedule(INPUT)).resolves.toMatchObject({
      status: "failed_permanent",
      safeCode: "permanent_discord_dm_closed",
    });

    mocks.sendDiscordDirectMessage.mockResolvedValue({ deliveryId: "d1" });
    mocks.completeSummaryJob.mockRejectedValue(
      new Error("summary_job_claim_lost")
    );
    await expect(runDigestForSchedule(INPUT)).resolves.toEqual({
      status: "already_delivered",
    });
  });

  it("missing Discord user is a permanent failure, not a retry loop", async () => {
    mocks.getDiscordUserById.mockResolvedValue(null);
    await expect(runDigestForSchedule(INPUT)).resolves.toMatchObject({
      status: "failed_permanent",
      safeCode: "permanent_discord_user_missing",
    });
  });
});
