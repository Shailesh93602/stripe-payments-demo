import type { Request, Response } from "express";
import Stripe from "stripe";
import { markEventProcessed } from "./idempotency";
import { getRedis } from "./redis";

/**
 * Stripe sends webhooks with a `Stripe-Signature` header.
 * We verify it with the webhook secret before processing — this prevents
 * replay attacks from arbitrary POST requests.
 *
 * Raw body is required for signature verification. Must be used with
 * `express.raw({ type: 'application/json' })` on this route.
 */
export async function handleWebhook(
  req: Request,
  res: Response,
  stripe: Stripe,
  webhookSecret: string,
): Promise<void> {
  const sig = req.headers["stripe-signature"];

  if (!sig || typeof sig !== "string") {
    res.status(400).json({ error: "Missing stripe-signature header" });
    return;
  }

  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(
      req.body as Buffer,
      sig,
      webhookSecret,
    );
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : "Signature verification failed";
    res.status(400).json({ error: msg });
    return;
  }

  // ── Idempotency guard ───────────────────────────────────────────────────
  // Stripe may deliver the same event more than once (network retries, at-least-once
  // guarantee). We use Redis SETNX to ensure we process each event exactly once.
  const redis = getRedis();
  const status = await markEventProcessed(redis, event.id);

  if (status === "duplicate") {
    // Acknowledge without reprocessing — Stripe expects a 2xx or it retries
    res.status(200).json({ received: true, duplicate: true });
    return;
  }

  // ── Event dispatch ──────────────────────────────────────────────────────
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

  res.status(200).json({ received: true, eventId: event.id });
}
