import request from 'supertest';
import Stripe from 'stripe';
import { createApp } from '../app';
import * as payments from '../payments';

jest.mock('../payments');
jest.mock('../redis', () => ({ getRedis: jest.fn() }));
jest.mock('../idempotency', () => ({
  markEventProcessed: jest.fn().mockResolvedValue('new'),
}));

const mockCreatePaymentIntent = payments.createPaymentIntent as jest.MockedFunction<typeof payments.createPaymentIntent>;

function makeApp() {
  const stripe = new Stripe('sk_test_dummy', { apiVersion: '2023-10-16' });
  return createApp(stripe, 'whsec_test');
}

describe('GET /health', () => {
  it('returns 200 with status ok', async () => {
    const res = await request(makeApp()).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });
});

describe('POST /create-payment-intent', () => {
  beforeEach(() => jest.clearAllMocks());

  it('returns 400 when required fields are missing', async () => {
    const res = await request(makeApp())
      .post('/create-payment-intent')
      .send({ amountCents: 1000 });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/required/);
  });

  it('returns payment intent on valid request', async () => {
    mockCreatePaymentIntent.mockResolvedValue({
      id: 'pi_123',
      status: 'requires_payment_method',
      clientSecret: 'secret_abc',
      amount: 1000,
      currency: 'usd',
    });

    const res = await request(makeApp())
      .post('/create-payment-intent')
      .send({
        amountCents: 1000,
        currency: 'usd',
        description: 'Test',
        idempotencyKey: 'key_abc',
      });

    expect(res.status).toBe(200);
    expect(res.body.id).toBe('pi_123');
    expect(res.body.clientSecret).toBe('secret_abc');
  });

  it('returns 500 when payment creation fails', async () => {
    mockCreatePaymentIntent.mockRejectedValue(new Error('Stripe down'));

    const res = await request(makeApp())
      .post('/create-payment-intent')
      .send({
        amountCents: 1000,
        currency: 'usd',
        description: 'Fail test',
        idempotencyKey: 'key_fail',
      });

    expect(res.status).toBe(500);
    expect(res.body.error).toBe('Stripe down');
  });
});

describe('POST /simulate-payment', () => {
  beforeEach(() => jest.clearAllMocks());

  it('generates idempotency key and returns result', async () => {
    mockCreatePaymentIntent.mockResolvedValue({
      id: 'pi_sim',
      status: 'requires_payment_method',
      clientSecret: 'sim_secret',
      amount: 1000,
      currency: 'usd',
    });

    const res = await request(makeApp()).post('/simulate-payment').send({});

    expect(res.status).toBe(200);
    expect(res.body.id).toBe('pi_sim');
    expect(typeof res.body.idempotencyKey).toBe('string');
    expect(res.body.idempotencyKey).toMatch(/^demo-/);
  });

  it('uses default amountCents=1000 and currency=usd', async () => {
    mockCreatePaymentIntent.mockResolvedValue({
      id: 'pi_default',
      status: 'requires_payment_method',
      clientSecret: null,
      amount: 1000,
      currency: 'usd',
    });

    await request(makeApp()).post('/simulate-payment').send({});

    expect(mockCreatePaymentIntent).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ amountCents: 1000, currency: 'usd' }),
    );
  });
});
