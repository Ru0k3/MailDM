import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  runDigestForSchedule: vi.fn(),
  purgeExpiredData: vi.fn(),
  shouldRunPurge: vi.fn(),
}));

vi.mock("./db", () => ({ getDb: mocks.getDb }));
vi.mock("./maildmDb", () => ({
  purgeExpiredData: mocks.purgeExpiredData,
  shouldRunPurge: mocks.shouldRunPurge,
}));
vi.mock("./gmailOAuth", () => ({ revokeExpiredPendingGrants: vi.fn(async () => 0) }));
vi.mock("./maildmWorkflow", () => ({
  runDigestForSchedule: mocks.runDigestForSchedule,
  deliveryDateString: (date: Date, timezone: string) =>
    new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(date),
}));

import { nextLocalOccurrence, startScheduler } from "./scheduler";

type Schedule = {
  id: number;
  discordUserId: number;
  localTime: string;
  timezone: string;
  status: string;
};

let schedules: Schedule[] = [];
let stop: (() => void) | undefined;

// 2026-08-28T02:35:00Z is 08:05 in Asia/Kolkata.
const BOOT = new Date("2026-08-28T02:35:00.000Z");
let nextId = 1000;
const schedule = (over: Partial<Schedule> = {}): Schedule => ({
  id: nextId++,
  discordUserId: 42,
  localTime: "08:00",
  timezone: "Asia/Kolkata",
  status: "active",
  ...over,
});

function fakeDb() {
  return {
    select: () => ({
      from: () => ({
        where: () => Promise.resolve(schedules),
      }),
    }),
  };
}

/** Start the scheduler and run its first (5s) tick to completion. */
async function bootAndTick() {
  stop = startScheduler();
  await vi.advanceTimersByTimeAsync(5_000);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(BOOT);
  schedules = [];
  mocks.getDb.mockReset().mockResolvedValue(fakeDb());
  mocks.runDigestForSchedule
    .mockReset()
    .mockResolvedValue({ status: "delivered" });
  mocks.purgeExpiredData.mockReset().mockResolvedValue({});
  mocks.shouldRunPurge.mockReset().mockReturnValue(false);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  stop?.();
  stop = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("nextLocalOccurrence (coverage edges)", () => {
  it("rolls to the next day when today's time has just passed", () => {
    // 08:00 IST == 02:30Z; asking at 02:30Z must not return "now".
    const next = nextLocalOccurrence(
      "Asia/Kolkata",
      "08:00",
      new Date("2026-08-28T02:30:00Z")
    );
    expect(next.toISOString()).toBe("2026-08-29T02:30:00.000Z");
  });

  it("handles negative offsets and midnight", () => {
    const next = nextLocalOccurrence(
      "America/New_York",
      "00:00",
      new Date("2026-08-28T03:00:00Z")
    );
    // 03:00Z is 23:00 EDT the previous evening; next local midnight is 04:00Z.
    expect(next.toISOString()).toBe("2026-08-28T04:00:00.000Z");
  });

  it("rejects malformed local times and unknown timezones", () => {
    expect(() => nextLocalOccurrence("Asia/Kolkata", "8:00")).toThrow(
      "invalid schedule time"
    );
    expect(() => nextLocalOccurrence("Asia/Kolkata", "24:00")).toThrow(
      "invalid schedule time"
    );
    expect(() => nextLocalOccurrence("Asia/Kolkata", "08:60")).toThrow(
      "invalid schedule time"
    );
    expect(() => nextLocalOccurrence("Not/AZone", "08:00")).toThrow();
  });
});

describe("scheduler tick", () => {
  it("does nothing when the database is unavailable", async () => {
    mocks.getDb.mockResolvedValue(null);
    schedules = [schedule()];
    await bootAndTick();
    expect(mocks.runDigestForSchedule).not.toHaveBeenCalled();
  });

  it("fires a due schedule once and does not re-fire after delivery", async () => {
    const due = schedule();
    schedules = [due];
    await bootAndTick();
    expect(mocks.runDigestForSchedule).toHaveBeenCalledTimes(1);
    expect(mocks.runDigestForSchedule).toHaveBeenCalledWith({
      scheduleId: due.id,
      discordUserId: 42,
      localDate: "2026-08-28",
    });
    // Several more minute ticks: terminal result means no re-check.
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(mocks.runDigestForSchedule).toHaveBeenCalledTimes(1);
  });

  it("skips schedules that are not yet due or past the catch-up window", async () => {
    schedules = [
      schedule({ localTime: "09:00" }), // 55 min in the future
      schedule({ localTime: "05:00" }), // 185 min late, window is 120
      schedule({ localTime: "23:59", timezone: "UTC" }),
    ];
    await bootAndTick();
    expect(mocks.runDigestForSchedule).not.toHaveBeenCalled();
  });

  it("fires inside the catch-up window after a late boot", async () => {
    schedules = [schedule({ localTime: "06:30" })]; // 95 min late, inside 120
    await bootAndTick();
    expect(mocks.runDigestForSchedule).toHaveBeenCalledTimes(1);
  });

  it("treats already_delivered / already_claimed / reauthorization as terminal", async () => {
    for (const status of [
      "already_delivered",
      "already_claimed",
      "reauthorization_required",
    ]) {
      mocks.runDigestForSchedule.mockResolvedValue({ status });
      schedules = [schedule()];
      await bootAndTick();
      stop?.();
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(mocks.runDigestForSchedule).toHaveBeenCalledTimes(3);
  });

  it("bounds retries of a failing digest by spacing and daily cap", async () => {
    mocks.runDigestForSchedule.mockRejectedValue(
      new Error("gmail_fetch_failed boom")
    );
    schedules = [schedule()];
    await bootAndTick();
    expect(mocks.runDigestForSchedule).toHaveBeenCalledTimes(1);
    // 9 more minutes of ticks: retry spacing (10 min) not yet met.
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    expect(mocks.runDigestForSchedule).toHaveBeenCalledTimes(1);
    // Run half a day of ticks; attempts must stop at the cap of 6 and the
    // schedule leaves the catch-up window anyway.
    await vi.advanceTimersByTimeAsync(12 * 60 * 60_000);
    expect(mocks.runDigestForSchedule.mock.calls.length).toBeLessThanOrEqual(6);
    expect(mocks.runDigestForSchedule.mock.calls.length).toBeGreaterThan(1);
  });

  it("one bad schedule does not block the others", async () => {
    const good = schedule();
    schedules = [
      schedule({ timezone: "Not/AZone" }),
      schedule({ localTime: "bogus" }),
      good,
    ];
    await bootAndTick();
    expect(mocks.runDigestForSchedule).toHaveBeenCalledTimes(1);
    expect(mocks.runDigestForSchedule).toHaveBeenCalledWith(
      expect.objectContaining({ scheduleId: good.id })
    );
  });

  it("contains a tick-level database failure", async () => {
    mocks.getDb.mockRejectedValue(new Error("connection refused with secrets"));
    schedules = [schedule()];
    await expect(bootAndTick()).resolves.toBeUndefined();
    expect(mocks.runDigestForSchedule).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalled();
    const logged = (console.warn as ReturnType<typeof vi.fn>).mock.calls
      .flat()
      .join(" ");
    expect(logged).not.toContain("secrets");
  });

  it("runs the retention purge when due and contains its failure", async () => {
    mocks.shouldRunPurge.mockReturnValue(true);
    mocks.purgeExpiredData.mockRejectedValue(new Error("purge exploded"));
    schedules = [schedule()];
    await bootAndTick();
    expect(mocks.purgeExpiredData).toHaveBeenCalledTimes(1);
    // Delivery still happens despite the purge failure.
    expect(mocks.runDigestForSchedule).toHaveBeenCalledTimes(1);
  });

  it("UTC-behind timezone: ledger entry survives ticks where local date < UTC date", async () => {
    // 2026-08-28T02:05Z is 2026-08-27 22:05 in America/New_York. The
    // ledger key carries local date 2026-08-27 while the UTC date is
    // already 2026-08-28; pruning against the UTC date (the old bug)
    // deleted the entry every tick, resetting retry spacing and the
    // daily cap so a failing digest retried every minute.
    vi.setSystemTime(new Date("2026-08-28T02:05:00.000Z"));
    mocks.runDigestForSchedule.mockRejectedValue(
      new Error("gmail_fetch_failed boom")
    );
    schedules = [
      schedule({ localTime: "22:00", timezone: "America/New_York" }),
    ];
    await bootAndTick();
    expect(mocks.runDigestForSchedule).toHaveBeenCalledTimes(1);
    expect(mocks.runDigestForSchedule).toHaveBeenCalledWith(
      expect.objectContaining({ localDate: "2026-08-27" })
    );
    // 9 minute-ticks inside the 10-minute retry spacing: no retry. With
    // the prune bug each tick wiped the ledger and retried immediately.
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    expect(mocks.runDigestForSchedule).toHaveBeenCalledTimes(1);
    // After the spacing, exactly one retry.
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(mocks.runDigestForSchedule).toHaveBeenCalledTimes(2);
  });

  it("runs due digests with bounded concurrency (max 4 in flight)", async () => {
    schedules = Array.from({ length: 8 }, () => schedule());
    let inFlight = 0;
    let maxInFlight = 0;
    const resolvers: Array<() => void> = [];
    mocks.runDigestForSchedule.mockImplementation(
      () =>
        new Promise(resolve => {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          resolvers.push(() => {
            inFlight -= 1;
            resolve({ status: "delivered" });
          });
        })
    );
    stop = startScheduler();
    await vi.advanceTimersByTimeAsync(5_000);
    // First wave fills the pool but does not exceed it.
    expect(mocks.runDigestForSchedule).toHaveBeenCalledTimes(4);
    expect(maxInFlight).toBe(4);
    // Drain wave by wave until all 8 have run.
    while (resolvers.length > 0) {
      for (const release of resolvers.splice(0)) release();
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(mocks.runDigestForSchedule).toHaveBeenCalledTimes(8);
    expect(maxInFlight).toBe(4);
  });

  it("stop() prevents further ticks", async () => {
    schedules = [schedule({ localTime: "09:00" })];
    stop = startScheduler();
    stop();
    stop = undefined;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(mocks.getDb).not.toHaveBeenCalled();
  });
});
