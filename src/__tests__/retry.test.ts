import {
  withRetry,
  RetryExhaustedError,
  DEFAULT_RETRY_OPTIONS,
} from "../retry";

// Speed up the retry delays in tests
jest.useFakeTimers();

async function runWithTimers<T>(fn: () => Promise<T>): Promise<T> {
  const promise = fn();
  // Drain all pending timers repeatedly until settled
  let settled = false;
  const result = promise.then(
    (v) => {
      settled = true;
      return v;
    },
    (e) => {
      settled = true;
      throw e;
    },
  );
  while (!settled) {
    await Promise.resolve(); // flush microtasks
    jest.runAllTimers();
    await Promise.resolve();
  }
  return result;
}

describe("withRetry", () => {
  afterEach(() => jest.clearAllTimers());

  it("returns immediately on first-attempt success", async () => {
    const fn = jest.fn().mockResolvedValue("ok");
    const result = await withRetry(fn, {
      ...DEFAULT_RETRY_OPTIONS,
      baseDelayMs: 0,
    });
    expect(result).toBe("ok");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("retries on retryable error and succeeds on 3rd attempt", async () => {
    const serverErr = Object.assign(new Error("server error"), {
      statusCode: 503,
    });
    const fn = jest
      .fn()
      .mockRejectedValueOnce(serverErr)
      .mockRejectedValueOnce(serverErr)
      .mockResolvedValue("recovered");

    const result = await runWithTimers(() =>
      withRetry(fn, {
        maxAttempts: 4,
        baseDelayMs: 1,
        maxDelayMs: 10,
        jitter: 0,
      }),
    );
    expect(result).toBe("recovered");
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it("throws RetryExhaustedError after maxAttempts", async () => {
    const err = Object.assign(new Error("always fails"), { statusCode: 500 });
    const fn = jest.fn().mockRejectedValue(err);

    await expect(
      runWithTimers(() =>
        withRetry(fn, {
          maxAttempts: 3,
          baseDelayMs: 1,
          maxDelayMs: 10,
          jitter: 0,
        }),
      ),
    ).rejects.toThrow(RetryExhaustedError);
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it("does NOT retry on non-retryable 4xx error", async () => {
    const cardDecline = Object.assign(new Error("card declined"), {
      statusCode: 402,
    });
    const fn = jest.fn().mockRejectedValue(cardDecline);

    await expect(
      withRetry(fn, { ...DEFAULT_RETRY_OPTIONS, baseDelayMs: 0 }),
    ).rejects.toThrow("card declined");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("retries on network error (no statusCode)", async () => {
    const netErr = new Error("ECONNRESET");
    const fn = jest.fn().mockRejectedValueOnce(netErr).mockResolvedValue("ok");

    const result = await runWithTimers(() =>
      withRetry(fn, {
        maxAttempts: 3,
        baseDelayMs: 1,
        maxDelayMs: 10,
        jitter: 0,
      }),
    );
    expect(result).toBe("ok");
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("wraps last error in RetryExhaustedError with attempt count", async () => {
    const err = Object.assign(new Error("boom"), { statusCode: 500 });
    const fn = jest.fn().mockRejectedValue(err);

    try {
      await runWithTimers(() =>
        withRetry(fn, {
          maxAttempts: 2,
          baseDelayMs: 1,
          maxDelayMs: 10,
          jitter: 0,
        }),
      );
    } catch (e) {
      expect(e).toBeInstanceOf(RetryExhaustedError);
      expect((e as RetryExhaustedError).attempts).toBe(2);
      expect((e as RetryExhaustedError).lastError.message).toBe("boom");
    }
  });
});
