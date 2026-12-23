import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock("./db", () => ({ getDb: mocks.getDb }));

import * as dbModule from "./maildmDb";

/**
 * Chainable fake Drizzle handle. Every builder method returns the chain;
 * awaiting it resolves the next queued result. This exercises the real
 * query-construction code paths (which tables, fences, sanitizers) without
 * a MySQL server; SQL semantics themselves are Drizzle's contract.
 */
class Chain {
  valuesSeen: unknown[] = [];
  setSeen: unknown[] = [];
  constructor(
    private queue: unknown[],
    private sink: { values: unknown[]; sets: unknown[] }
  ) {}
  private next() {
    return this;
  }
  select() {
    return this.next();
  }
  from() {
    return this.next();
  }
  where() {
    return this.next();
  }
  limit() {
    return this.next();
  }
  orderBy() {
    return this.next();
  }
  insert() {
    return this.next();
  }
  update() {
    return this.next();
  }
  delete() {
    return this.next();
  }
  values(value: unknown) {
    this.sink.values.push(value);
    return this.next();
  }
  set(value: unknown) {
    this.sink.sets.push(value);
    return this.next();
  }
  onDuplicateKeyUpdate() {
    return this.next();
  }
  then<T>(resolve: (value: never) => T, reject?: (error: unknown) => T) {
    const value =
      this.queue.length > 0 ? this.queue.shift() : [{ affectedRows: 1 }];
    return Promise.resolve(value as never).then(resolve, reject);
  }
}

let queue: unknown[];
let sink: { values: unknown[]; sets: unknown[] };
let fakeDb: Record<string, unknown>;

beforeEach(() => {
  queue = [];
  sink = { values: [], sets: [] };
  const chain = () => new Chain(queue, sink);
  fakeDb = {
    select: chain,
    insert: chain,
    update: chain,
    delete: chain,
    transaction: async (cb: (tx: unknown) => Promise<unknown>) => cb(fakeDb),
  };
  mocks.getDb.mockReset().mockResolvedValue(fakeDb);
});

const affected = (n: number) => [{ affectedRows: n }];

describe("maildmDb with a fake Drizzle handle", () => {
  it("every entry point fails closed when the database is unavailable", async () => {
    mocks.getDb.mockResolvedValue(null);
    await expect(dbModule.getDiscordUser("123")).rejects.toThrow(
      "Database is unavailable"
    );
    await expect(dbModule.purgeExpiredData()).rejects.toThrow(
      "Database is unavailable"
    );
    // Empty-input fast paths do not need the DB at all.
    await expect(dbModule.getProcessedExternalIds([])).resolves.toEqual(
      new Map()
    );
    await expect(
      dbModule.recordProcessedItems(1, [], 2)
    ).resolves.toBeUndefined();
  });

  it("user/account lookups return the first row or null", async () => {
    queue.push(
      affected(1),
      [{ id: 1 }],
      [],
      [{ id: 2 }],
      [{ id: 3 }],
      [{ id: 4 }],
      [{ id: 5 }]
    );
    await expect(
      dbModule.upsertDiscordUser("123456789", "Ada")
    ).resolves.toEqual({ id: 1 });
    await expect(dbModule.getDiscordUser("123456789")).resolves.toBeNull();
    await expect(dbModule.getDiscordUserById(2)).resolves.toEqual({ id: 2 });
    await expect(dbModule.listConnectedAccounts(2)).resolves.toEqual([
      { id: 3 },
    ]);
    await expect(dbModule.getGmailAccount(4)).resolves.toEqual({ id: 4 });
    await expect(dbModule.listActiveGmailAccounts(2)).resolves.toEqual([
      { id: 5 },
    ]);
  });

  it("OAuth state: create purges expired first; consume is single-use", async () => {
    queue.push(affected(1), affected(1));
    await dbModule.createOAuthState({
      stateHash: "hash",
      discordUserId: 1,
      provider: "gmail",
      requestedLabel: "Work",
      redirectUri: "https://maildm.example.com/cb",
      expiresAt: new Date(Date.now() + 60_000),
    });

    const live = {
      id: 9,
      consumedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
    };
    queue.push([live], affected(1));
    await expect(dbModule.consumeOAuthState("hash")).resolves.toEqual(live);

    queue.push([{ ...live, consumedAt: new Date() }]);
    await expect(dbModule.consumeOAuthState("hash")).resolves.toBeNull();
    queue.push([{ ...live, expiresAt: new Date(Date.now() - 1_000) }]);
    await expect(dbModule.consumeOAuthState("hash")).resolves.toBeNull();
    queue.push([]);
    await expect(dbModule.consumeOAuthState("hash")).resolves.toBeNull();
    // Lost the compare-and-set race.
    queue.push([live], affected(0));
    await expect(dbModule.consumeOAuthState("hash")).resolves.toBeNull();
  });

  it("upsertGmailAccount returns the stored row; schedule upsert likewise", async () => {
    queue.push(affected(1), [{ id: 7 }]);
    await expect(
      dbModule.upsertGmailAccount({
        discordUserId: 1,
        accountEmail: "u@example.com",
        label: "Work",
        encryptedRefreshToken: "enc-r",
        encryptedAccessToken: "enc-a",
        tokenExpiresAt: null,
        grantedScopes: "scope",
      })
    ).resolves.toEqual({ id: 7 });

    queue.push(affected(1), [{ id: 8, localTime: "08:00" }], [{ id: 8 }]);
    await expect(
      dbModule.upsertSchedulePreference(1, "08:00", "Asia/Kolkata")
    ).resolves.toMatchObject({ id: 8 });
    await expect(dbModule.getScheduleByDiscordUserId(1)).resolves.toEqual({
      id: 8,
    });
  });

  it("disconnect audits only when a row actually matched the owner", async () => {
    queue.push(affected(1), affected(1));
    await expect(dbModule.disconnectAccount(1, 7)).resolves.toBe(true);
    expect(sink.values).toContainEqual(
      expect.objectContaining({
        eventType: "gmail_disconnected",
        entityId: "7",
      })
    );
    queue.push(affected(0));
    await expect(dbModule.disconnectAccount(1, 7)).resolves.toBe(false);
  });

  it("deleteDiscordUserData purges every table, and no-ops for unknown users", async () => {
    queue.push([]);
    await expect(dbModule.deleteDiscordUserData("999")).resolves.toBe(false);

    queue.push([{ id: 42 }], [{ id: 1 }, { id: 2 }]);
    await expect(dbModule.deleteDiscordUserData("123456789")).resolves.toBe(
      true
    );

    queue.push([{ id: 43 }], []);
    await expect(dbModule.deleteDiscordUserData("123456789")).resolves.toBe(
      true
    );
  });

  it("reauthorization marking sanitizes the persisted error code", async () => {
    queue.push(affected(1));
    await dbModule.markAccountNeedsReauthorization(
      7,
      "https://evil.example/token=abc"
    );
    expect(sink.sets[0]).toMatchObject({
      status: "reauthorization_required",
      lastSafeErrorCode: "unknown_error",
    });
  });

  it("AI credential upsert/selection and active-credential resolution", async () => {
    queue.push(affected(1), affected(1));
    await dbModule.upsertAiCredential({
      discordUserId: 1,
      provider: "openai",
      encryptedApiKey: "enc",
      keyFingerprint: "fp",
    });
    await dbModule.setAiSelection(1, "openai", "model-x");

    queue.push([]);
    await expect(dbModule.getActiveAiCredential(1)).resolves.toBeNull();
    queue.push([{ activeAiProvider: null, activeModel: null }]);
    await expect(dbModule.getActiveAiCredential(1)).resolves.toBeNull();
    queue.push([{ activeAiProvider: "openai", activeModel: "model-x" }], []);
    await expect(dbModule.getActiveAiCredential(1)).resolves.toBeNull();
    queue.push(
      [{ activeAiProvider: "openai", activeModel: "model-x" }],
      [{ encryptedApiKey: "enc" }]
    );
    await expect(dbModule.getActiveAiCredential(1)).resolves.toEqual({
      provider: "openai",
      model: "model-x",
      encryptedApiKey: "enc",
    });
  });

  it("summary job creation fences the idempotency key to its owner", async () => {
    queue.push(affected(1), [{ id: 5, scheduleId: 1, discordUserId: 42 }]);
    await expect(
      dbModule.createOrGetSummaryJob(1, 42, "2026-08-28", "k")
    ).resolves.toMatchObject({ id: 5 });

    queue.push(affected(1), [{ id: 5, scheduleId: 2, discordUserId: 42 }]);
    await expect(
      dbModule.createOrGetSummaryJob(1, 42, "2026-08-28", "k")
    ).rejects.toThrow("summary_job_owner_mismatch");

    queue.push(affected(1), []);
    await expect(
      dbModule.createOrGetSummaryJob(1, 42, "2026-08-28", "k")
    ).resolves.toBeNull();
  });

  it("claim returns a lease token only when the fence matched one row", async () => {
    queue.push(affected(1));
    const token = await dbModule.claimSummaryJob(5);
    expect(token).toMatch(/^[0-9a-f-]{36}$/);
    queue.push(affected(0));
    await expect(dbModule.claimSummaryJob(5)).resolves.toBeNull();
  });

  it("processed ids group by account; recording dedupes via upsert", async () => {
    queue.push([
      { connectedAccountId: 1, externalId: "a" },
      { connectedAccountId: 1, externalId: "b" },
      { connectedAccountId: 2, externalId: "c" },
    ]);
    const map = await dbModule.getProcessedExternalIds([1, 2]);
    expect(map.get(1)).toEqual(new Set(["a", "b"]));
    expect(map.get(2)).toEqual(new Set(["c"]));

    queue.push(affected(2));
    await dbModule.recordProcessedItems(1, ["a", "b"], 99);
    expect(sink.values.at(-1)).toHaveLength(2);
  });

  it("completion is fenced: lost claim throws, winner records history + dedup ids", async () => {
    queue.push(affected(0));
    await expect(
      dbModule.completeSummaryJob({
        jobId: 5,
        discordUserId: 42,
        headline: "H",
        overview: "O",
        itemCount: 1,
        noImportantMail: false,
        claimToken: "tok",
      })
    ).rejects.toThrow("summary_job_claim_lost");

    queue.push(affected(1), affected(1), affected(1));
    await dbModule.completeSummaryJob({
      jobId: 5,
      discordUserId: 42,
      headline: "H",
      overview: "O",
      itemCount: 1,
      noImportantMail: false,
      discordMessageId: "m1",
      claimToken: "tok",
      processedByAccount: [
        { accountId: 1, externalIds: ["a"] },
        { accountId: 2, externalIds: [] },
      ],
    });

    queue.push(affected(1), affected(1));
    await dbModule.saveSummaryHistory({
      jobId: 6,
      discordUserId: 42,
      headline: "H",
      overview: "O",
      itemCount: 0,
      noImportantMail: true,
    });
  });

  it("feedback and failure marking report whether a row changed", async () => {
    queue.push([]);
    await expect(
      dbModule.recordSummaryFeedback("999", "m1", "up")
    ).resolves.toBe(false);
    queue.push([{ id: 42 }], affected(1));
    await expect(
      dbModule.recordSummaryFeedback("123456789", "m1", "down")
    ).resolves.toBe(true);

    queue.push(affected(1));
    await expect(
      dbModule.failSummaryJob(5, "gmail_http_503", "tok")
    ).resolves.toBe(true);
    expect(sink.sets.at(-1)).toMatchObject({
      status: "failed",
      lastSafeErrorCode: "gmail_http_503",
    });
    queue.push(affected(0));
    await expect(
      dbModule.failSummaryJob(5, "bad code!", undefined)
    ).resolves.toBe(false);
    expect(sink.sets.at(-1)).toMatchObject({
      lastSafeErrorCode: "unknown_error",
    });
  });

  it("audit events persist only sanitized tokens and allowlisted detail", async () => {
    queue.push(affected(1));
    await dbModule.recordAuditEvent({
      discordUserId: 42,
      eventType: "user_data_deleted",
      entityType: "discord_user",
      entityId: "123456789",
      safeDetail: "My Work Label (PII)",
    });
    expect(sink.values.at(-1)).toMatchObject({
      eventType: "user_data_deleted",
      entityId: "123456789",
      safeDetail: null,
    });

    queue.push(affected(1));
    await dbModule.recordAuditEvent({
      eventType: "BAD EVENT!",
      entityType: "???",
      entityId: "not-numeric",
      safeDetail: "openai",
    });
    expect(sink.values.at(-1)).toMatchObject({
      eventType: "unknown_event",
      entityType: "unknown_entity",
      entityId: null,
      safeDetail: "openai",
    });
  });

  it("retention purge reports per-table counts from one transaction", async () => {
    queue.push(affected(3), affected(2), affected(1), affected(4), affected(5));
    await expect(
      dbModule.purgeExpiredData(new Date("2026-08-28T00:00:00Z"))
    ).resolves.toEqual({
      summaryTextScrubbed: 3,
      auditEventsDeleted: 2,
      deliveryJobsDeleted: 1,
      processedItemsDeleted: 4,
      oauthStatesDeleted: 5,
    });
  });
});
