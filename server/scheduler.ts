import { eq } from "drizzle-orm";
import { deliverySchedules } from "../drizzle/schema";
import { getDb } from "./db";
import { revokeExpiredPendingGrants } from "./gmailOAuth";
import { purgeExpiredData, shouldRunPurge } from "./maildmDb";
import { deliveryDateString, runDigestForSchedule } from "./maildmWorkflow";

/**
 * In-process daily-digest scheduler (replaces the old external cron callback).
 *
 * Every 60s it scans active delivery_schedules and fires the digest for any
 * user whose local delivery time has arrived. Double-fire safety is not this
 * module's job: runDigestForSchedule claims the per-day summary job
 * atomically (createOrGetSummaryJob + claimSummaryJob), so a restart, an
 * overlapping tick, or even a second instance cannot deliver twice.
 *
 * A schedule is "due" from its local time until CATCH_UP_MINUTES after it, so
 * a deploy/restart across the delivery minute still delivers that day. The
 * in-memory attempt ledger bounds retries of a failing digest (the workflow
 * leaves failed jobs re-claimable) to MAX_ATTEMPTS_PER_DAY spaced by
 * RETRY_SPACING_MS, and stops re-checking schedules that already delivered.
 * The ledger is per-process on purpose: after a restart the workflow's claim
 * is the source of truth, and at most one extra attempt can slip through.
 *
 * Requires an always-on host; a sleeping/serverless host will miss ticks.
 */
const TICK_MS = 60_000;
const CATCH_UP_MINUTES = 120;
const MAX_ATTEMPTS_PER_DAY = 6;
const RETRY_SPACING_MS = 10 * 60_000;
/** Digests run in parallel up to this bound, so one slow user (Gmail + AI
 * calls) cannot starve every later schedule in the same tick, while a tick
 * still cannot stampede the DB/provider quotas with unbounded fan-out. */
const MAX_CONCURRENT_DIGESTS = 4;

function parseLocalTime(localTime: string) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(localTime);
  if (!match) throw new Error("invalid schedule time");
  return { hour: Number(match[1]), minute: Number(match[2]) };
}

/** Next UTC instant at which `localTime` occurs in `timezone` (for display/tests). */
export function nextLocalOccurrence(
  timezone: string,
  localTime: string,
  from = new Date()
) {
  const { hour, minute } = parseLocalTime(localTime);
  const start = new Date(from.getTime() + 60_000);
  start.setUTCSeconds(0, 0);
  for (let offset = 0; offset < 48 * 60; offset += 1) {
    const candidate = new Date(start.getTime() + offset * 60_000);
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: timezone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(candidate);
    const values = Object.fromEntries(
      parts
        .filter(part => part.type !== "literal")
        .map(part => [part.type, Number(part.value)])
    );
    if (values.hour === hour && values.minute === minute) return candidate;
  }
  throw new Error("Could not calculate the next local schedule occurrence");
}

/** Minutes since local midnight in `timezone` at instant `now`. */
function localMinutesOfDay(timezone: string, now: Date): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const values = Object.fromEntries(
    parts
      .filter(part => part.type !== "literal")
      .map(part => [part.type, Number(part.value)])
  );
  return values.hour * 60 + values.minute;
}

/**
 * One ledger entry per (schedule, local date). `localDate` is the date in
 * the schedule's own timezone, stored on the entry: pruning must compare
 * against that, never against the UTC date. For a UTC-behind timezone
 * (e.g. America/New_York in the evening) the local date is still yesterday
 * in UTC terms, so a UTC-date prune deleted the live entry every tick and
 * reset the retry count/spacing — unbounded retries for those users.
 */
type Attempt = {
  count: number;
  lastAt: number;
  done: boolean;
  localDate: string;
};
const attempts = new Map<string, Attempt>();

/**
 * Drop entries that are stale for every timezone. A local date is at most
 * one day behind the UTC date (UTC-12) and at most one day ahead (UTC+14),
 * so an entry whose localDate is before (UTC date - 1 day) can never be
 * "today" anywhere again; anything newer is kept, however the UTC date
 * compares to it.
 */
function pruneAttempts(now: Date): void {
  const cutoff = new Date(now.getTime() - 24 * 60 * 60_000)
    .toISOString()
    .slice(0, 10);
  for (const [key, attempt] of attempts) {
    if (attempt.localDate < cutoff) attempts.delete(key);
  }
}
let tickRunning = false;
let lastPurgeAtMs: number | null = null;

async function tick(now = new Date()): Promise<void> {
  if (tickRunning) return;
  tickRunning = true;
  try {
    const db = await getDb();
    if (!db) return;

    // Retention purge, throttled to once a day (first tick after boot runs
    // it). A purge failure must not block digest delivery.
    if (shouldRunPurge(lastPurgeAtMs, now.getTime())) {
      lastPurgeAtMs = now.getTime();
      try {
        await revokeExpiredPendingGrants().catch(() => 0);
        await purgeExpiredData(now);
      } catch (error) {
        const safeCode =
          error instanceof Error
            ? error.message.split(" ")[0].slice(0, 80)
            : "purge_failed";
        console.warn(`[Scheduler] Retention purge failed: ${safeCode}`);
      }
    }

    const schedules = await db
      .select()
      .from(deliverySchedules)
      .where(eq(deliverySchedules.status, "active"));

    const processSchedule = async (
      schedule: (typeof schedules)[number]
    ): Promise<void> => {
      try {
        const { hour, minute } = parseLocalTime(schedule.localTime);
        const minutesLate =
          localMinutesOfDay(schedule.timezone, now) - (hour * 60 + minute);
        if (minutesLate < 0 || minutesLate > CATCH_UP_MINUTES) return;

        const localDate = deliveryDateString(now, schedule.timezone);
        const key = `${schedule.id}:${localDate}`;
        const attempt = attempts.get(key) ?? {
          count: 0,
          lastAt: 0,
          done: false,
          localDate,
        };
        if (attempt.done || attempt.count >= MAX_ATTEMPTS_PER_DAY) return;
        if (
          attempt.count > 0 &&
          now.getTime() - attempt.lastAt < RETRY_SPACING_MS
        )
          return;

        // Claim the attempt synchronously, before any await, so parallel
        // workers in this tick cannot double-count the same schedule.
        attempt.count += 1;
        attempt.lastAt = now.getTime();
        attempts.set(key, attempt);

        const result = await runDigestForSchedule({
          scheduleId: schedule.id,
          discordUserId: schedule.discordUserId,
          localDate,
        });
        // Terminal for today: delivered now, earlier, or claimed by another
        // run/instance. Anything else may be retried within the bounds above.
        if (
          result.status === "delivered" ||
          result.status === "already_delivered" ||
          result.status === "already_claimed" ||
          result.status === "reauthorization_required" ||
          result.status === "failed_permanent" ||
          result.status === "attempts_exhausted"
        ) {
          attempt.done = true;
        }
      } catch (error) {
        // One user's bad timezone/schedule must not block everyone else.
        const safeCode =
          error instanceof Error
            ? error.message.split(" ")[0].slice(0, 80)
            : "digest_failed";
        console.warn(
          `[Scheduler] Schedule ${schedule.id} attempt failed: ${safeCode}`
        );
      }
    };

    // Bounded concurrency: a fixed pool of workers pulls schedules off a
    // shared cursor, so at most MAX_CONCURRENT_DIGESTS digests are in
    // flight at once regardless of how many users are due.
    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (cursor < schedules.length) {
        const schedule = schedules[cursor];
        cursor += 1;
        await processSchedule(schedule);
      }
    };
    await Promise.all(
      Array.from(
        { length: Math.min(MAX_CONCURRENT_DIGESTS, schedules.length) },
        () => worker()
      )
    );

    // Prune ledger entries from previous local days so the map cannot grow
    // forever (see pruneAttempts for why this is not a UTC-date compare).
    pruneAttempts(now);
  } catch (error) {
    const safeCode =
      error instanceof Error
        ? error.message.split(" ")[0].slice(0, 80)
        : "unknown";
    console.warn(`[Scheduler] Tick failed: ${safeCode}`);
  } finally {
    tickRunning = false;
  }
}

/** Start the 60s tick. Returns a stop function for graceful shutdown. */
export function startScheduler(): () => void {
  const timer = setInterval(() => void tick(), TICK_MS);
  timer.unref();
  // First tick shortly after boot so a restart inside the catch-up window
  // delivers without waiting a full minute.
  const first = setTimeout(() => void tick(), 5_000);
  first.unref();
  return () => {
    clearInterval(timer);
    clearTimeout(first);
  };
}
