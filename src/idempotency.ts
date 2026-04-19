import type { Redis } from "ioredis";

const DEDUP_TTL_SECONDS = 86_400; // 24 hours — long enough to cover Stripe retry window

export type IdempotencyStatus = "new" | "duplicate";

/**
 * Atomically checks whether an event ID has been processed.
 *
 * Uses SETNX (SET if Not eXists) so only the first caller for a given ID
 * writes the key. All subsequent callers within the TTL window get 'duplicate'.
 *
 * This guarantees exactly-once processing even under concurrent webhook delivery
 * (Stripe can deliver the same event multiple times on retries).
 */
export async function markEventProcessed(
  redis: Redis,
  eventId: string,
): Promise<IdempotencyStatus> {
  // SET key value NX EX ttl — returns 'OK' on first write, null on duplicate
  const result = await redis.set(
    `stripe:event:${eventId}`,
    "1",
    "EX",
    DEDUP_TTL_SECONDS,
    "NX",
  );
  return result === "OK" ? "new" : "duplicate";
}

/**
 * Returns whether an event has already been processed.
 * Read-only — does not mark. Used for health-check / status queries.
 */
export async function isEventProcessed(
  redis: Redis,
  eventId: string,
): Promise<boolean> {
  const val = await redis.get(`stripe:event:${eventId}`);
  return val !== null;
}
