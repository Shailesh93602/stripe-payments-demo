/**
 * Thin re-export of the Express app factory used by the existing test suite
 * (src/__tests__/app.test.ts, src/__tests__/webhook.test.ts).
 *
 * The Express server itself has been retired in favor of Next.js 16 App Router
 * handlers under app/api/*. The handlers in legacy/express-app.ts share the same
 * underlying helpers (src/webhook.ts, src/payments.ts) as the Next.js routes,
 * so exercising them via supertest still validates the shared logic end-to-end.
 */
export { createApp } from "../legacy/express-app";
