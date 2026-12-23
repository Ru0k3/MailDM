import { randomUUID } from "node:crypto";
import {
  and,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  sql,
} from "drizzle-orm";
import {
  aiCredentials,
  aiProviderValues,
  auditEvents,
  connectedAccounts,
  connectionStatusValues,
  deliverySchedules,
  discordUsers,
  oauthStates,
  processedSourceItems,
  scheduleStatusValues,
  sourceProviderValues,
  summaryHistory,
  summaryJobStatusValues,
  summaryJobs,
} from "../drizzle/schema";
import { getDb } from "./db";
import type { AiProvider, SourceProvider } from "./maildmTypes";

async function requiredDb() {
  const db = await getDb();
  if (!db) throw new Error("Database is unavailable");
  return db;
}

/* ------------------------------------------------------------------ */
/* Retention + claim-lease policy (pure helpers, unit-tested)          */
/* ------------------------------------------------------------------ */

/** Brief headline/overview text is scrubbed after this many days. */
export const SUMMARY_TEXT_RETENTION_DAYS = 30;
/** Audit rows are deleted after this many days. */
export const AUDIT_RETENTION_DAYS = 30;
/** Terminal (delivered/failed) delivery jobs (+ their history rows) go after this. */
export const DELIVERY_JOB_RETENTION_DAYS = 90;
/** Dedup identifiers for processed mail expire after this many days. */
export const PROCESSED_ITEM_RETENTION_DAYS = 90;
/** Expired OAuth states are kept this long past expiry, then purged. */
export const OAUTH_STATE_GRACE_DAYS = 1;

/**
 * A claim is a lease, not ownership forever: if the claimer dies, another
 * runner may reclaim after this window. It must exceed the worst-case job
 * runtime (Gmail fetch + AI call + DM send); 30 minutes is well above any
 * healthy digest while still recovering a crashed claim the same day.
 */
export const SUMMARY_JOB_LEASE_MS = 30 * 60 * 1000;
/** Poison-job cap: a job that has failed this many attempts is terminal. */
export const MAX_SUMMARY_JOB_ATTEMPTS = 12;
/** purgeExpiredData runs at most this often from the scheduler tick. */
export const PURGE_INTERVAL_MS = 24 * 60 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Rows strictly older than the returned instant are past retention. */
export function retentionCutoff(now: Date, days: number): Date {
  return new Date(now.getTime() - days * DAY_MS);
}

export function purgeCutoffs(now: Date) {
  return {
    summaryTextBefore: retentionCutoff(now, SUMMARY_TEXT_RETENTION_DAYS),
    auditBefore: retentionCutoff(now, AUDIT_RETENTION_DAYS),
    deliveryJobsBefore: retentionCutoff(now, DELIVERY_JOB_RETENTION_DAYS),
    processedItemsBefore: retentionCutoff(now, PROCESSED_ITEM_RETENTION_DAYS),
    oauthStatesExpiredBefore: retentionCutoff(now, OAUTH_STATE_GRACE_DAYS),
  };
}

export function shouldRunPurge(
  lastRunAtMs: number | null,
  nowMs: number
): boolean {
  return lastRunAtMs === null || nowMs - lastRunAtMs >= PURGE_INTERVAL_MS;
}

export function isClaimStale(claimedAt: Date | null, now: Date): boolean {
  return (
    claimedAt !== null &&
    now.getTime() - claimedAt.getTime() > SUMMARY_JOB_LEASE_MS
  );
}

/** Pure mirror of the claim predicate used in claimSummaryJob's UPDATE. */
export function canClaimJob(
  job: { status: string; claimedAt: Date | null; attemptCount: number },
  now: Date
): boolean {
  if (job.attemptCount >= MAX_SUMMARY_JOB_ATTEMPTS) return false;
  if (job.status === "pending" || job.status === "failed") return true;
  if (job.status === "claimed") return isClaimStale(job.claimedAt, now);
  return false;
}

/* ------------------------------------------------------------------ */
/* Safe-code / audit-detail sanitization                               */
/* ------------------------------------------------------------------ */

/**
 * Only lowercase snake_case reason codes may be persisted. Anything else
 * (an exception message's first word, a URL, a token fragment) collapses
 * to "unknown_error" so user content can never land in a *_safe_* column.
 */
export function sanitizeSafeErrorCode(code: string): string {
  return /^[a-z][a-z0-9_]{0,79}$/.test(code) ? code : "unknown_error";
}

const AUDIT_DETAIL_ALLOWLIST = new Set<string>([
  ...aiProviderValues,
  ...sourceProviderValues,
  ...connectionStatusValues,
  ...scheduleStatusValues,
  ...summaryJobStatusValues,
]);

/**
 * Audit safeDetail may only carry a known enum value (provider/status).
 * User-chosen text such as an account label is PII and is dropped, never
 * stored — audit rows can outlive the user row, so they must stay clean.
 */
export function sanitizeAuditDetail(detail: string | undefined): string | null {
  if (!detail) return null;
  return AUDIT_DETAIL_ALLOWLIST.has(detail) ? detail : null;
}

function sanitizeAuditToken(value: string, fallback: string): string {
  return /^[a-z][a-z0-9_]{0,99}$/.test(value) ? value : fallback;
}

function sanitizeEntityId(entityId: string | undefined): string | null {
  if (!entityId) return null;
  return /^[0-9]{1,32}$/.test(entityId) ? entityId : null;
}

/* ------------------------------------------------------------------ */
/* Users / accounts                                                    */
/* ------------------------------------------------------------------ */

export async function upsertDiscordUser(
  discordUserId: string,
  displayName: string | null
) {
  const db = await requiredDb();
  return db.transaction(async tx => {
    await tx
      .insert(discordUsers)
      .values({ discordUserId, displayName })
      .onDuplicateKeyUpdate({ set: { displayName, updatedAt: new Date() } });
    const rows = await tx
      .select()
      .from(discordUsers)
      .where(eq(discordUsers.discordUserId, discordUserId))
      .limit(1);
    return rows[0] ?? null;
  });
}

export async function getDiscordUser(discordUserId: string) {
  const db = await requiredDb();
  const rows = await db
    .select()
    .from(discordUsers)
    .where(eq(discordUsers.discordUserId, discordUserId))
    .limit(1);
  return rows[0] ?? null;
}

export async function getDiscordUserById(id: number) {
  const db = await requiredDb();
  const rows = await db
    .select()
    .from(discordUsers)
    .where(eq(discordUsers.id, id))
    .limit(1);
  return rows[0] ?? null;
}

export async function listConnectedAccounts(discordUserId: number) {
  const db = await requiredDb();
  return db
    .select({
      id: connectedAccounts.id,
      accountEmail: connectedAccounts.accountEmail,
      label: connectedAccounts.label,
      status: connectedAccounts.status,
      provider: connectedAccounts.provider,
      lastSuccessfulFetchAt: connectedAccounts.lastSuccessfulFetchAt,
    })
    .from(connectedAccounts)
    .where(eq(connectedAccounts.discordUserId, discordUserId))
    .orderBy(desc(connectedAccounts.createdAt));
}

export async function createOAuthState(input: {
  stateHash: string;
  discordUserId: number;
  provider: SourceProvider;
  requestedLabel: string;
  redirectUri: string;
  expiresAt: Date;
  expectedAccountEmail?: string | null;
  expectedConnectedAccountId?: number | null;
}) {
  const db = await requiredDb();
  await db.transaction(async tx => {
    await tx.delete(oauthStates).where(lt(oauthStates.expiresAt, new Date()));
    await tx.insert(oauthStates).values(input);
  });
}

export async function getOAuthState(stateHash: string) {
  const db = await requiredDb();
  const rows = await db
    .select()
    .from(oauthStates)
    .where(eq(oauthStates.stateHash, stateHash))
    .limit(1);
  return rows[0] ?? null;
}

export async function getGmailAccountByEmail(
  discordUserId: number,
  accountEmail: string
) {
  const db = await requiredDb();
  const rows = await db
    .select()
    .from(connectedAccounts)
    .where(
      and(
        eq(connectedAccounts.discordUserId, discordUserId),
        eq(connectedAccounts.accountEmail, accountEmail.trim().toLowerCase())
      )
    )
    .limit(1);
  return rows[0] ?? null;
}

export async function consumeOAuthState(stateHash: string) {
  const db = await requiredDb();
  const rows = await db
    .select()
    .from(oauthStates)
    .where(eq(oauthStates.stateHash, stateHash))
    .limit(1);
  const state = rows[0];
  if (!state || state.consumedAt || state.expiresAt <= new Date()) return null;
  // Atomic compare-and-set: exactly one caller can consume the state.
  const update = await db
    .update(oauthStates)
    .set({ consumedAt: new Date() })
    .where(
      and(
        eq(oauthStates.id, state.id),
        isNull(oauthStates.consumedAt),
        gt(oauthStates.expiresAt, new Date())
      )
    );
  if (update[0].affectedRows !== 1) return null;
  return state;
}

export async function upsertGmailAccount(input: {
  discordUserId: number;
  accountEmail: string;
  label: string;
  encryptedRefreshToken: string;
  encryptedAccessToken: string | null;
  tokenExpiresAt: Date | null;
  grantedScopes: string;
}) {
  const db = await requiredDb();
  return db.transaction(async tx => {
    await tx
      .insert(connectedAccounts)
      .values({ ...input, provider: "gmail", status: "connected" })
      .onDuplicateKeyUpdate({
        set: {
          label: input.label,
          encryptedRefreshToken: input.encryptedRefreshToken,
          encryptedAccessToken: input.encryptedAccessToken,
          tokenExpiresAt: input.tokenExpiresAt,
          grantedScopes: input.grantedScopes,
          status: "connected",
          lastSafeErrorCode: null,
          updatedAt: new Date(),
        },
      });
    const rows = await tx
      .select()
      .from(connectedAccounts)
      .where(
        and(
          eq(connectedAccounts.discordUserId, input.discordUserId),
          eq(connectedAccounts.provider, "gmail"),
          eq(connectedAccounts.accountEmail, input.accountEmail)
        )
      )
      .limit(1);
    return rows[0] ?? null;
  });
}

export async function getGmailAccount(accountId: number) {
  const db = await requiredDb();
  const rows = await db
    .select()
    .from(connectedAccounts)
    .where(
      and(
        eq(connectedAccounts.id, accountId),
        eq(connectedAccounts.provider, "gmail")
      )
    )
    .limit(1);
  return rows[0] ?? null;
}

export async function listActiveGmailAccounts(discordUserId: number) {
  const db = await requiredDb();
  return db
    .select()
    .from(connectedAccounts)
    .where(
      and(
        eq(connectedAccounts.discordUserId, discordUserId),
        eq(connectedAccounts.provider, "gmail"),
        eq(connectedAccounts.status, "connected")
      )
    );
}

/**
 * Disconnect = delete the account row (processed items cascade) + write the
 * audit event, atomically. Returns false when nothing matched the owner.
 * Callers must not write a second audit event for this.
 */
export async function disconnectAccount(
  discordUserId: number,
  accountId: number
): Promise<boolean> {
  const db = await requiredDb();
  return db.transaction(async tx => {
    const result = await tx
      .delete(connectedAccounts)
      .where(
        and(
          eq(connectedAccounts.id, accountId),
          eq(connectedAccounts.discordUserId, discordUserId)
        )
      );
    if (result[0].affectedRows !== 1) return false;
    await tx.insert(auditEvents).values({
      discordUserId,
      eventType: "gmail_disconnected",
      entityType: "connected_account",
      entityId: String(accountId),
    });
    return true;
  });
}

/**
 * Delete-my-data purge: explicitly removes every row the user owns in every
 * table, in one transaction — including audit rows (which would otherwise
 * survive via ON DELETE SET NULL) and processed-item dedup ids. FK cascades
 * are a backstop, not the mechanism. Returns false if no such user.
 */
export async function deleteDiscordUserData(
  discordUserId: string
): Promise<boolean> {
  const db = await requiredDb();
  return db.transaction(async tx => {
    const user = (
      await tx
        .select({ id: discordUsers.id })
        .from(discordUsers)
        .where(eq(discordUsers.discordUserId, discordUserId))
        .limit(1)
    )[0];
    if (!user) return false;
    const accountIds = (
      await tx
        .select({ id: connectedAccounts.id })
        .from(connectedAccounts)
        .where(eq(connectedAccounts.discordUserId, user.id))
    ).map(row => row.id);
    if (accountIds.length > 0) {
      await tx
        .delete(processedSourceItems)
        .where(inArray(processedSourceItems.connectedAccountId, accountIds));
    }
    await tx
      .delete(summaryHistory)
      .where(eq(summaryHistory.discordUserId, user.id));
    await tx.delete(summaryJobs).where(eq(summaryJobs.discordUserId, user.id));
    await tx
      .delete(deliverySchedules)
      .where(eq(deliverySchedules.discordUserId, user.id));
    await tx.delete(oauthStates).where(eq(oauthStates.discordUserId, user.id));
    await tx
      .delete(aiCredentials)
      .where(eq(aiCredentials.discordUserId, user.id));
    await tx
      .delete(connectedAccounts)
      .where(eq(connectedAccounts.discordUserId, user.id));
    await tx.delete(auditEvents).where(eq(auditEvents.discordUserId, user.id));
    await tx.delete(discordUsers).where(eq(discordUsers.id, user.id));
    return true;
  });
}

export async function markAccountNeedsReauthorization(
  accountId: number,
  safeErrorCode: string
) {
  const db = await requiredDb();
  await db
    .update(connectedAccounts)
    .set({
      status: "reauthorization_required",
      lastSafeErrorCode: sanitizeSafeErrorCode(safeErrorCode),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(connectedAccounts.id, accountId),
        eq(connectedAccounts.provider, "gmail")
      )
    );
}

export async function upsertAiCredential(input: {
  discordUserId: number;
  provider: AiProvider;
  encryptedApiKey: string;
  keyFingerprint: string;
}) {
  const db = await requiredDb();
  await db
    .insert(aiCredentials)
    .values({ ...input, lastValidatedAt: new Date(), lastSafeErrorCode: null })
    .onDuplicateKeyUpdate({
      set: {
        encryptedApiKey: input.encryptedApiKey,
        keyFingerprint: input.keyFingerprint,
        lastValidatedAt: new Date(),
        lastSafeErrorCode: null,
        updatedAt: new Date(),
      },
    });
}

export async function setAiSelection(
  discordUserId: number,
  provider: AiProvider,
  model: string
) {
  const db = await requiredDb();
  await db
    .update(discordUsers)
    .set({
      activeAiProvider: provider,
      activeModel: model,
      updatedAt: new Date(),
    })
    .where(eq(discordUsers.id, discordUserId));
}

export async function getActiveAiCredential(discordUserId: number) {
  const db = await requiredDb();
  const user = (
    await db
      .select()
      .from(discordUsers)
      .where(eq(discordUsers.id, discordUserId))
      .limit(1)
  )[0];
  if (!user?.activeAiProvider || !user.activeModel) return null;
  const credential = (
    await db
      .select()
      .from(aiCredentials)
      .where(
        and(
          eq(aiCredentials.discordUserId, discordUserId),
          eq(aiCredentials.provider, user.activeAiProvider)
        )
      )
      .limit(1)
  )[0];
  return credential
    ? {
        provider: user.activeAiProvider,
        model: user.activeModel,
        encryptedApiKey: credential.encryptedApiKey,
      }
    : null;
}

/* ------------------------------------------------------------------ */
/* Schedules                                                           */
/* ------------------------------------------------------------------ */

export async function upsertSchedulePreference(
  discordUserId: number,
  localTime: string,
  timezone: string
) {
  const db = await requiredDb();
  return db.transaction(async tx => {
    await tx
      .insert(deliverySchedules)
      .values({ discordUserId, localTime, timezone, status: "active" })
      .onDuplicateKeyUpdate({
        set: {
          localTime,
          timezone,
          status: "active",
          lastSafeErrorCode: null,
          updatedAt: new Date(),
        },
      });
    const rows = await tx
      .select()
      .from(deliverySchedules)
      .where(eq(deliverySchedules.discordUserId, discordUserId))
      .limit(1);
    return rows[0] ?? null;
  });
}

export async function getScheduleByDiscordUserId(discordUserId: number) {
  const db = await requiredDb();
  const rows = await db
    .select()
    .from(deliverySchedules)
    .where(eq(deliverySchedules.discordUserId, discordUserId))
    .limit(1);
  return rows[0] ?? null;
}

/* ------------------------------------------------------------------ */
/* Summary jobs: fenced claim + transactional completion               */
/* ------------------------------------------------------------------ */

export async function createOrGetSummaryJob(
  scheduleId: number,
  discordUserId: number,
  deliveryDate: string,
  idempotencyKey: string
) {
  const db = await requiredDb();
  return db.transaction(async tx => {
    await tx
      .insert(summaryJobs)
      .values({ scheduleId, discordUserId, deliveryDate, idempotencyKey })
      .onDuplicateKeyUpdate({ set: { updatedAt: new Date() } });
    const rows = await tx
      .select()
      .from(summaryJobs)
      .where(eq(summaryJobs.idempotencyKey, idempotencyKey))
      .limit(1);
    const job = rows[0] ?? null;
    // An idempotency key must never resolve to another user's/schedule's job.
    if (
      job &&
      (job.scheduleId !== scheduleId || job.discordUserId !== discordUserId)
    ) {
      throw new Error("summary_job_owner_mismatch");
    }
    return job;
  });
}

/**
 * Atomically claim a job under a fresh lease token. Returns the token the
 * caller must present to complete/fail the job, or null if the job is not
 * claimable (already claimed under a live lease, delivered, or attempt cap
 * reached). A claimed job becomes reclaimable only once its lease is stale
 * (SUMMARY_JOB_LEASE_MS), which exceeds the worst-case job runtime.
 */
export async function claimSummaryJob(jobId: number): Promise<string | null> {
  const db = await requiredDb();
  const now = new Date();
  const staleClaimBefore = new Date(now.getTime() - SUMMARY_JOB_LEASE_MS);
  const claimToken = randomUUID();
  const result = await db
    .update(summaryJobs)
    .set({
      status: "claimed",
      claimedAt: now,
      claimToken,
      attemptCount: sql`${summaryJobs.attemptCount} + 1`,
      updatedAt: now,
    })
    .where(
      and(
        eq(summaryJobs.id, jobId),
        lt(summaryJobs.attemptCount, MAX_SUMMARY_JOB_ATTEMPTS),
        or(
          eq(summaryJobs.status, "pending"),
          eq(summaryJobs.status, "failed"),
          and(
            eq(summaryJobs.status, "claimed"),
            lt(summaryJobs.claimedAt, staleClaimBefore)
          )
        )
      )
    );
  return result[0].affectedRows === 1 ? claimToken : null;
}

export async function getProcessedExternalIds(accountIds: number[]) {
  if (accountIds.length === 0) return new Map<number, Set<string>>();
  const db = await requiredDb();
  const rows = await db
    .select({
      connectedAccountId: processedSourceItems.connectedAccountId,
      externalId: processedSourceItems.externalId,
    })
    .from(processedSourceItems)
    .where(inArray(processedSourceItems.connectedAccountId, accountIds));
  return rows.reduce((map, row) => {
    const current = map.get(row.connectedAccountId) ?? new Set<string>();
    current.add(row.externalId);
    map.set(row.connectedAccountId, current);
    return map;
  }, new Map<number, Set<string>>());
}

export async function recordProcessedItems(
  accountId: number,
  externalIds: string[],
  jobId: number
) {
  if (externalIds.length === 0) return;
  const db = await requiredDb();
  await db
    .insert(processedSourceItems)
    .values(
      externalIds.map(externalId => ({
        connectedAccountId: accountId,
        externalId,
        latestSummaryJobId: jobId,
      }))
    )
    .onDuplicateKeyUpdate({ set: { latestSummaryJobId: jobId } });
}

export type CompleteSummaryJobInput = {
  jobId: number;
  discordUserId: number;
  headline: string;
  overview: string;
  itemCount: number;
  noImportantMail: boolean;
  discordMessageId?: string;
  /** Lease token from claimSummaryJob; completion is fenced to the claimer. */
  claimToken?: string;
  /** Dedup ids to record in the same transaction as the history row. */
  processedByAccount?: Array<{ accountId: number; externalIds: string[] }>;
};

/**
 * Transactional completion: fence-check + mark delivered, write the history
 * row (upsert on the job's unique key), and record processed dedup ids —
 * all or nothing. If the lease was lost (another runner reclaimed and/or
 * delivered), the fence matches 0 rows, everything rolls back, and
 * "summary_job_claim_lost" is thrown instead of double-recording.
 */
export async function completeSummaryJob(
  input: CompleteSummaryJobInput
): Promise<void> {
  const db = await requiredDb();
  const now = new Date();
  await db.transaction(async tx => {
    const fence = input.claimToken
      ? and(
          eq(summaryJobs.id, input.jobId),
          eq(summaryJobs.status, "claimed"),
          eq(summaryJobs.claimToken, input.claimToken)
        )
      : and(eq(summaryJobs.id, input.jobId), eq(summaryJobs.status, "claimed"));
    const result = await tx
      .update(summaryJobs)
      .set({
        status: "delivered",
        deliveredAt: now,
        completedAt: now,
        claimToken: null,
        updatedAt: now,
      })
      .where(fence);
    if (result[0].affectedRows !== 1) throw new Error("summary_job_claim_lost");

    await tx
      .insert(summaryHistory)
      .values({
        summaryJobId: input.jobId,
        discordUserId: input.discordUserId,
        headline: input.headline,
        overview: input.overview,
        itemCount: input.itemCount,
        noImportantMail: input.noImportantMail,
        discordMessageId: input.discordMessageId,
        deliveredAt: now,
      })
      .onDuplicateKeyUpdate({
        set: {
          headline: input.headline,
          overview: input.overview,
          itemCount: input.itemCount,
          noImportantMail: input.noImportantMail,
          discordMessageId: input.discordMessageId,
          deliveredAt: now,
        },
      });

    for (const { accountId, externalIds } of input.processedByAccount ?? []) {
      if (externalIds.length === 0) continue;
      await tx
        .insert(processedSourceItems)
        .values(
          externalIds.map(externalId => ({
            connectedAccountId: accountId,
            externalId,
            latestSummaryJobId: input.jobId,
          }))
        )
        .onDuplicateKeyUpdate({ set: { latestSummaryJobId: input.jobId } });
    }
  });
}

/** Back-compat wrapper; prefer completeSummaryJob with claimToken + processed ids. */
export async function saveSummaryHistory(input: {
  jobId: number;
  discordUserId: number;
  headline: string;
  overview: string;
  itemCount: number;
  noImportantMail: boolean;
  discordMessageId?: string;
  claimToken?: string;
}) {
  await completeSummaryJob(input);
}

export async function recordSummaryFeedback(
  discordUserId: string,
  messageId: string,
  feedback: "up" | "down"
) {
  const db = await requiredDb();
  const user = await getDiscordUser(discordUserId);
  if (!user) return false;
  const result = await db
    .update(summaryHistory)
    .set({ feedback })
    .where(
      and(
        eq(summaryHistory.discordUserId, user.id),
        eq(summaryHistory.discordMessageId, messageId)
      )
    );
  return result[0].affectedRows === 1;
}

/**
 * Mark a claimed job failed, fenced to the claimer when a token is given.
 * A late failure can never flip a delivered job (or another runner's live
 * claim, when fenced) back to failed. Returns whether the row changed.
 */
export async function failSummaryJob(
  jobId: number,
  safeErrorCode: string,
  claimToken?: string
): Promise<boolean> {
  const db = await requiredDb();
  const fence = claimToken
    ? and(
        eq(summaryJobs.id, jobId),
        eq(summaryJobs.status, "claimed"),
        eq(summaryJobs.claimToken, claimToken)
      )
    : and(eq(summaryJobs.id, jobId), eq(summaryJobs.status, "claimed"));
  const result = await db
    .update(summaryJobs)
    .set({
      status: "failed",
      lastSafeErrorCode: sanitizeSafeErrorCode(safeErrorCode),
      completedAt: new Date(),
      claimToken: null,
      updatedAt: new Date(),
    })
    .where(fence);
  return result[0].affectedRows === 1;
}

/* ------------------------------------------------------------------ */
/* Audit + retention purge                                             */
/* ------------------------------------------------------------------ */

export async function recordAuditEvent(input: {
  discordUserId?: number;
  eventType: string;
  entityType: string;
  entityId?: string;
  safeDetail?: string;
}) {
  const db = await requiredDb();
  await db.insert(auditEvents).values({
    discordUserId: input.discordUserId,
    eventType: sanitizeAuditToken(input.eventType, "unknown_event"),
    entityType: sanitizeAuditToken(input.entityType, "unknown_entity"),
    entityId: sanitizeEntityId(input.entityId),
    safeDetail: sanitizeAuditDetail(input.safeDetail),
  });
}

export type PurgeResult = {
  summaryTextScrubbed: number;
  auditEventsDeleted: number;
  deliveryJobsDeleted: number;
  processedItemsDeleted: number;
  oauthStatesDeleted: number;
};

/**
 * Retention purge, one transaction:
 * - summary headline/overview text older than 30 days -> NULL (row kept
 *   for counts/feedback until its job ages out);
 * - audit rows older than 30 days -> deleted;
 * - terminal delivery jobs older than 90 days -> deleted (history cascades);
 * - processed dedup ids older than 90 days -> deleted;
 * - OAuth states expired more than 1 day ago -> deleted.
 * Called daily (throttled) from the scheduler tick.
 */
export async function purgeExpiredData(
  now: Date = new Date()
): Promise<PurgeResult> {
  const db = await requiredDb();
  const cutoffs = purgeCutoffs(now);
  return db.transaction(async tx => {
    const scrubbed = await tx
      .update(summaryHistory)
      .set({ headline: null, overview: null })
      .where(
        and(
          lt(summaryHistory.createdAt, cutoffs.summaryTextBefore),
          or(
            isNotNull(summaryHistory.headline),
            isNotNull(summaryHistory.overview)
          )
        )
      );
    const audit = await tx
      .delete(auditEvents)
      .where(lt(auditEvents.createdAt, cutoffs.auditBefore));
    const jobs = await tx
      .delete(summaryJobs)
      .where(
        and(
          lt(summaryJobs.createdAt, cutoffs.deliveryJobsBefore),
          inArray(summaryJobs.status, ["delivered", "failed"])
        )
      );
    const processed = await tx
      .delete(processedSourceItems)
      .where(
        lt(processedSourceItems.firstProcessedAt, cutoffs.processedItemsBefore)
      );
    const states = await tx
      .delete(oauthStates)
      .where(lt(oauthStates.expiresAt, cutoffs.oauthStatesExpiredBefore));
    return {
      summaryTextScrubbed: scrubbed[0].affectedRows,
      auditEventsDeleted: audit[0].affectedRows,
      deliveryJobsDeleted: jobs[0].affectedRows,
      processedItemsDeleted: processed[0].affectedRows,
      oauthStatesDeleted: states[0].affectedRows,
    };
  });
}
