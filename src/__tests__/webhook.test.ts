import request from "supertest";
import Stripe from "stripe";
import { createApp } from "../app";
import * as idempotency from "../idempotency";
import * as redisModule from "../redis";
import type { Redis } from "ioredis";

jest.mock("../redis");
jest.mock("../idempotency");

const mockMarkEventProcessed =
  idempotency.markEventProcessed as jest.MockedFunction<
    typeof idempotency.markEventProcessed
  >;
const mockGetRedis = redisModule.getRedis as jest.MockedFunction<
  typeof redisModule.getRedis
>;

const WEBHOOK_SECRET = "whsec_test_secret";

function makeStripe() {
  const stripe = new Stripe("sk_test_dummy", { apiVersion: "2023-10-16" });
  return stripe;
}

function makeSignedPayload(
  stripe: Stripe,
  payload: object,
): { rawBody: string; sig: string } {
  const rawBody = JSON.stringify(payload);
  const timestamp = Math.floor(Date.now() / 1000);
  const sig = stripe.webhooks.generateTestHeaderString({
    payload: rawBody,
    secret: WEBHOOK_SECRET,
    timestamp,
  });
  return { rawBody, sig };
}

describe("POST /webhook", () => {
  let stripe: Stripe;
  let app: ReturnType<typeof createApp>;
  const fakeRedis = {} as Redis;

  beforeEach(() => {
    jest.clearAllMocks();
    stripe = makeStripe();
    app = createApp(stripe, WEBHOOK_SECRET);
    mockGetRedis.mockReturnValue(fakeRedis);
    mockMarkEventProcessed.mockResolvedValue("new");
  });

  it("returns 400 when stripe-signature header is missing", async () => {
    const res = await request(app)
      .post("/webhook")
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ id: "evt_1" }));
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Missing stripe-signature/);
  });

  it("returns 400 when signature verification fails", async () => {
    const res = await request(app)
      .post("/webhook")
      .set("Content-Type", "application/json")
      .set("stripe-signature", "bad_sig")
      .send(JSON.stringify({ id: "evt_1" }));
    expect(res.status).toBe(400);
  });

  it("returns 200 and processes a payment_intent.succeeded event", async () => {
    const payload = {
      id: "evt_pi_succeeded",
      type: "payment_intent.succeeded",
      data: { object: { id: "pi_123", amount: 1000, status: "succeeded" } },
    };
    const { rawBody, sig } = makeSignedPayload(stripe, payload);

    const res = await request(app)
      .post("/webhook")
      .set("Content-Type", "application/json")
      .set("stripe-signature", sig)
      .send(rawBody);

    expect(res.status).toBe(200);
    expect(res.body.received).toBe(true);
    expect(res.body.eventId).toBe("evt_pi_succeeded");
    expect(mockMarkEventProcessed).toHaveBeenCalledWith(
      fakeRedis,
      "evt_pi_succeeded",
    );
  });

  it("returns 200 with duplicate:true and skips processing for seen events", async () => {
    mockMarkEventProcessed.mockResolvedValue("duplicate");

    const payload = {
      id: "evt_dup",
      type: "payment_intent.succeeded",
      data: { object: { id: "pi_456", amount: 500 } },
    };
    const { rawBody, sig } = makeSignedPayload(stripe, payload);

    const res = await request(app)
      .post("/webhook")
      .set("Content-Type", "application/json")
      .set("stripe-signature", sig)
      .send(rawBody);

    expect(res.status).toBe(200);
    expect(res.body.duplicate).toBe(true);
    // markEventProcessed was called but business logic was skipped
    expect(mockMarkEventProcessed).toHaveBeenCalledTimes(1);
  });

  it("handles payment_intent.payment_failed", async () => {
    const payload = {
      id: "evt_pi_failed",
      type: "payment_intent.payment_failed",
      data: { object: { id: "pi_failed" } },
    };
    const { rawBody, sig } = makeSignedPayload(stripe, payload);
    const res = await request(app)
      .post("/webhook")
      .set("Content-Type", "application/json")
      .set("stripe-signature", sig)
      .send(rawBody);
    expect(res.status).toBe(200);
    expect(res.body.received).toBe(true);
  });

  it("handles unknown event types gracefully", async () => {
    const payload = {
      id: "evt_unknown",
      type: "customer.created",
      data: { object: {} },
    };
    const { rawBody, sig } = makeSignedPayload(stripe, payload);
    const res = await request(app)
      .post("/webhook")
      .set("Content-Type", "application/json")
      .set("stripe-signature", sig)
      .send(rawBody);
    expect(res.status).toBe(200);
  });
});
