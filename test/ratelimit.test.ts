// Tests for the in-memory rate limiter, using a fake clock: the limit, Retry-After
// timing, the sliding window opening again, independent keys, and memory sweeping.
import { describe, expect, it } from "vitest";
import { MemoryRateLimiter } from "../src/core/ratelimit";

function limiter(max = 3, windowMs = 1000) {
  let time = 10_000;
  const rl = new MemoryRateLimiter({ max, windowMs, now: () => time });
  return { rl, advance: (ms: number) => (time += ms) };
}

describe("MemoryRateLimiter", () => {
  it("allows up to max requests, then refuses with the time until a slot frees up", async () => {
    const { rl, advance } = limiter(3, 1000);
    expect(await rl.check("ip")).toEqual({ allowed: true, remaining: 2, retryAfterMs: 0 });
    advance(100);
    await rl.check("ip");
    advance(100);
    expect(await rl.check("ip")).toEqual({ allowed: true, remaining: 0, retryAfterMs: 0 });
    advance(100);
    // The first request (300 ms ago) leaves the window in 700 ms.
    expect(await rl.check("ip")).toEqual({ allowed: false, remaining: 0, retryAfterMs: 700 });
  });

  it("opens again after the window, one slot at a time (sliding, not a fixed reset)", async () => {
    const { rl, advance } = limiter(2, 1000);
    await rl.check("ip"); // t = 0
    advance(500);
    await rl.check("ip"); // t = 500
    expect((await rl.check("ip")).allowed).toBe(false);

    advance(501); // t = 1001: only the first request has expired
    expect((await rl.check("ip")).allowed).toBe(true);
    expect((await rl.check("ip")).allowed).toBe(false);

    advance(1000); // everything has expired
    expect(await rl.check("ip")).toEqual({ allowed: true, remaining: 1, retryAfterMs: 0 });
  });

  it("does not count refused requests against the visitor", async () => {
    const { rl, advance } = limiter(1, 1000);
    await rl.check("ip");
    for (let i = 0; i < 5; i++) expect((await rl.check("ip")).allowed).toBe(false);
    advance(1001);
    expect((await rl.check("ip")).allowed).toBe(true);
  });

  it("keeps each key separate", async () => {
    const { rl } = limiter(1, 1000);
    expect((await rl.check("1.1.1.1")).allowed).toBe(true);
    expect((await rl.check("2.2.2.2")).allowed).toBe(true);
    expect((await rl.check("1.1.1.1")).allowed).toBe(false);
  });

  it("forgets visitors who went quiet, but keeps active ones", async () => {
    const { rl, advance } = limiter(1000, 1000);
    for (let i = 0; i < 499; i++) await rl.check(`old-${i}`);
    advance(2000);
    await rl.check("active"); // the 500th check triggers a sweep
    expect(rl.size).toBe(1);
  });
});
