import type { NextConfig } from "next";

// Baseline security headers applied to every response. The CSP intentionally allows
// 'unsafe-inline'/'unsafe-eval' for scripts so Next.js hydration is not broken; it still
// blocks external script/object sources, framing, and base-tag/form hijacking. Tighten
// script-src with per-request nonces behind a reverse proxy for a stricter production CSP.
const contentSecurityPolicy = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  "frame-src 'self' blob:",
  "img-src 'self' data: blob:",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
  "connect-src 'self'",
  "font-src 'self' data:",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: contentSecurityPolicy },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), interest-cohort=()" },
  { key: "X-DNS-Prefetch-Control", value: "off" },
  // Honoured only over HTTPS; harmless on plain HTTP during local development.
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
];

const nextConfig: NextConfig = {
  serverExternalPackages: ["xlsx"],
  // Allow the dev client bundle/HMR to load when the app is opened via 127.0.0.1
  // (not just localhost). Without this, Next.js blocks /_next dev resources with a
  // 403 and the login form never hydrates. Dev-only; has no effect on production.
  allowedDevOrigins: ["127.0.0.1"],
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      { source: "/payment-requests/:path*", headers: [
        { key: "Content-Security-Policy", value: contentSecurityPolicy.replace("frame-ancestors 'none'", "frame-ancestors 'self'") },
        { key: "X-Frame-Options", value: "SAMEORIGIN" },
      ] },
      { source: "/api/payment-documents/:id", headers: [
        { key: "Content-Security-Policy", value: contentSecurityPolicy.replace("frame-ancestors 'none'", "frame-ancestors 'self'") },
        { key: "X-Frame-Options", value: "SAMEORIGIN" },
      ] },
    ];
  },
  experimental: {
    // The build cache (on by default since Next 16.3) reused stale CSS after globals.css changed,
    // locally and on Railway, which restores .next/cache between builds. Always build fresh.
    turbopackFileSystemCacheForBuild: false,
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
