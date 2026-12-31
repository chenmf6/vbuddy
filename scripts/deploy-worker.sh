#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

if [ ! -f .env ] && [ -z "${DATABASE_URL:-}" ]; then
  echo "[deploy-worker] 未找到 .env，请先复制模板并填写：" >&2
  echo "  cp .env.cloud.example .env" >&2
  exit 1
fi

# 从 .env 读取（不覆盖已注入的环境变量，适配 Fly/Railway）
if [ -f .env ]; then
  set -a
  # shellcheck disable=SC1091
  source .env
  set +a
fi

case "${DATABASE_URL:-}" in
  *":6543/"*) echo "[deploy-worker] 禁止 Transaction Pooler(6543)，请改用 Session Pooler(5432)" >&2; exit 1 ;;
esac

case "${API_BASE:-}" in
  */api) ;;
  *) echo "[deploy-worker] API_BASE 必须以 /api 结尾（Next Route Handlers 挂载在 /api/*），当前：${API_BASE:-<empty>}" >&2; exit 1 ;;
esac

for key in SUPABASE_URL SUPABASE_PUBLISHABLE_KEY; do
  if [ -z "${!key:-}" ]; then
    echo "[deploy-worker] 缺少 ${key}" >&2
    exit 1
  fi
done

echo "[deploy-worker] 启动常驻 Node Worker + ffmpeg..."
docker compose -f docker-compose.worker.yml up -d --build
echo "[deploy-worker] 查看日志：docker compose -f docker-compose.worker.yml logs -f"
