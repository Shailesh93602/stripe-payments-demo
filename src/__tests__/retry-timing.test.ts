/**
 * retry-timing.test.ts
 *
 * The existing retry tests run under `jest.useFakeTimers()`, which proves the
 * retry *control flow* (how many attempts happen) but says nothing about the
 * headline claim: "exponential backoff with jitter". Fake timers fire
 * instantly, so a retry loop that slept a flat 0ms would pass them all.
 *
 * These tests use REAL timers with a small base delay and measure the actual
 * wall-clock gaps between attempts.
 */

import { withRetry } from "../retry";

const BASE_DELAY_MS = 40;

/** Runs a always-failing 5xx fn and returns the measured gap between attempts. */
async function measureAttemptGaps(opts: {
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  jitter?: number;
}): Promise<number[]> {
  const timestamps: number[] = [];
  await withRetry(async () => {
    timestamps.push(Date.now());
    throw Object.assign(new Error("server error"), { statusCode: 503 });
  }, opts).catch(() => undefined);

  const gaps: number[] = [];
  for (let i = 1; i < timestamps.length; i++) {
    gaps.push(timestamps[i] - timestamps[i - 1]);
  }
  return gaps;
}

describe("exponential backoff is real (measured, not mocked)", () => {
  it("each retry waits roughly twice as long as the previous one", async () => {
    const gaps = await measureAttemptGaps({
      maxAttempts: 4,
      baseDelayMs: BASE_DELAY_MS,
      maxDelayMs: 10_000,
      jitter: 0,
    });

    // 4 attempts => 3 sleeps: ~40ms, ~80ms, ~160ms
    expect(gaps).toHaveLength(3);

    const expected = [BASE_DELAY_MS, BASE_DELAY_MS * 2, BASE_DELAY_MS * 4];
    gaps.forEach((gap, i) => {
      // Lower bound is firm (a sleep cannot finish early); upper bound is
      // generous because timer scheduling on a loaded CI box overshoots.
      expect(gap).toBeGreaterThanOrEqual(expected[i] - 5);
      expect(gap).toBeLessThan(expected[i] * 3 + 100);
    });

    // The growth itself — gap 2 must be meaningfully bigger than gap 1.
    expect(gaps[1]).toBeGreaterThan(gaps[0]);
    expect(gaps[2]).toBeGreaterThan(gaps[1]);
  }, 15_000);

  it("respects maxDelayMs as a ceiling", async () => {
    const gaps = await measureAttemptGaps({
      maxAttempts: 4,
      baseDelayMs: 100,
      maxDelayMs: 120,
      jitter: 0,
    });

    // Without the cap the third sleep would be 400ms.
    gaps.forEach((gap) => expect(gap).toBeLessThan(120 * 3));
  }, 15_000);

  it("does not sleep at all when the error is non-retryable", async () => {
    const startedAt = Date.now();
    let calls = 0;

    await expect(
      withRetry(
        async () => {
          calls += 1;
          throw Object.assign(new Error("card declined"), { statusCode: 402 });
        },
        { maxAttempts: 4, baseDelayMs: 500, maxDelayMs: 5_000, jitter: 0.25 },
      ),
    ).rejects.toThrow("card declined");

    expect(calls).toBe(1);
    // If the 4xx bypass were fake, this would have burned >= 500ms sleeping.
    expect(Date.now() - startedAt).toBeLessThan(250);
  }, 15_000);
});

describe("jitter is real (delays vary run to run)", () => {
  it("produces different delays across runs and stays inside the 0-25% band", async () => {
    const firstGaps: number[] = [];

    for (let run = 0; run < 12; run++) {
      const gaps = await measureAttemptGaps({
        maxAttempts: 2,
        baseDelayMs: BASE_DELAY_MS,
        maxDelayMs: 10_000,
        jitter: 0.25,
      });
      firstGaps.push(gaps[0]);
    }

    // Every delay is at least the base (jitter only ever adds).
    firstGaps.forEach((gap) => {
      expect(gap).toBeGreaterThanOrEqual(BASE_DELAY_MS - 5);
    });

    // With jitter=0.25 the computed delay lands in [base, base*1.25].
    // Timer overshoot is real, so allow slack on the upper bound but keep it
    // well below what a doubled delay would look like.
    firstGaps.forEach((gap) => {
      expect(gap).toBeLessThan(BASE_DELAY_MS * 1.25 + 40);
    });

    // The actual jitter assertion: the delays are NOT all identical.
    const distinct = new Set(firstGaps);
    expect(distinct.size).toBeGreaterThan(1);
  }, 30_000);

  it("jitter=0 yields a repeatable delay (control for the test above)", async () => {
    const runs: number[] = [];
    for (let run = 0; run < 5; run++) {
      const gaps = await measureAttemptGaps({
        maxAttempts: 2,
        baseDelayMs: BASE_DELAY_MS,
        maxDelayMs: 10_000,
        jitter: 0,
      });
      runs.push(gaps[0]);
    }
    runs.forEach((gap) => {
      expect(gap).toBeGreaterThanOrEqual(BASE_DELAY_MS - 5);
      expect(gap).toBeLessThan(BASE_DELAY_MS + 40);
    });
  }, 20_000);
});

describe("retryable classification", () => {
  it.each([500, 502, 503, 504])("retries on %i", async (statusCode) => {
    let calls = 0;
    await withRetry(
      async () => {
        calls += 1;
        if (calls < 2) throw Object.assign(new Error("boom"), { statusCode });
        return "ok";
      },
      { maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 5, jitter: 0 },
    );
    expect(calls).toBe(2);
  });

  it.each([400, 401, 402, 404, 409, 422, 429, 499])(
    "does NOT retry on %i",
    async (statusCode) => {
      let calls = 0;
      await expect(
        withRetry(
          async () => {
            calls += 1;
            throw Object.assign(new Error("client error"), { statusCode });
          },
          { maxAttempts: 4, baseDelayMs: 1, maxDelayMs: 5, jitter: 0 },
        ),
      ).rejects.toThrow("client error");
      expect(calls).toBe(1);
    },
  );

  it("skips 4xx reported as `status` too, not just `statusCode`", async () => {
    // Regression guard: only `statusCode` was inspected, so any error object
    // using the `status` convention (undici/axios-shaped errors, and anything
    // proxying a Stripe failure) was retried 4 times despite being a 4xx.
    let calls = 0;
    await expect(
      withRetry(
        async () => {
          calls += 1;
          throw Object.assign(new Error("bad request"), { status: 400 });
        },
        { maxAttempts: 4, baseDelayMs: 1, maxDelayMs: 5, jitter: 0 },
      ),
    ).rejects.toThrow("bad request");
    expect(calls).toBe(1);
  });

  it("still retries 5xx reported as `status`", async () => {
    let calls = 0;
    await withRetry(
      async () => {
        calls += 1;
        if (calls < 2) throw Object.assign(new Error("boom"), { status: 503 });
        return "ok";
      },
      { maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 5, jitter: 0 },
    );
    expect(calls).toBe(2);
  });

  it("retries network errors that carry no status at all", async () => {
    let calls = 0;
    await withRetry(
      async () => {
        calls += 1;
        if (calls < 3) throw new Error("ECONNRESET");
        return "ok";
      },
      { maxAttempts: 4, baseDelayMs: 1, maxDelayMs: 5, jitter: 0 },
    );
    expect(calls).toBe(3);
  });
});
