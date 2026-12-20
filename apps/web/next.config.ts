import type { NextConfig } from "next";

const internalApiBase = (
  process.env.ATLAS_INTERNAL_API_BASE_URL ?? "http://localhost:8000/api/v1"
).replace(/\/+$/, "");

const nextConfig: NextConfig = {
  transpilePackages: ["@atlas/shared-types"],
  experimental: {
    proxyTimeout: 120_000,
  },
  async rewrites() {
    return [
      {
        source: "/api/v1/:path*",
        destination: `${internalApiBase}/:path*`,
      },
    ];
  },
};

export default nextConfig;
