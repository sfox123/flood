import type { NextConfig } from "next";

// Cesium is served as a prebuilt static bundle from /public/cesium (see
// scripts/copy-cesium.mjs) and loaded at runtime, so it never goes through the
// bundler. That keeps both Turbopack and webpack builds simple.
const nextConfig: NextConfig = {
  reactStrictMode: false, // the Cesium viewer is an imperative singleton
  // ship local data files (EM-DAT export, hydrographs...) with the API routes
  outputFileTracingIncludes: { "/api/**/*": ["./data/**/*"] },
  async headers() {
    return [
      {
        source: "/cesium/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
    ];
  },
};

export default nextConfig;
