import Stripe from "stripe";

/**
 * Lazily instantiated Stripe client shared across Next.js route handlers.
 *
 * We intentionally do NOT throw at import time — the Next.js build imports
 * route modules to collect metadata, and we don't want missing env vars to
 * break a static build. The routes themselves validate the env on first call.
 */
let stripeClient: Stripe | null = null;

export function getStripe(): Stripe {
  if (!stripeClient) {
    const key = process.env.STRIPE_SECRET_KEY;
    if (!key) {
      throw new Error("STRIPE_SECRET_KEY is not configured");
    }
    stripeClient = new Stripe(key, { apiVersion: "2023-10-16" });
  }
  return stripeClient;
}

export function getWebhookSecret(): string {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) {
    throw new Error("STRIPE_WEBHOOK_SECRET is not configured");
  }
  return secret;
}
