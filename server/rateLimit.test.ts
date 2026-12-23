import { describe, expect, it, vi } from "vitest";
import { createCachedPing, createFixedWindowLimiter } from "./rateLimit";

describe("createFixedWindowLimiter", () => {
  it("allows up to max per key per window, then blocks until reset", () => {
    const limiter = createFixedWindowLimiter(60_000);
    const t0 = 1_000_000;
    expect(limiter.allow("ip:1.2.3.4", 3, t0)).toBe(true);
    expect(limiter.allow("ip:1.2.3.4", 3, t0 + 1)).toBe(true);
    expect(limiter.allow("ip:1.2.3.4", 3, t0 + 2)).toBe(true);
    expect(limiter.allow("ip:1.2.3.4", 3, t0 + 3)).toBe(false);
    // A different key has its own bucket.
    expect(limiter.allow("ip:5.6.7.8", 3, t0 + 3)).toBe(true);
    // Next window resets.
    expect(limiter.allow("ip:1.2.3.4", 3, t0 + 60_000)).toBe(true);
  });

  it("supports the Discord global cap: one shared key, high max", () => {
    // index.ts routes /api/discord/interactions to this single bucket
    // (Discord egress IPs are shared by all users) instead of per-IP.
    const limiter = createFixedWindowLimiter(60_000);
    const t0 = 2_000_000;
    for (let i = 0; i < 3_000; i += 1) {
      expect(limiter.allow("discord:global", 3_000, t0)).toBe(true);
    }
    expect(limiter.allow("discord:global", 3_000, t0)).toBe(false);
    // Per-IP API traffic is unaffected by the Discord bucket filling.
    expect(limiter.allow("ip:1.2.3.4", 300, t0)).toBe(true);
  });
});

describe("createCachedPing", () => {
  it("caches the result for the TTL and dedupes concurrent callers", async () => {
    let now = 0;
    const ping = vi.fn().mockResolvedValue(true);
    const cached = createCachedPing(5_000, ping, () => now);

    const [a, b] = await Promise.all([cached(), cached()]);
    expect(a).toBe(true);
    expect(b).toBe(true);
    expect(ping).toHaveBeenCalledTimes(1);

    now = 4_999;
    await expect(cached()).resolves.toBe(true);
    expect(ping).toHaveBeenCalledTimes(1);

    now = 5_000;
    await expect(cached()).resolves.toBe(true);
    expect(ping).toHaveBeenCalledTimes(2);
  });

  it("a throwing ping counts as down and is cached the same way", async () => {
    let now = 0;
    const ping = vi
      .fn()
      .mockRejectedValueOnce(new Error("db_ping_timeout"))
      .mockResolvedValue(true);
    const cached = createCachedPing(5_000, ping, () => now);

    await expect(cached()).resolves.toBe(false);
    now = 1_000;
    await expect(cached()).resolves.toBe(false);
    expect(ping).toHaveBeenCalledTimes(1);
    now = 5_001;
    await expect(cached()).resolves.toBe(true);
    expect(ping).toHaveBeenCalledTimes(2);
  });
});
