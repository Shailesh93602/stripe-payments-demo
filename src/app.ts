/**
 * Backward-compat shim for the existing test suite.
 *
 * The Express app has moved to legacy/express-app.ts. Tests keep importing
 * `../app` so we re-export from there. Production traffic is now served by
 * the Next.js route handlers in app/api/*.
 */
export { createApp } from "../legacy/express-app";
