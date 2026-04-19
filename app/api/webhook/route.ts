import { NextRequest, NextResponse } from "next/server";
import Stripe from "stripe";
import { markEventProcessed } from "../../../src/idempotency";
import { getRedis } from "../../../src/redis";
import { getStripe, getWebhookSecret } from "../../../lib/stripe";

// Stripe SDK + ioredis require Node.js APIs — this route must NOT run on edge.
export const runtime = "nodejs";
// We read the raw body bytes for HMAC verification; no static analysis possible.
export const dynamic = "force-dynamic";

/**
 * POST /api/webhook — Stripe webhook receiver.
 *
 * Behavior (mirrors legacy Express handler):
 *   1. Verify Stripe-Signature header via HMAC-SHA256 with the webhook secret.
 *      Any mismatch → 400.
 *   2. SETNX guard on stripe:event:{id} with 24h TTL. Duplicate delivery →
 *      200 { duplicate: true } so Stripe stops retrying.
 *   3. Dispatch by event.type — log-only for the demo.
 *
 * IMPORTANT: the body must be read as the exact bytes Stripe signed. Using
 * req.text() (not req.json()) preserves this.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const sig = req.headers.get("stripe-signature");
  if (!sig) {
    return NextResponse.json(
      { error: "Missing stripe-signature header" },
      { status: 400 },
    );
  }

  const rawBody = await req.text();

  let event: Stripe.Event;
  try {
    const stripe = getStripe();
    const webhookSecret = getWebhookSecret();
    event = stripe.webhooks.constructEvent(rawBody, sig, webhookSecret);
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : "Signature verification failed";
    return NextResponse.json({ error: msg }, { status: 400 });
  }

  // Idempotency — Stripe may deliver the same event more than once.
  const redis = getRedis();
  const status = await markEventProcessed(redis, event.id);
  if (status === "duplicate") {
    return NextResponse.json({ received: true, duplicate: true });
  }

  switch (event.type) {
    case "payment_intent.succeeded": {
      const intent = event.data.object as Stripe.PaymentIntent;
      console.log(
        `[webhook] payment_intent.succeeded id=${intent.id} amount=${intent.amount}`,
      );
      break;
    }
    case "payment_intent.payment_failed": {
      const intent = event.data.object as Stripe.PaymentIntent;
      console.log(`[webhook] payment_intent.payment_failed id=${intent.id}`);
      break;
    }
    case "charge.refunded": {
      const charge = event.data.object as Stripe.Charge;
      console.log(`[webhook] charge.refunded id=${charge.id}`);
      break;
    }
    default:
      console.log(`[webhook] unhandled event type=${event.type}`);
  }

  return NextResponse.json({ received: true, eventId: event.id });
}
