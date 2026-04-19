import { NextRequest, NextResponse } from "next/server";
import { createPaymentIntent } from "../../../src/payments";
import { getStripe } from "../../../lib/stripe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/simulate-payment
 * Convenience endpoint for demos — generates the idempotency key server-side
 * so the demo UI doesn't need to supply one.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  let body: {
    amountCents?: number;
    currency?: string;
    description?: string;
  } = {};
  try {
    // An empty body is valid here — all fields have defaults.
    body = (await req.json().catch(() => ({}))) as typeof body;
  } catch {
    body = {};
  }

  const {
    amountCents = 1000,
    currency = "usd",
    description = "Demo payment",
  } = body;

  const idempotencyKey = `demo-${Date.now()}-${Math.random().toString(36).slice(2)}`;

  try {
    const stripe = getStripe();
    const result = await createPaymentIntent(stripe, {
      amountCents,
      currency,
      description,
      idempotencyKey,
    });
    return NextResponse.json({ ...result, idempotencyKey });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Payment failed";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
