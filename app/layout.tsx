import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "stripe-payments-demo",
  description:
    "Stripe webhook idempotency + payment intent retry demo (Next.js 16 App Router).",
};

export default function RootLayout({
  children,
}: {
  children: ReactNode;
}): ReactNode {
  return (
    <html lang="en">
      <body
        style={{
          fontFamily:
            "ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, sans-serif",
          margin: 0,
          padding: 0,
          background: "#0b0d12",
          color: "#e5e7eb",
        }}
      >
        {children}
      </body>
    </html>
  );
}
