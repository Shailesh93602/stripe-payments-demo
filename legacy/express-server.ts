import "dotenv/config";
import Stripe from "stripe";
import { createApp } from "./express-app";

const stripeSecretKey = process.env.STRIPE_SECRET_KEY;
const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
const port = parseInt(process.env.PORT || "3002", 10);

if (!stripeSecretKey) {
  console.error("STRIPE_SECRET_KEY is required");
  process.exit(1);
}
if (!webhookSecret) {
  console.error("STRIPE_WEBHOOK_SECRET is required");
  process.exit(1);
}

const stripe = new Stripe(stripeSecretKey, { apiVersion: "2023-10-16" });
const app = createApp(stripe, webhookSecret);

app.listen(port, () => {
  console.log(`stripe-payments-demo running on http://localhost:${port}`);
});
