# CLAUDE.md — stripe-payments-demo

## Project overview

A runnable reference demo of Stripe webhook idempotency + retry patterns. Extracted from the user's portfolio so a recruiter can `git clone && npm start` and see the pattern in 5 minutes without needing to spin up a full SaaS.

**Ported to Next.js 16 App Router** on branch `main` (was Express; legacy path preserved under `legacy/` + `npm run dev:legacy`). Ready to deploy on Vercel.

## Stack

Next.js 16 (App Router, nodejs runtime for API routes), TypeScript, Stripe SDK v14 (`2023-10-16` API version pinned), ioredis, Jest + supertest for the legacy Express path, Prettier + ESLint.

## Key commands

```bash
npm run dev              # Next.js dev server
npm run dev:legacy       # Legacy Express server (tsx watch)
npm run build            # Next.js production build
npm run start            # Next.js production start
npm run lint
npm run type-check
npm run format / format:check
npm test                 # 61 tests — needs a real Redis on localhost:6379
```

## Architecture

```
app/
  api/
    webhook/route.ts                POST — reads req.text() (RAW body), stripe.webhooks.constructEvent, SETNX on stripe:event:{id}, handler, 200 ack
    create-payment-intent/route.ts  POST — stripe.paymentIntents.create with idempotencyKey + exponential-backoff retry
    simulate-payment/route.ts       POST — test helper
    health/route.ts                 GET — LIVENESS ONLY: returns {status:"ok"}. It does NOT ping Redis,
                                    so a green /api/health does not mean the idempotency guard works.
  page.tsx                          Read-only demo UI explaining endpoints + sequence
  layout.tsx

lib/
  stripe.ts                         Lazy Stripe client factory + env validators (throws if STRIPE_SECRET_KEY missing)

src/                                # Pure helpers imported by both Next.js routes AND legacy Express
  webhook.ts        # stripe.webhooks.constructEvent wrapper
  payments.ts       # createPaymentIntent(client, args)
  idempotency.ts    # SETNX guard — `await redis.set(key, '1', 'EX', 86400, 'NX')`
  retry.ts          # Exponential backoff with jitter + 4xx bypass
  redis.ts          # ioredis client
  app.ts            # Back-compat shim re-exporting createApp from legacy/
  express-for-tests.ts

legacy/
  express-server.ts  # Original Express bootstrap
  express-app.ts     # createApp() factory

next.config.js, vercel.json
```

## Environment variables

| Variable                | Required   | Purpose                                                                     |
| ----------------------- | ---------- | --------------------------------------------------------------------------- |
| `STRIPE_SECRET_KEY`     | Yes        | Stripe API secret key (test mode acceptable for demo)                       |
| `STRIPE_WEBHOOK_SECRET` | Yes (prod) | Signing secret from Stripe Dashboard → Webhooks → Endpoint → Signing secret |
| `REDIS_URL`             | Yes        | Upstash recommended on Vercel; any Redis URL locally                        |
| `PORT`                  | Optional   | Only for legacy Express path                                                |

## The 3 patterns this demo teaches

1. **Webhook idempotency via SETNX**
   - Key: `stripe:event:{event.id}`, 24h TTL. **This is a bounded dedup window, NOT full coverage of Stripe's retry schedule** — Stripe retries a failing endpoint for longer than a day, so a retry arriving after the key expires is reprocessed. Verified by test (`once the dedup key expires, the same event processes again`). Don't repeat the old "covers Stripe's 7-day retry window" line; it was wrong in both directions (the window isn't 7 days, and 24h wouldn't cover it if it were). True exactly-once over the whole window needs the event ID persisted in the DB alongside the fulfillment write.
   - Atomic: `SET key '1' EX 86400 NX`. If it returns `OK`, this is the first delivery — proceed. If it returns `nil`, already processed — skip.
   - **Critical:** raw body is required for HMAC — `await req.text()` in the Next.js route, NOT `req.json()`. Stripe signs the exact bytes.

2. **Payment intent creation with caller-supplied idempotency key**
   - Stripe SDK accepts `idempotencyKey` option — if the same key is sent twice, Stripe returns the cached response instead of creating a duplicate charge.
   - Used for double-click and network-retry protection on the client.

3. **Exponential backoff retry that bypasses 4xx**
   - `delay = base * 2^attempt + 0-25% jitter`.
   - `statusCode >= 500` or no statusCode (network error) → retry.
   - `statusCode >= 400 && < 500` (card decline, invalid idempotency key) → fail fast, don't retry — Stripe will return the same error every time.

## Testing

**61 tests, two layers. `npm test` requires a real Redis on `redis://localhost:6379`** (scratch db 9; override with `TEST_REDIS_URL`).

- **29 unit tests** — the pure helpers (`src/{idempotency,retry,payments,webhook}.ts`) via supertest against a tiny Express harness (`src/express-for-tests.ts`), preserved from the pre-Next.js port through the shim at `src/app.ts`. Redis and Stripe are both mocked here, so these prove control flow only.
- **32 integration tests** — added because the unit layer could not fail on any of the headline claims:
  - `src/__tests__/webhook-route.integration.test.ts` imports the real `app/api/webhook/route.ts` and drives it with real `Request` objects against real Redis. Covers the signature matrix (valid / tampered-body-with-original-signature / missing header / wrong secret / stale timestamp), byte-exactness of the raw body (a pretty-printed re-serialization of the same JSON must be rejected), a **25-way concurrent race** asserting exactly one side effect, real TTL, and post-expiry reprocessing.
  - `src/__tests__/retry-timing.test.ts` uses real timers to measure the actual gaps between attempts — the pre-existing retry tests run under `jest.useFakeTimers()` and would pass even if every backoff slept 0ms.

**Never call the real Stripe API from a test.** Webhook signatures are HMAC-SHA256 over `{timestamp}.{rawBody}` and can be produced locally with any secret; `constructEvent` runs the identical verification path it runs in production.

## Deployment notes

- **Vercel** (preferred): node runtime (NOT edge — Stripe SDK requires Node).
- Stripe webhook endpoint points at `https://<project>.vercel.app/api/webhook` after deploy.
- The legacy Express path still runs on Render/Fly (original pre-port deploy target) — `railway.toml` was an old Railway attempt.

## Related

- Parent portfolio: `/Users/shaileshchaudhari/Desktop/Coding/portfolio_next/CLAUDE.md`
- Portfolio card: `constants/projects.ts` id = `stripe-payments-demo`
- Portfolio case-study component: `components/Showcase/StripeCaseStudy.tsx` — inline SVG sequence diagram, Redis before/after panel, "naive retry vs production retry" side-by-side.
