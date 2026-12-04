import type { NextConfig } from "next";

const config: NextConfig = {
  poweredByHeader: false,
  // Headless Chrome for rendering flyers runs as plain Node packages, not bundled.
  serverExternalPackages: ["@sparticuz/chromium", "puppeteer-core"],
  // Chrome itself ships as compressed files in @sparticuz/chromium/bin, which the build's
  // file tracing cannot see (they are not JavaScript), so name them for the routes that render.
  outputFileTracingIncludes: {
    "/api/studio/download": ["./node_modules/@sparticuz/chromium/bin/**"],
    "/api/studio/review": ["./node_modules/@sparticuz/chromium/bin/**"],
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
    ];
  },
};

export default config;
