import Stripe from 'stripe';
import { withRetry, DEFAULT_RETRY_OPTIONS } from './retry';

export interface CreatePaymentParams {
  amountCents: number;
  currency: string;
  description: string;
  /** Caller-supplied idempotency key — must be stable across retries */
  idempotencyKey: string;
}

export interface PaymentResult {
  id: string;
  status: Stripe.PaymentIntent.Status;
  clientSecret: string | null;
  amount: number;
  currency: string;
}

/**
 * Creates a Stripe PaymentIntent with:
 *   1. An idempotency key — safe to call multiple times; Stripe returns
 *      the same PaymentIntent for the same key within 24 hours.
 *   2. Exponential-backoff retry — transparent to the caller.
 *      Network blips and Stripe 5xx errors are retried up to 4 times.
 *      Card declines (402) and bad requests (400) are NOT retried.
 */
export async function createPaymentIntent(
  stripe: Stripe,
  params: CreatePaymentParams,
): Promise<PaymentResult> {
  const intent = await withRetry(
    () =>
      stripe.paymentIntents.create(
        {
          amount: params.amountCents,
          currency: params.currency,
          description: params.description,
          automatic_payment_methods: { enabled: true },
        },
        { idempotencyKey: params.idempotencyKey },
      ),
    DEFAULT_RETRY_OPTIONS,
  );

  return {
    id: intent.id,
    status: intent.status,
    clientSecret: intent.client_secret,
    amount: intent.amount,
    currency: intent.currency,
  };
}
