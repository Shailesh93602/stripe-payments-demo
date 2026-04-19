import Stripe from 'stripe';
import { createPaymentIntent } from '../payments';

function makeStripeMock(overrides: Partial<Stripe.PaymentIntent> = {}) {
  const base: Partial<Stripe.PaymentIntent> = {
    id: 'pi_test_123',
    status: 'requires_payment_method',
    client_secret: 'pi_test_123_secret_abc',
    amount: 1000,
    currency: 'usd',
    ...overrides,
  };

  return {
    paymentIntents: {
      create: jest.fn().mockResolvedValue(base),
    },
  } as unknown as Stripe;
}

describe('createPaymentIntent', () => {
  it('creates a payment intent and returns normalized result', async () => {
    const stripe = makeStripeMock();
    const result = await createPaymentIntent(stripe, {
      amountCents: 1000,
      currency: 'usd',
      description: 'Test payment',
      idempotencyKey: 'idem_key_abc',
    });

    expect(result).toEqual({
      id: 'pi_test_123',
      status: 'requires_payment_method',
      clientSecret: 'pi_test_123_secret_abc',
      amount: 1000,
      currency: 'usd',
    });
  });

  it('passes idempotency key to stripe.paymentIntents.create', async () => {
    const stripe = makeStripeMock();
    await createPaymentIntent(stripe, {
      amountCents: 500,
      currency: 'eur',
      description: 'Idempotent payment',
      idempotencyKey: 'unique_key_xyz',
    });

    expect(stripe.paymentIntents.create).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 500, currency: 'eur' }),
      { idempotencyKey: 'unique_key_xyz' },
    );
  });

  it('retries on 500 and returns on success', async () => {
    const serverErr = Object.assign(new Error('Internal server error'), { statusCode: 500 });
    const stripe = {
      paymentIntents: {
        create: jest.fn()
          .mockRejectedValueOnce(serverErr)
          .mockResolvedValue({
            id: 'pi_retry',
            status: 'requires_payment_method',
            client_secret: 'secret',
            amount: 2000,
            currency: 'usd',
          }),
      },
    } as unknown as Stripe;

    // Use very small delays so the test is fast
    const { createPaymentIntent: createPayment } = await import('../payments');
    const result = await createPayment(stripe, {
      amountCents: 2000,
      currency: 'usd',
      description: 'Retry test',
      idempotencyKey: 'retry_key',
    });

    expect(result.id).toBe('pi_retry');
    expect(stripe.paymentIntents.create).toHaveBeenCalledTimes(2);
  });

  it('does NOT retry on 402 card declined error', async () => {
    const cardErr = Object.assign(new Error('card declined'), { statusCode: 402 });
    const stripe = {
      paymentIntents: {
        create: jest.fn().mockRejectedValue(cardErr),
      },
    } as unknown as Stripe;

    await expect(
      createPaymentIntent(stripe, {
        amountCents: 1000,
        currency: 'usd',
        description: 'Declined',
        idempotencyKey: 'decline_key',
      }),
    ).rejects.toThrow('card declined');

    expect(stripe.paymentIntents.create).toHaveBeenCalledTimes(1);
  });

  it('returns null clientSecret when intent has no client_secret', async () => {
    const stripe = makeStripeMock({ client_secret: null });
    const result = await createPaymentIntent(stripe, {
      amountCents: 500,
      currency: 'usd',
      description: 'No secret',
      idempotencyKey: 'key_no_secret',
    });
    expect(result.clientSecret).toBeNull();
  });
});
