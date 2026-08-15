/**
 * webhook-route.integration.test.ts
 *
 * Adversarial verification of the ACTUAL deployed handler
 * (`app/api/webhook/route.ts`) — not the legacy Express shim, and not a
 * re-implementation of the algorithm inside the test file.
 *
 * Two things are real here on purpose:
 *
 *   1. Real Redis (localhost, db 9). The SETNX idempotency guarantee is a
 *      claim about an atomic Redis command; asserting it against a
 *      `jest.fn()` that returns "OK" proves nothing about concurrency.
 *   2. Real Stripe signatures, computed locally with a local secret. No
 *      network call to Stripe is made — `constructEvent` is pure HMAC
 *      verification, so a locally signed payload exercises the identical
 *      code path a live Stripe delivery would.
 *
 * Requires a Redis at REDIS_URL (default redis://localhost:6379). Run
 * `docker run -p 6379:6379 redis:7-alpine` if you don't have one.
 */

import crypto from "node:crypto";

const WEBHOOK_SECRET = "whsec_test_local_only_not_a_real_secret";
const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6379/9";

// Env must be set before the route module (and its lazy singletons) load.
process.env.STRIPE_SECRET_KEY = "sk_test_dummy_never_used_for_network_calls";
process.env.STRIPE_WEBHOOK_SECRET = WEBHOOK_SECRET;
process.env.REDIS_URL = TEST_REDIS_URL;

/* eslint-disable @typescript-eslint/no-require-imports */
type WebhookRoute = typeof import("../../app/api/webhook/route");
type RedisModule = typeof import("../redis");

let POST: WebhookRoute["POST"];
let getRedis: RedisModule["getRedis"];
let closeRedis: RedisModule["closeRedis"];

beforeAll(async () => {
  ({ POST } = await import("../../app/api/webhook/route"));
  ({ getRedis, closeRedis } = await import("../redis"));
  // db 9 is a scratch database — never the app's default db 0.
  await getRedis().flushdb();
});

afterAll(async () => {
  await getRedis().flushdb();
  await closeRedis();
});

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Builds the exact `Stripe-Signature` header Stripe sends:
 *   t=<unix seconds>,v1=<HMAC-SHA256(`${t}.${payload}`, secret)>
 */
function signStripePayload(
  payload: string,
  secret: string = WEBHOOK_SECRET,
  timestamp: number = Math.floor(Date.now() / 1000),
): string {
  const signature = crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}.${payload}`, "utf8")
    .digest("hex");
  return `t=${timestamp},v1=${signature}`;
}

function makeEvent(eventId: string, amount = 4200) {
  return {
    id: eventId,
    object: "event",
    api_version: "2023-10-16",
    created: Math.floor(Date.now() / 1000),
    type: "payment_intent.succeeded",
    data: {
      object: {
        id: `pi_${eventId}`,
        object: "payment_intent",
        amount,
        currency: "usd",
        status: "succeeded",
      },
    },
  };
}

function post(body: string, headers: Record<string, string> = {}) {
  const req = new Request("http://localhost/api/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  });
  // The handler only uses `req.headers.get` / `req.text` — both are on the
  // standard Request. The NextRequest type is structurally satisfied.
  return POST(req as unknown as Parameters<WebhookRoute["POST"]>[0]);
}

function uniqueId(prefix: string) {
  return `${prefix}_${crypto.randomBytes(8).toString("hex")}`;
}

// ─── A. Signature verification (the security claim) ──────────────────────────

describe("signature verification", () => {
  it("ACCEPTS a correctly signed body", async () => {
    const body = JSON.stringify(makeEvent(uniqueId("evt_valid")));
    const res = await post(body, {
      "stripe-signature": signStripePayload(body),
    });

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ received: true });
  });

  it("REJECTS a tampered body carrying the original signature", async () => {
    const original = JSON.stringify(makeEvent(uniqueId("evt_tamper")));
    const signature = signStripePayload(original);

    // Attacker keeps the signature, inflates the amount.
    const tampered = original.replace('"amount":4200', '"amount":99999999');
    expect(tampered).not.toBe(original);

    const res = await post(tampered, { "stripe-signature": signature });

    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toHaveProperty("error");
  });

  it("REJECTS a request with no signature header", async () => {
    const body = JSON.stringify(makeEvent(uniqueId("evt_nosig")));
    const res = await post(body);

    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({
      error: "Missing stripe-signature header",
    });
  });

  it("REJECTS a signature computed with a different secret", async () => {
    const body = JSON.stringify(makeEvent(uniqueId("evt_wrongsecret")));
    const res = await post(body, {
      "stripe-signature": signStripePayload(body, "whsec_attacker_secret"),
    });

    expect(res.status).toBe(400);
  });

  it("REJECTS a replay whose timestamp is outside Stripe's tolerance", async () => {
    const body = JSON.stringify(makeEvent(uniqueId("evt_stale")));
    const twoHoursAgo = Math.floor(Date.now() / 1000) - 7200;
    const res = await post(body, {
      "stripe-signature": signStripePayload(body, WEBHOOK_SECRET, twoHoursAgo),
    });

    expect(res.status).toBe(400);
  });

  it("verifies the RAW bytes — a re-serialized (key-reordered) body is rejected", async () => {
    // This is the classic production bug: reading req.json() and re-stringifying
    // before HMAC. JSON.parse -> JSON.stringify is not byte-stable, so a handler
    // that did that would compute a different digest and reject genuine events
    // (or, worse, be written to compare a re-serialized digest and accept
    // anything). Proving the handler is byte-exact means it reads req.text().
    const event = makeEvent(uniqueId("evt_raw"));
    const canonical = JSON.stringify(event);
    const signature = signStripePayload(canonical);

    // Same JSON semantically, different bytes (pretty-printed).
    const reserialized = JSON.stringify(event, null, 2);
    expect(reserialized).not.toBe(canonical);
    expect(JSON.parse(reserialized)).toEqual(JSON.parse(canonical));

    const res = await post(reserialized, { "stripe-signature": signature });
    expect(res.status).toBe(400);

    // ...and the byte-identical original still passes, so the rejection above
    // is byte-exactness, not a broken verifier.
    const ok = await post(canonical, { "stripe-signature": signature });
    expect(ok.status).toBe(200);
  });
});

// ─── B. Idempotency under a real concurrent race ─────────────────────────────

describe("idempotency (real Redis, real concurrency)", () => {
  it("suppresses duplicates when 25 identical deliveries land CONCURRENTLY", async () => {
    const eventId = uniqueId("evt_race");
    const body = JSON.stringify(makeEvent(eventId));
    const signature = signStripePayload(body);

    // Fire them all without awaiting in between — this is the race Stripe's
    // at-least-once delivery actually produces behind a load balancer.
    const responses = await Promise.all(
      Array.from({ length: 25 }, () =>
        post(body, { "stripe-signature": signature }),
      ),
    );

    const bodies = await Promise.all(responses.map((r) => r.json()));

    expect(responses.every((r) => r.status === 200)).toBe(true);

    const processed = bodies.filter((b) => b.duplicate !== true);
    const duplicates = bodies.filter((b) => b.duplicate === true);

    // EXACTLY ONE side effect.
    expect(processed).toHaveLength(1);
    expect(duplicates).toHaveLength(24);
    expect(processed[0]).toMatchObject({ received: true, eventId });
  });

  it("suppresses a duplicate delivered later (sequential retry)", async () => {
    const eventId = uniqueId("evt_seq");
    const body = JSON.stringify(makeEvent(eventId));
    const signature = signStripePayload(body);

    const first = await post(body, { "stripe-signature": signature });
    const second = await post(body, { "stripe-signature": signature });

    await expect(first.json()).resolves.toMatchObject({ received: true });
    await expect(second.json()).resolves.toMatchObject({ duplicate: true });
  });

  it("writes the dedup key with a real 24h TTL", async () => {
    const eventId = uniqueId("evt_ttl");
    const body = JSON.stringify(makeEvent(eventId));
    await post(body, { "stripe-signature": signStripePayload(body) });

    const ttl = await getRedis().ttl(`stripe:event:${eventId}`);
    expect(ttl).toBeGreaterThan(86_000);
    expect(ttl).toBeLessThanOrEqual(86_400);
  });

  it("once the dedup key expires, the same event processes again", async () => {
    const eventId = uniqueId("evt_expiry");
    const body = JSON.stringify(makeEvent(eventId));
    const signature = signStripePayload(body);

    const first = await post(body, { "stripe-signature": signature });
    await expect(first.json()).resolves.toMatchObject({ received: true });

    // Simulate TTL expiry rather than waiting 24 hours.
    await getRedis().del(`stripe:event:${eventId}`);

    const afterExpiry = await post(body, { "stripe-signature": signature });
    await expect(afterExpiry.json()).resolves.toMatchObject({ received: true });

    // This is the documented trade-off of a TTL shorter than the provider's
    // retry window: a retry that arrives after expiry IS reprocessed. The
    // dedup key is a bounded-window guard, not an eternal ledger.
  });

  it("does NOT deduplicate distinct events (no key collision)", async () => {
    const a = uniqueId("evt_distinct_a");
    const b = uniqueId("evt_distinct_b");
    const bodyA = JSON.stringify(makeEvent(a));
    const bodyB = JSON.stringify(makeEvent(b));

    const resA = await post(bodyA, {
      "stripe-signature": signStripePayload(bodyA),
    });
    const resB = await post(bodyB, {
      "stripe-signature": signStripePayload(bodyB),
    });

    await expect(resA.json()).resolves.toMatchObject({ eventId: a });
    await expect(resB.json()).resolves.toMatchObject({ eventId: b });
  });

  it("same event id + DIFFERENT payload: the second delivery is suppressed, not replayed", async () => {
    // Stripe's event.id is immutable, so a body change under the same id can
    // only be a forgery or corruption. The signature check kills the forgery
    // case; this asserts the dedup key is keyed on the id, so even a
    // correctly-signed second body cannot re-trigger the side effect.
    const eventId = uniqueId("evt_mismatch");
    const bodyOriginal = JSON.stringify(makeEvent(eventId, 1000));
    const bodyMutated = JSON.stringify(makeEvent(eventId, 500_000));

    const first = await post(bodyOriginal, {
      "stripe-signature": signStripePayload(bodyOriginal),
    });
    await expect(first.json()).resolves.toMatchObject({ received: true });

    const second = await post(bodyMutated, {
      "stripe-signature": signStripePayload(bodyMutated),
    });
    await expect(second.json()).resolves.toMatchObject({ duplicate: true });
  });
});
