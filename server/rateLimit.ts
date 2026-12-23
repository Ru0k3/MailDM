/**
 * Small in-memory guards for server/index.ts, kept in their own module so
 * they are unit-testable (index.ts validates env, binds a port, and starts
 * the scheduler on import). Per-process on purpose: MailDM runs as one
 * always-on instance; these bound abuse and DB load, they are not a
 * distributed quota system.
 */

export type FixedWindowLimiter = {
  /** Record one hit for `key`; true when it is within `max` for the window. */
  allow: (key: string, max: number, now?: number) => boolean;
};

/** Fixed-window counter per key, with opportunistic pruning of stale keys. */
export function createFixedWindowLimiter(windowMs: number): FixedWindowLimiter {
  const buckets = new Map<string, { windowStart: number; count: number }>();
  return {
    allow(key, max, now = Date.now()) {
      let bucket = buckets.get(key);
      if (!bucket || now - bucket.windowStart >= windowMs) {
        bucket = { windowStart: now, count: 0 };
        buckets.set(key, bucket);
      }
      bucket.count += 1;
      // Opportunistic prune so the map cannot grow without bound.
      if (buckets.size > 10_000) {
        for (const [entryKey, entry] of buckets) {
          if (now - entry.windowStart >= windowMs) buckets.delete(entryKey);
        }
      }
      return bucket.count <= max;
    },
  };
}

export type CachedPing = () => Promise<boolean>;

/**
 * Cache a boolean health ping for `ttlMs` and dedupe concurrent callers
 * onto one in-flight ping, so a health-check flood (or a load balancer
 * polling every second) cannot turn into a database query flood. A ping
 * that throws counts as down and is cached the same way.
 */
export function createCachedPing(
  ttlMs: number,
  ping: () => Promise<boolean>,
  now: () => number = Date.now
): CachedPing {
  let cached: { at: number; up: boolean } | null = null;
  let inFlight: Promise<boolean> | null = null;
  return () => {
    if (cached && now() - cached.at < ttlMs) return Promise.resolve(cached.up);
    if (!inFlight) {
      inFlight = (async () => {
        let up: boolean;
        try {
          up = await ping();
        } catch {
          up = false;
        }
        cached = { at: now(), up };
        inFlight = null;
        return up;
      })();
    }
    return inFlight;
  };
}
