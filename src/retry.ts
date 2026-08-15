export interface RetryOptions {
  maxAttempts: number;
  /** Initial delay in ms — doubles on each retry (exponential backoff) */
  baseDelayMs: number;
  /** Cap on total delay per attempt */
  maxDelayMs: number;
  /** Optional jitter fraction (0–1) to avoid thundering herd */
  jitter?: number;
}

export const DEFAULT_RETRY_OPTIONS: RetryOptions = {
  maxAttempts: 4,
  baseDelayMs: 200,
  maxDelayMs: 5_000,
  jitter: 0.25,
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function delayFor(attempt: number, opts: RetryOptions): number {
  const exponential = Math.min(
    opts.baseDelayMs * 2 ** attempt,
    opts.maxDelayMs,
  );
  const jitterMs = opts.jitter ? exponential * opts.jitter * Math.random() : 0;
  return Math.floor(exponential + jitterMs);
}

export class RetryExhaustedError extends Error {
  constructor(
    public readonly attempts: number,
    public readonly lastError: Error,
  ) {
    super(`Failed after ${attempts} attempts: ${lastError.message}`);
    this.name = "RetryExhaustedError";
  }
}

/**
 * Retries `fn` with exponential backoff + jitter.
 *
 * Non-retryable errors (4xx from Stripe) bypass the retry loop immediately —
 * there is no point retrying a bad idempotency key or a card decline.
 */
export async function withRetry<T>(
  fn: () => Promise<T>,
  opts: RetryOptions = DEFAULT_RETRY_OPTIONS,
  isRetryable: (err: unknown) => boolean = defaultIsRetryable,
): Promise<T> {
  let lastError: Error = new Error("unknown");

  for (let attempt = 0; attempt < opts.maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));

      if (!isRetryable(err)) {
        throw lastError;
      }

      if (attempt < opts.maxAttempts - 1) {
        await sleep(delayFor(attempt, opts));
      }
    }
  }

  throw new RetryExhaustedError(opts.maxAttempts, lastError);
}

/**
 * Stripe errors with `statusCode >= 500` are server-side and retryable.
 * Network errors (no status at all) are also retryable.
 * 4xx are not retryable — the request itself is wrong.
 *
 * Both `statusCode` (the Stripe SDK's convention) and `status` are inspected.
 * Reading only `statusCode` meant an error using the `status` convention —
 * undici/axios-shaped errors, or anything re-throwing a Stripe failure through
 * a wrapper — fell through to "no status found" and got retried 4 times even
 * when it was a 400.
 */
function defaultIsRetryable(err: unknown): boolean {
  if (err && typeof err === "object") {
    const { statusCode, status } = err as {
      statusCode?: unknown;
      status?: unknown;
    };
    const code = typeof statusCode === "number" ? statusCode : status;
    if (typeof code === "number") {
      return code >= 500;
    }
  }
  // Network/timeout errors carry no status code.
  return true;
}
