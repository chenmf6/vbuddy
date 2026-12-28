import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // API 已合并进 Next Route Handlers（/api/*），本地与 Cloudflare Workers 均同源直连，无需 rewrite
  turbopack: {
    // @langchain/core -> langsmith 含 optional import("ws")，Workers 无 ws，走 stub 回退 HTTP
    resolveAlias: {
      ws: "./lib/ws-stub.ts",
    },
  },
};

export default nextConfig;
