import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createPool: vi.fn(),
  drizzle: vi.fn(),
}));

vi.mock("mysql2/promise", () => ({ createPool: mocks.createPool }));
vi.mock("drizzle-orm/mysql2", () => ({ drizzle: mocks.drizzle }));

import {
  applyQueryTimeout,
  closeDb,
  getDb,
  parseDatabaseUrl,
  safeDbErrorCode,
} from "./db";
import { isMaildmError, MaildmError, safeErrorCode } from "./maildmTypes";

const savedUrl = process.env.DATABASE_URL;

beforeEach(() => {
  mocks.createPool.mockReset();
  mocks.drizzle.mockReset();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(async () => {
  await closeDb();
  if (savedUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = savedUrl;
  vi.restoreAllMocks();
});

describe("getDb / closeDb lifecycle", () => {
  it("returns null without a DATABASE_URL and never creates a pool", async () => {
    delete process.env.DATABASE_URL;
    await expect(getDb()).resolves.toBeNull();
    expect(mocks.createPool).not.toHaveBeenCalled();
  });

  it("creates the pool once, reuses it, and closes it on shutdown", async () => {
    process.env.DATABASE_URL = "mysql://u:p@localhost:3306/maildm";
    const pool = { end: vi.fn().mockResolvedValue(undefined) };
    mocks.createPool.mockReturnValue(pool);
    mocks.drizzle.mockReturnValue({ marker: "db" });

    await expect(getDb()).resolves.toEqual({ marker: "db" });
    await expect(getDb()).resolves.toEqual({ marker: "db" });
    expect(mocks.createPool).toHaveBeenCalledTimes(1);
    expect(mocks.createPool.mock.calls[0][0]).toMatchObject({
      host: "localhost",
      database: "maildm",
      charset: "utf8mb4",
    });

    await closeDb();
    expect(pool.end).toHaveBeenCalledTimes(1);
    // After close, a fresh pool is created on next use.
    await getDb();
    expect(mocks.createPool).toHaveBeenCalledTimes(2);
  });

  it("warns (without credentials) for a remote host without TLS", async () => {
    process.env.DATABASE_URL = "mysql://u:secret@db.example.com/maildm";
    mocks.createPool.mockReturnValue({
      end: vi.fn().mockResolvedValue(undefined),
    });
    mocks.drizzle.mockReturnValue({});
    await getDb();
    const logged = (console.warn as ReturnType<typeof vi.fn>).mock.calls
      .flat()
      .join(" ");
    expect(logged).toContain("without TLS");
    expect(logged).not.toContain("secret");
  });

  it("a malformed URL fails closed to null and logs only a safe code", async () => {
    process.env.DATABASE_URL = "://not a url with secret";
    await expect(getDb()).resolves.toBeNull();
    const logged = (console.warn as ReturnType<typeof vi.fn>).mock.calls
      .flat()
      .join(" ");
    expect(logged).not.toContain("secret");
  });

  it("closeDb tolerates a pool that fails to end", async () => {
    process.env.DATABASE_URL = "mysql://u:p@localhost/maildm";
    mocks.createPool.mockReturnValue({
      end: vi.fn().mockRejectedValue(new Error("already closed")),
    });
    mocks.drizzle.mockReturnValue({});
    await getDb();
    await expect(closeDb()).resolves.toBeUndefined();
    await expect(closeDb()).resolves.toBeUndefined();
  });
});

describe("parseDatabaseUrl / safeDbErrorCode (edges)", () => {
  it("decodes credentials, defaults the port, and clamps pool params", () => {
    const parsed = parseDatabaseUrl(
      "mysql://user%40corp:p%40ss@db.example.com/maildm?connectionLimit=9999&queueLimit=-5&connectTimeout=10&ssl-mode=VERIFY_IDENTITY&bogus=1"
    );
    expect(parsed.host).toBe("db.example.com");
    expect(parsed.isLocalHost).toBe(false);
    expect(parsed.tlsEnabled).toBe(true);
    expect(parsed.poolOptions).toMatchObject({
      port: 3306,
      user: "user@corp",
      connectionLimit: 100,
      queueLimit: 1,
      connectTimeout: 1000,
    });
    expect(parsed.poolOptions).not.toHaveProperty("bogus");
  });

  it("ssl=false disables TLS; unparseable ssl fails safe to verified TLS", () => {
    expect(parseDatabaseUrl("mysql://u:p@h/db?ssl=false").tlsEnabled).toBe(
      false
    );
    expect(parseDatabaseUrl("mysql://u:p@h/db?ssl=banana").tlsEnabled).toBe(
      true
    );
    expect(
      parseDatabaseUrl('mysql://u:p@h/db?ssl={"rejectUnauthorized":false}')
        .poolOptions.ssl
    ).toEqual({ rejectUnauthorized: false });
    expect(parseDatabaseUrl("mysql://u:p@[::1]/db").isLocalHost).toBe(true);
  });

  it("queueLimit is always finite and queryTimeout is bounded", () => {
    // Default: finite queue (mysql2's 0 would be unbounded), 30s queries.
    const defaults = parseDatabaseUrl("mysql://u:p@localhost/maildm");
    expect(defaults.poolOptions.queueLimit).toBe(100);
    expect(defaults.queryTimeoutMs).toBe(30_000);
    // An explicit 0 (mysql2 for "unbounded") is clamped to finite too.
    expect(
      parseDatabaseUrl("mysql://u:p@localhost/maildm?queueLimit=0").poolOptions
        .queueLimit
    ).toBe(1);
    expect(
      parseDatabaseUrl(
        "mysql://u:p@localhost/maildm?queueLimit=999999&queryTimeout=5"
      )
    ).toMatchObject({
      poolOptions: { queueLimit: 10_000 },
      queryTimeoutMs: 1_000,
    });
    expect(
      parseDatabaseUrl("mysql://u:p@localhost/maildm?queryTimeout=999999")
        .queryTimeoutMs
    ).toBe(120_000);
  });

  it("applyQueryTimeout injects mysql2's per-query timeout everywhere", async () => {
    const connQuery = vi.fn().mockResolvedValue("conn-query");
    const connExecute = vi.fn().mockResolvedValue("conn-execute");
    const conn = { query: connQuery, execute: connExecute };
    const poolQuery = vi.fn().mockResolvedValue("pool-query");
    const poolExecute = vi.fn().mockResolvedValue("pool-execute");
    const pool = {
      query: poolQuery,
      execute: poolExecute,
      getConnection: vi.fn().mockResolvedValue(conn),
    };
    applyQueryTimeout(pool, 30_000);

    // String form (drizzle's client.execute) becomes an options object.
    await pool.execute("select 1", []);
    expect(poolExecute).toHaveBeenCalledWith(
      { sql: "select 1", timeout: 30_000 },
      []
    );
    // Object form (drizzle's prepared query) keeps its other options.
    await pool.query({ sql: "select ?", rowsAsArray: true }, [1]);
    expect(poolQuery).toHaveBeenCalledWith(
      { sql: "select ?", rowsAsArray: true, timeout: 30_000 },
      [1]
    );
    // An explicit caller timeout wins.
    await pool.query({ sql: "select 1", timeout: 5_000 });
    expect(poolQuery).toHaveBeenLastCalledWith({
      sql: "select 1",
      timeout: 5_000,
    });
    // Connections from getConnection (drizzle transactions) are wrapped,
    // and re-wrapping the same connection does not stack wrappers.
    const first = await pool.getConnection();
    await first.query("begin");
    expect(connQuery).toHaveBeenCalledWith({
      sql: "begin",
      timeout: 30_000,
    });
    const second = await pool.getConnection();
    await second.execute("commit");
    expect(connExecute).toHaveBeenCalledTimes(1);
    expect(connExecute).toHaveBeenCalledWith({
      sql: "commit",
      timeout: 30_000,
    });
  });

  it("safeDbErrorCode only passes through shaped codes", () => {
    expect(safeDbErrorCode({ code: "ECONNREFUSED" })).toBe("ECONNREFUSED");
    expect(safeDbErrorCode({ code: "mysql://u:p@host" })).toBe("db_error");
    expect(safeDbErrorCode(new Error("boom"))).toBe("db_error");
    expect(safeDbErrorCode(null)).toBe("db_error");
    expect(safeDbErrorCode("string")).toBe("db_error");
  });
});

describe("MaildmError taxonomy helpers", () => {
  it("retryable only for quota/transient; safe codes never come from messages", () => {
    expect(new MaildmError("x", "quota", "ai_rate_limited").retryable).toBe(
      true
    );
    expect(new MaildmError("x", "transient", "ai_http_500").retryable).toBe(
      true
    );
    expect(
      new MaildmError("x", "reauth", "google_invalid_grant").retryable
    ).toBe(false);
    expect(new MaildmError("x", "permanent", "ai_auth_failed").retryable).toBe(
      false
    );

    expect(isMaildmError(new MaildmError("x", "quota", "q"))).toBe(true);
    expect(isMaildmError(new Error("x"))).toBe(false);

    expect(
      safeErrorCode(new MaildmError("secret text", "quota", "ai_rate_limited"))
    ).toBe("ai_rate_limited");
    expect(safeErrorCode(new Error("summary_job_claim_lost"))).toBe(
      "summary_job_claim_lost"
    );
    expect(safeErrorCode(new Error("Failed with token abc123"))).toBe(
      "digest_failed"
    );
    expect(safeErrorCode("nope", "fallback_code")).toBe("fallback_code");
  });
});
