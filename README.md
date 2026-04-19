# stripe-payments-demo

Production-grade Stripe integration patterns: webhook signature verification, Redis idempotency guard, and payment intent retry with exponential backoff.

**29 tests** — idempotency (9), webhook (8), payments (5), retry (6), app (5).

---

## The problem

Stripe delivers webhooks **at-least-once**. The same `payment_intent.succeeded` event can arrive 3–5 times during retries. Without a guard, each delivery triggers your fulfillment code — sending duplicate emails, decrementing inventory twice, writing duplicate database rows.

---

## The solution: Redis SETNX

```
First delivery of evt_abc:
  Redis SET stripe:event:evt_abc 1 EX 86400 NX → OK
  → process event, fulfill order

Second delivery of evt_abc (Stripe retry):
  Redis SET stripe:event:evt_abc 1 EX 86400 NX → nil (key exists)
  → return 200 immediately, skip processing
```

`SET ... NX` (set if not exists) is atomic — no race condition between two concurrent deliveries of the same event.

24-hour TTL covers Stripe's full 7-day retry window with headroom.

---

## Sequence diagram

```
Stripe → POST /webhook
  ↓
Verify Stripe-Signature (HMAC-SHA256)
  ↓ invalid → 400
  ↓ valid
Redis SETNX stripe:event:{id}
  ↓ duplicate → 200 { duplicate: true }
  ↓ new
Dispatch by event.type
  payment_intent.succeeded → fulfill
  payment_intent.payment_failed → notify
  charge.refunded → reconcile
  ↓
200 { received: true, eventId }
```

---

## Payment intent idempotency

The caller supplies an `idempotencyKey` — Stripe guarantees the same `PaymentIntent` is returned for the same key within 24 hours. Safe to retry from the client:

```ts
// Double-click, network retry, server restart — all return pi_same_id
stripe.paymentIntents.create(
  { amount: 1000, currency: "usd" },
  { idempotencyKey: `order_${orderId}` },
);
```

---

## Retry policy

| Error type                 | Retried?       | Reason                            |
| -------------------------- | -------------- | --------------------------------- |
| Stripe 5xx                 | Yes (up to 4×) | Transient server error            |
| Network error (ECONNRESET) | Yes            | Transient                         |
| 402 card declined          | No             | Retrying won't fix a bad card     |
| 400 bad request            | No             | Retrying won't fix invalid params |

Exponential backoff: `baseDelay × 2^attempt`, capped at 5s, with 25% jitter to avoid thundering herd after a Stripe outage.

---

## Running locally

```bash
# 1. Clone and install
git clone https://github.com/Shailesh93602/stripe-payments-demo.git
cd stripe-payments-demo
npm install

# 2. Environment
cp .env.example .env
# Fill in STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, REDIS_URL

# 3. Start Redis (if running locally)
docker run -p 6379:6379 redis:7-alpine

# 4. Start the server
npm run dev         # ts-node-dev, hot reload on :3002

# 5. Forward Stripe webhooks to localhost
stripe listen --forward-to localhost:3002/webhook
```

---

## Running tests

```bash
npm test              # 29 tests
npm run test:coverage # coverage report (target: 80%+)
```

---

## Environment variables

| Variable                | Required | Description                                                 |
| ----------------------- | -------- | ----------------------------------------------------------- |
| `STRIPE_SECRET_KEY`     | Yes      | `sk_test_...` from Stripe dashboard                         |
| `STRIPE_WEBHOOK_SECRET` | Yes      | `whsec_...` from `stripe listen` or Stripe dashboard        |
| `REDIS_URL`             | Yes      | Redis connection string (default: `redis://localhost:6379`) |
| `PORT`                  | No       | HTTP port (default: 3002)                                   |

---

## Endpoints

| Method | Path                     | Description                                                |
| ------ | ------------------------ | ---------------------------------------------------------- |
| `POST` | `/webhook`               | Stripe webhook receiver — raw body, signature verified     |
| `POST` | `/create-payment-intent` | Create payment intent with caller-supplied idempotency key |
| `POST` | `/simulate-payment`      | Demo endpoint — server generates idempotency key           |
| `GET`  | `/health`                | Health check                                               |

---

## Stack

- **Runtime**: Node.js 18, TypeScript
- **Web**: Express 4
- **Payments**: Stripe SDK v14
- **Idempotency**: ioredis (SETNX)
- **Tests**: Jest + Supertest

---

Built by [Shailesh Chaudhary](https://shaileshchaudhari.vercel.app)
