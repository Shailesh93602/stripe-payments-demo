/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Keep server output — the webhook + payment handlers must run in Node.js
  // (not edge) so the Stripe SDK and ioredis work.
  output: "standalone",
};

module.exports = nextConfig;
