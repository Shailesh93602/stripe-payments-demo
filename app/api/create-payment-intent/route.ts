import { NextRequest, NextResponse } from "next/server";
import { createPaymentIntent } from "../../../src/payments";
import { getStripe } from "../../../lib/stripe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/create-payment-intent
 * Body: { amountCents: number, currency: string, description: string, idempotencyKey: string }
 *
 * The idempotencyKey must be supplied by the client — typically a UUID tied to
 * the order/cart. Stripe guarantees the same PaymentIntent is returned for the
 * same key, so double-clicks or network retries never create duplicate charges.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  let body: {
    amountCents?: number;
    currency?: string;
    description?: string;
    idempotencyKey?: string;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "invalid JSON body" }, { status: 400 });
  }

  const { amountCents, currency, description, idempotencyKey } = body;

  if (!amountCents || !currency || !description || !idempotencyKey) {
    return NextResponse.json(
      {
        error:
          "amountCents, currency, description, idempotencyKey are required",
      },
      { status: 400 },
    );
  }

  try {
    const stripe = getStripe();
    const result = await createPaymentIntent(stripe, {
      amountCents,
      currency,
      description,
      idempotencyKey,
    });
    return NextResponse.json(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Payment failed";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
