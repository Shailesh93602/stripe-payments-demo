import express, { type Request, type Response } from "express";
import morgan from "morgan";
import Stripe from "stripe";
import { handleWebhook } from "../src/webhook";
import { createPaymentIntent } from "../src/payments";

export function createApp(stripe: Stripe, webhookSecret: string) {
  const app = express();

  app.use(morgan("dev"));

  // Raw body required for Stripe signature verification — must come before json()
  app.post(
    "/webhook",
    express.raw({ type: "application/json" }),
    (req: Request, res: Response) => {
      void handleWebhook(req, res, stripe, webhookSecret);
    },
  );

  app.use(express.json());

  app.get("/health", (_req: Request, res: Response) => {
    res.json({ status: "ok" });
  });

  /**
   * POST /create-payment-intent
   * Body: { amountCents: number, currency: string, description: string, idempotencyKey: string }
   *
   * The idempotencyKey must be supplied by the client — typically a UUID tied to
   * the order/cart. Stripe guarantees the same PaymentIntent is returned for the
   * same key, so double-clicks or network retries never create duplicate charges.
   */
  app.post("/create-payment-intent", async (req: Request, res: Response) => {
    const { amountCents, currency, description, idempotencyKey } = req.body as {
      amountCents?: number;
      currency?: string;
      description?: string;
      idempotencyKey?: string;
    };

    if (!amountCents || !currency || !description || !idempotencyKey) {
      res.status(400).json({
        error:
          "amountCents, currency, description, idempotencyKey are required",
      });
      return;
    }

    try {
      const result = await createPaymentIntent(stripe, {
        amountCents,
        currency,
        description,
        idempotencyKey,
      });
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Payment failed";
      res.status(500).json({ error: msg });
    }
  });

  /**
   * POST /simulate-payment
   * Convenience endpoint for demos — generates the idempotency key server-side
   * so the demo UI doesn't need to supply one.
   */
  app.post("/simulate-payment", async (req: Request, res: Response) => {
    const {
      amountCents = 1000,
      currency = "usd",
      description = "Demo payment",
    } = req.body as {
      amountCents?: number;
      currency?: string;
      description?: string;
    };

    const idempotencyKey = `demo-${Date.now()}-${Math.random().toString(36).slice(2)}`;

    try {
      const result = await createPaymentIntent(stripe, {
        amountCents,
        currency,
        description,
        idempotencyKey,
      });
      res.json({ ...result, idempotencyKey });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Payment failed";
      res.status(500).json({ error: msg });
    }
  });

  return app;
}
