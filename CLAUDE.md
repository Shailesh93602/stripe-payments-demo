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
npm test                 # 29 tests — idempotency + webhook + payments + retry + app
```

## Architecture

```
app/
  api/
    webhook/route.ts                POST — reads req.text() (RAW body), stripe.webhooks.constructEvent, SETNX on stripe:event:{id}, handler, 200 ack
    create-payment-intent/route.ts  POST — stripe.paymentIntents.create with idempotencyKey + exponential-backoff retry
    simulate-payment/route.ts       POST — test helper
    health/route.ts                 GET — redis ping, returns 200 if healthy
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

| Variable | Required | Purpose |
|---|---|---|
| `STRIPE_SECRET_KEY` | Yes | Stripe API secret key (test mode acceptable for demo) |
| `STRIPE_WEBHOOK_SECRET` | Yes (prod) | Signing secret from Stripe Dashboard → Webhooks → Endpoint → Signing secret |
| `REDIS_URL` | Yes | Upstash recommended on Vercel; any Redis URL locally |
| `PORT` | Optional | Only for legacy Express path |

## The 3 patterns this demo teaches

1. **Webhook idempotency via SETNX**
   - Key: `stripe:event:{event.id}`, 24h TTL (covers Stripe's 7-day retry window with buffer — only the first delivery in any 24h bucket processes).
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

29 tests. The pure helpers (`src/{idempotency,retry,payments,webhook}.ts`) are tested directly via supertest against a tiny Express harness (`src/express-for-tests.ts`). The Next.js port preserved these tests unchanged via a back-compat shim at `src/app.ts`.

## Deployment notes

- **Vercel** (preferred): node runtime (NOT edge — Stripe SDK requires Node).
- Stripe webhook endpoint points at `https://<project>.vercel.app/api/webhook` after deploy.
- The legacy Express path still runs on Render/Fly (original pre-port deploy target) — `railway.toml` was an old Railway attempt.

## Related

- Parent portfolio: `/Users/shaileshchaudhari/Desktop/Coding/portfolio_next/CLAUDE.md`
- Portfolio card: `constants/projects.ts` id = `stripe-payments-demo`
- Portfolio case-study component: `components/Showcase/StripeCaseStudy.tsx` — inline SVG sequence diagram, Redis before/after panel, "naive retry vs production retry" side-by-side.
