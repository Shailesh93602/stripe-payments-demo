# stripe-payments-demo

Production-grade Stripe integration patterns: webhook signature verification, Redis idempotency guard, and payment intent retry with exponential backoff.

**Stack:** Next.js 16 (App Router), TypeScript, Stripe SDK v14, ioredis. Deploys to Vercel.

**29 tests** — idempotency (9), webhook (8), payments (5), retry (6), app (5).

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

`SET ... NX` (set if not exists) is atomic — no race condition between two concurrent deliveries of the same event.

24-hour TTL covers Stripe's full 7-day retry window with headroom.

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

- The Stripe Node SDK and ioredis both depend on Node built-ins, so the route must run on `nodejs20.x` (pinned in `vercel.json`).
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

Exponential backoff: `baseDelay * 2^attempt`, capped at 5s, with 25% jitter to avoid thundering herd after a Stripe outage.

**Rule: don't retry 4xx.** A 402 or 400 is deterministic — the same request will fail again. Retrying wastes API quota and delays the user-visible failure.

---

## Endpoints

| Method | Path                         | Description                                                |
| ------ | ---------------------------- | ---------------------------------------------------------- |
| `POST` | `/api/webhook`               | Stripe webhook receiver — raw body, signature verified     |
| `POST` | `/api/create-payment-intent` | Create payment intent with caller-supplied idempotency key |
| `POST` | `/api/simulate-payment`      | Demo endpoint — server generates idempotency key           |
| `GET`  | `/api/health`                | Health check                                               |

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
npm test              # 29 tests, ~2s
npm run test:coverage # coverage report (target: 80%+)
```

The test suite exercises the pure helpers (`idempotency.ts`, `retry.ts`, `payments.ts`) and the legacy Express app factory (`legacy/express-app.ts`) via supertest. Because the Next.js route handlers are thin wrappers over the same helpers, full coverage of the helpers transitively covers the routes.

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

`vercel.json` pins the payment + webhook routes to `nodejs20.x` so Vercel doesn't deploy them on the edge runtime.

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
  __tests__/                 Jest + supertest suite (29 tests)

legacy/
  express-app.ts             Express app factory
  express-server.ts          Express bootstrap (npm run dev:legacy)

vercel.json                  Pin routes to nodejs20.x
next.config.js               Next.js config
```

---

Built by [Shailesh Chaudhary](https://shaileshchaudhari.vercel.app).
