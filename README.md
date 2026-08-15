# stripe-payments-demo

Production-grade Stripe integration patterns: webhook signature verification, Redis idempotency guard, and payment intent retry with exponential backoff.

**Stack:** Next.js 16 (App Router), TypeScript, Stripe SDK v14, ioredis. Deploys to Vercel.

**61 tests** — webhook route integration, real-Redis concurrency race, measured retry backoff/jitter, plus the original helper + legacy-Express unit suites.

---

## The problem

Stripe delivers webhooks **at-least-once**. The same `payment_intent.succeeded` event can arrive 3-5 times during retries. Without a guard, each delivery triggers your fulfillment code — sending duplicate emails, decrementing inventory twice, writing duplicate database rows.

---

## The solution: Redis SETNX

```
First delivery of evt_abc:
  Redis SET stripe:event:evt_abc 1 EX 86400 NX -> OK
  -> process event, fulfill order

Second delivery of evt_abc (Stripe retry):
  Redis SET stripe:event:evt_abc 1 EX 86400 NX -> nil (key exists)
  -> return 200 immediately, skip processing
```

`SET ... NX` (set if not exists) is atomic — no race condition between two concurrent deliveries of the same event. This is verified against a real Redis, not a mock: `webhook-route.integration.test.ts` fires 25 identical signed deliveries concurrently and asserts exactly one of them processes.

**On the 24-hour TTL:** it is a _bounded_ dedup window, not full coverage of Stripe's retry schedule. Stripe keeps retrying a failing endpoint with exponential backoff for substantially longer than a day (up to ~3 days in live mode — see the [Stripe webhook docs](https://docs.stripe.com/webhooks#retries) for the current schedule). A retry that lands after the key expires **will** be processed a second time. That is the deliberate trade-off: bounded key growth in exchange for a dedup window that covers the overwhelming majority of retries (Stripe's first several attempts all fall inside 24h) rather than an unbounded ledger. If you need true exactly-once over the full retry window, persist processed event IDs in your database alongside the fulfillment write in one transaction and treat Redis as a fast-path cache.

---

## Sequence diagram

```
Stripe -> POST /api/webhook
  |
  v
Verify Stripe-Signature (HMAC-SHA256)
  | invalid -> 400
  | valid
  v
Redis SETNX stripe:event:{id} EX 86400
  | duplicate -> 200 { received: true, duplicate: true }
  | new
  v
Dispatch by event.type
  payment_intent.succeeded  -> fulfill
  payment_intent.payment_failed -> notify
  charge.refunded           -> reconcile
  |
  v
200 { received: true, eventId }
```

See the long-form write-up on the portfolio case study page: https://shaileshchaudhari.vercel.app/projects/stripe-payments-demo.

---

## Why Node.js runtime (not edge)

```ts
// app/api/webhook/route.ts
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const sig = req.headers.get("stripe-signature");
  if (!sig)
    return NextResponse.json({ error: "missing signature" }, { status: 400 });
  const body = await req.text(); // RAW body bytes, do not JSON.parse first
  const event = stripe.webhooks.constructEvent(body, sig, webhookSecret);
  // ... idempotency + dispatch
}
```

- The Stripe Node SDK and ioredis both depend on Node built-ins, so the route must run on the Node runtime. That is pinned per-route with `export const runtime = "nodejs"` — **not** in `vercel.json`, which only declares the framework.
- `req.text()` (not `req.json()`) preserves the exact bytes Stripe signed — JSON-parsing and re-stringifying would break HMAC verification.
- `force-dynamic` prevents Next.js from attempting to pre-render / cache a POST route.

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
| Stripe 5xx                 | Yes (up to 4x) | Transient server error            |
| Network error (ECONNRESET) | Yes            | Transient                         |
| 402 card declined          | No             | Retrying won't fix a bad card     |
| 400 bad request            | No             | Retrying won't fix invalid params |
| 429 rate limited           | No             | See the caveat below              |

Exponential backoff: `baseDelay * 2^attempt`, capped at 5s, with 25% jitter to avoid thundering herd after a Stripe outage. `retry-timing.test.ts` measures the real wall-clock gaps between attempts to prove the backoff grows and the jitter actually varies — fake timers would pass even if every sleep were 0ms.

Both `err.statusCode` (the Stripe SDK's convention) and `err.status` are inspected, so a 4xx surfaced by a wrapper or an undici/axios-shaped error is skipped too.

**Rule: don't retry 4xx.** A 402 or 400 is deterministic — the same request will fail again. Retrying wastes API quota and delays the user-visible failure.

**Caveat — 429:** this demo's rule is a blunt "skip all 4xx", so rate-limit responses are not retried. Stripe _does_ recommend retrying 429 with backoff. A production policy should carve 429 (and 409 conflict) out of the skip list; it is left blunt here because the teaching point is the 4xx/5xx split.

---

## Endpoints

| Method | Path                         | Description                                                         |
| ------ | ---------------------------- | ------------------------------------------------------------------- |
| `POST` | `/api/webhook`               | Stripe webhook receiver — raw body, signature verified              |
| `POST` | `/api/create-payment-intent` | Create payment intent with caller-supplied idempotency key          |
| `POST` | `/api/simulate-payment`      | Demo endpoint — server generates idempotency key                    |
| `GET`  | `/api/health`                | Liveness probe only — returns `{status:"ok"}`, does not check Redis |

---

## Running locally

```bash
# 1. Clone and install
git clone https://github.com/Shailesh93602/stripe-payments-demo.git
cd stripe-payments-demo
npm install

# 2. Environment
cp .env.example .env.local
# Fill in STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, REDIS_URL

# 3. Start Redis (if running locally)
docker run -p 6379:6379 redis:7-alpine

# 4. Start the Next.js dev server
npm run dev          # localhost:3000

# 5. Forward Stripe webhooks to localhost
stripe listen --forward-to localhost:3000/api/webhook
```

---

## Running tests

```bash
npm test              # 61 tests
npm run test:coverage # coverage report (target: 80%+)
```

Two layers:

- **Unit (29)** — the pure helpers (`idempotency.ts`, `retry.ts`, `payments.ts`) and the legacy Express app factory via supertest. These use mocked Redis and mocked Stripe.
- **Integration (32)** — `webhook-route.integration.test.ts` imports the _actual_ deployed handler (`app/api/webhook/route.ts`) and drives it with real `Request` objects, locally-signed Stripe signatures and a **real Redis** (db 9). `retry-timing.test.ts` measures real wall-clock backoff. These are the tests that can fail if a guarantee regresses; the mocked ones cannot.

`npm test` needs a Redis on `redis://localhost:6379` (override with `TEST_REDIS_URL`). No test ever calls Stripe — webhook signatures are HMACs computed locally with a local secret, which is the same code path `constructEvent` verifies in production.

---

## Deploying to Vercel

1. `vercel` (or import the repo from the Vercel dashboard). Framework auto-detects as Next.js.
2. Add env vars in Project Settings -> Environment Variables:
   - `STRIPE_SECRET_KEY`
   - `STRIPE_WEBHOOK_SECRET`
   - `REDIS_URL` (Upstash free tier works)
3. In the Stripe dashboard -> Developers -> Webhooks -> Add endpoint:
   - URL: `https://<your-project>.vercel.app/api/webhook`
   - Events: `payment_intent.succeeded`, `payment_intent.payment_failed`, `charge.refunded`
   - Copy the `whsec_...` signing secret into the `STRIPE_WEBHOOK_SECRET` env var.

Each route pins itself to the Node runtime with `export const runtime = "nodejs"`, so Vercel never deploys them on the edge runtime. `vercel.json` only sets `framework: nextjs`.

---

## Environment variables

| Variable                | Required | Description                                                 |
| ----------------------- | -------- | ----------------------------------------------------------- |
| `STRIPE_SECRET_KEY`     | Yes      | `sk_test_...` from Stripe dashboard                         |
| `STRIPE_WEBHOOK_SECRET` | Yes      | `whsec_...` from `stripe listen` or Stripe dashboard        |
| `REDIS_URL`             | Yes      | Redis connection string (default: `redis://localhost:6379`) |

---

## Legacy Express bootstrap

The original Express 4 server lives in `legacy/`:

- `legacy/express-server.ts` — `dotenv` + `app.listen` bootstrap
- `legacy/express-app.ts` — Express app factory with the same routes under `/webhook`, `/create-payment-intent`, etc. (no `/api` prefix)

Run it with `npm run dev:legacy`. This is the fallback if you need the non-serverless deployment shape (e.g. Railway, Fly.io) — the Stripe and Redis helpers in `src/` are shared between both.

---

## Project layout

```
app/                         Next.js App Router (serverless on Vercel)
  api/
    webhook/route.ts         POST /api/webhook
    create-payment-intent/route.ts
    simulate-payment/route.ts
    health/route.ts
  layout.tsx                 Root layout
  page.tsx                   One-page demo UI

lib/
  stripe.ts                  Stripe client singleton + env validation

src/                         Pure helpers, unchanged by the port
  idempotency.ts             Redis SETNX guard
  payments.ts                createPaymentIntent with retry wrapper
  retry.ts                   Exponential-backoff retry
  redis.ts                   ioredis client singleton
  webhook.ts                 Express-flavored webhook handler (used by legacy)
  app.ts                     Back-compat shim -> legacy/express-app.ts
  __tests__/                 Jest suite (61 tests — unit + real-Redis integration)

legacy/
  express-app.ts             Express app factory
  express-server.ts          Express bootstrap (npm run dev:legacy)

vercel.json                  Pin routes to nodejs20.x
next.config.js               Next.js config
```

---

Built by [Shailesh Chaudhary](https://shaileshchaudhari.vercel.app).
