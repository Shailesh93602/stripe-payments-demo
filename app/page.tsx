import type { ReactNode } from "react";

export default function HomePage(): ReactNode {
  return (
    <main
      style={{
        maxWidth: 780,
        margin: "0 auto",
        padding: "3rem 1.5rem",
        lineHeight: 1.6,
      }}
    >
      <h1 style={{ fontSize: "2rem", marginBottom: "0.25rem" }}>
        stripe-payments-demo
      </h1>
      <p style={{ opacity: 0.75, marginTop: 0 }}>
        Stripe webhook idempotency and payment intent retry patterns, ported to
        Next.js 16 App Router for Vercel deploy.
      </p>

      <h2 style={{ marginTop: "2rem" }}>Endpoints</h2>
      <ul>
        <li>
          <code>POST /api/webhook</code> — Stripe webhook receiver. Verifies
          Stripe-Signature via HMAC-SHA256, then Redis SETNX guard with a 24h
          TTL on <code>stripe:event:&#123;id&#125;</code>.
        </li>
        <li>
          <code>POST /api/create-payment-intent</code> — Caller-supplied
          idempotencyKey. Exponential-backoff retry on 5xx / network errors; no
          retry on 4xx card declines.
        </li>
        <li>
          <code>POST /api/simulate-payment</code> — Demo helper; server
          generates the idempotencyKey.
        </li>
        <li>
          <code>GET /api/health</code> — liveness probe.
        </li>
      </ul>

      <h2 style={{ marginTop: "2rem" }}>Sequence</h2>
      <pre
        style={{
          background: "#111827",
          color: "#e5e7eb",
          padding: "1rem",
          borderRadius: 8,
          overflowX: "auto",
          fontSize: 13,
        }}
      >{`Stripe -> POST /api/webhook
  verify Stripe-Signature (HMAC-SHA256)
    invalid -> 400
    valid   -> SETNX stripe:event:{id} EX 86400
                duplicate -> 200 { duplicate: true }
                new       -> dispatch by event.type -> 200`}</pre>

      <p style={{ marginTop: "2rem", opacity: 0.7, fontSize: 14 }}>
        Source:{" "}
        <a
          href="https://github.com/Shailesh93602/stripe-payments-demo"
          target="_blank"
          rel="noopener noreferrer"
          style={{ color: "#93c5fd" }}
        >
          github.com/Shailesh93602/stripe-payments-demo
        </a>
      </p>
    </main>
  );
}
