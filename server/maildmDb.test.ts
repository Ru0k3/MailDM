import { describe, expect, it } from "vitest";
import { parseDatabaseUrl, safeDbErrorCode } from "./db";
import {
  MAX_SUMMARY_JOB_ATTEMPTS,
  SUMMARY_JOB_LEASE_MS,
  canClaimJob,
  isClaimStale,
  purgeCutoffs,
  retentionCutoff,
  sanitizeAuditDetail,
  sanitizeSafeErrorCode,
  shouldRunPurge,
} from "./maildmDb";

const DAY = 24 * 60 * 60 * 1000;
const now = new Date("2026-12-24T00:00:00.000Z");

describe("retention cutoffs", () => {
  it("scrubs summary text and deletes audit rows after 30 days", () => {
    const cutoffs = purgeCutoffs(now);
    expect(now.getTime() - cutoffs.summaryTextBefore.getTime()).toBe(30 * DAY);
    expect(now.getTime() - cutoffs.auditBefore.getTime()).toBe(30 * DAY);
  });

  it("keeps terminal delivery jobs and dedup ids for 90 days", () => {
    const cutoffs = purgeCutoffs(now);
    expect(now.getTime() - cutoffs.deliveryJobsBefore.getTime()).toBe(90 * DAY);
    expect(now.getTime() - cutoffs.processedItemsBefore.getTime()).toBe(
      90 * DAY
    );
  });

  it("boundary: a row exactly at the cutoff is kept, one ms older is purged", () => {
    const cutoff = retentionCutoff(now, 30);
    const exactlyThirtyDaysOld = new Date(now.getTime() - 30 * DAY);
    const justOlder = new Date(exactlyThirtyDaysOld.getTime() - 1);
    // purgeExpiredData deletes/scrubs where createdAt < cutoff (strict).
    expect(exactlyThirtyDaysOld < cutoff).toBe(false);
    expect(justOlder < cutoff).toBe(true);
  });

  it("purges OAuth states one day after expiry", () => {
    expect(
      now.getTime() - purgeCutoffs(now).oauthStatesExpiredBefore.getTime()
    ).toBe(DAY);
  });
});

describe("purge throttle", () => {
  it("runs on first tick, then at most daily", () => {
    expect(shouldRunPurge(null, now.getTime())).toBe(true);
    expect(shouldRunPurge(now.getTime(), now.getTime() + DAY - 1)).toBe(false);
    expect(shouldRunPurge(now.getTime(), now.getTime() + DAY)).toBe(true);
  });
});

describe("claim fencing", () => {
  it("pending and failed jobs are claimable, delivered jobs are not", () => {
    expect(
      canClaimJob({ status: "pending", claimedAt: null, attemptCount: 0 }, now)
    ).toBe(true);
    expect(
      canClaimJob({ status: "failed", claimedAt: null, attemptCount: 2 }, now)
    ).toBe(true);
    expect(
      canClaimJob(
        { status: "delivered", claimedAt: null, attemptCount: 1 },
        now
      )
    ).toBe(false);
  });

  it("a claimed job is reclaimable only after the lease goes stale", () => {
    const fresh = new Date(now.getTime() - SUMMARY_JOB_LEASE_MS + 1000);
    const stale = new Date(now.getTime() - SUMMARY_JOB_LEASE_MS - 1000);
    expect(isClaimStale(fresh, now)).toBe(false);
    expect(isClaimStale(stale, now)).toBe(true);
    expect(isClaimStale(null, now)).toBe(false);
    expect(
      canClaimJob({ status: "claimed", claimedAt: fresh, attemptCount: 1 }, now)
    ).toBe(false);
    expect(
      canClaimJob({ status: "claimed", claimedAt: stale, attemptCount: 1 }, now)
    ).toBe(true);
  });

  it("attempt cap makes a poison job terminal", () => {
    expect(
      canClaimJob(
        {
          status: "failed",
          claimedAt: null,
          attemptCount: MAX_SUMMARY_JOB_ATTEMPTS,
        },
        now
      )
    ).toBe(false);
    expect(
      canClaimJob(
        {
          status: "pending",
          claimedAt: null,
          attemptCount: MAX_SUMMARY_JOB_ATTEMPTS - 1,
        },
        now
      )
    ).toBe(true);
  });
});

describe("audit / safe-code sanitization", () => {
  it("keeps known enum values as audit detail", () => {
    expect(sanitizeAuditDetail("openai")).toBe("openai");
    expect(sanitizeAuditDetail("gmail")).toBe("gmail");
  });

  it("drops user labels and any other free text from audit detail", () => {
    expect(sanitizeAuditDetail("Work")).toBeNull();
    expect(sanitizeAuditDetail("alice@example.com")).toBeNull();
    expect(sanitizeAuditDetail("my personal inbox")).toBeNull();
    expect(sanitizeAuditDetail(undefined)).toBeNull();
  });

  it("only snake_case reason codes are persisted", () => {
    expect(sanitizeSafeErrorCode("gmail_http_503")).toBe("gmail_http_503");
    expect(sanitizeSafeErrorCode("Google")).toBe("unknown_error");
    expect(sanitizeSafeErrorCode("https://example.com/token")).toBe(
      "unknown_error"
    );
    expect(sanitizeSafeErrorCode("")).toBe("unknown_error");
  });
});

describe("DATABASE_URL pool/TLS parsing", () => {
  it("defaults: pool of 10, utf8mb4, no TLS for localhost", () => {
    const parsed = parseDatabaseUrl("mysql://user:pass@localhost:3306/maildm");
    expect(parsed.isLocalHost).toBe(true);
    expect(parsed.tlsEnabled).toBe(false);
    expect(parsed.poolOptions.connectionLimit).toBe(10);
    expect(parsed.poolOptions.charset).toBe("utf8mb4");
    expect(parsed.poolOptions.ssl).toBeUndefined();
  });

  it("ssl=true enables verified TLS and pool params are honoured", () => {
    const parsed = parseDatabaseUrl(
      "mysql://user:pass@db.example.com/maildm?ssl=true&connectionLimit=25&connectTimeout=5000"
    );
    expect(parsed.isLocalHost).toBe(false);
    expect(parsed.tlsEnabled).toBe(true);
    expect(parsed.poolOptions.ssl).toEqual({ rejectUnauthorized: true });
    expect(parsed.poolOptions.connectionLimit).toBe(25);
    expect(parsed.poolOptions.connectTimeout).toBe(5000);
  });

  it("ssl-mode and JSON ssl forms work; bogus pool sizes fall back/clamp", () => {
    expect(
      parseDatabaseUrl("mysql://u:p@h/db?ssl-mode=REQUIRED").tlsEnabled
    ).toBe(true);
    expect(
      parseDatabaseUrl("mysql://u:p@h/db?ssl-mode=DISABLED").tlsEnabled
    ).toBe(false);
    expect(
      parseDatabaseUrl(
        `mysql://u:p@h/db?ssl=${encodeURIComponent('{"rejectUnauthorized":false}')}`
      ).poolOptions.ssl
    ).toEqual({ rejectUnauthorized: false });
    expect(
      parseDatabaseUrl("mysql://u:p@h/db?connectionLimit=99999").poolOptions
        .connectionLimit
    ).toBe(100);
    expect(
      parseDatabaseUrl("mysql://u:p@h/db?connectionLimit=abc").poolOptions
        .connectionLimit
    ).toBe(10);
  });

  it("safeDbErrorCode never returns message text", () => {
    expect(
      safeDbErrorCode({
        code: "ECONNREFUSED",
        message: "mysql://u:secret@h/db",
      })
    ).toBe("ECONNREFUSED");
    expect(safeDbErrorCode(new Error("mysql://u:secret@h/db"))).toBe(
      "db_error"
    );
    expect(safeDbErrorCode(null)).toBe("db_error");
  });
});
