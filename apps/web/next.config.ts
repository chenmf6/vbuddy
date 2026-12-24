import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // 同源代理到 Fastify API：本地与 Codespaces/DevContainer 均无需关心转发域名与 CORS
  async rewrites() {
    return [
      {
        source: "/api/:path*",
        destination: `${process.env.API_INTERNAL ?? "http://127.0.0.1:4000"}/:path*`,
      },
    ];
  },
};

export default nextConfig;
