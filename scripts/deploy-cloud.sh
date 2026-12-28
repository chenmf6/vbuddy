#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

echo "[deploy-cloud] 检查前置配置..."
if grep -q "REPLACE_WITH_HYPERDRIVE_ID" apps/web/wrangler.jsonc; then
  echo "[deploy-cloud] 请先在 apps/web/wrangler.jsonc 填入真实 Hyperdrive ID：" >&2
  echo "  npx wrangler hyperdrive create vbuddy-db --connection-string='<Supabase Session Pooler URL>'" >&2
  exit 1
fi

echo "[deploy-cloud] 构建并部署 Cloudflare Workers（Next Web + API + SSE）..."
pnpm --filter @vbuddy/web deploy:cf

echo ""
echo "[deploy-cloud] Cloudflare 侧完成。接下来在常驻 Node 宿主启动 Worker + ffmpeg："
echo "  cp .env.cloud.example .env   # 填入 Supabase Session Pooler / API_BASE / SUPABASE_*"
echo "  docker compose -f docker-compose.worker.yml up -d --build"
