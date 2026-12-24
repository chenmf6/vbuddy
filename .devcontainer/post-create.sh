#!/usr/bin/env bash
set -euo pipefail
cd /workspaces/vbuddy

echo "[vbuddy] waiting for postgres..."
for _ in $(seq 1 30); do
  if node -e "const net=require('net');const s=net.connect(5432,'postgres',()=>{s.end();process.exit(0)});s.on('error',()=>process.exit(1))"; then
    break
  fi
  sleep 1
done

corepack enable 2>/dev/null || sudo -n corepack enable 2>/dev/null || true
echo "[vbuddy] installing dependencies..."
pnpm install --frozen-lockfile
echo "[vbuddy] migrating database..."
pnpm db:migrate
echo "[vbuddy] typecheck + build..."
pnpm typecheck
pnpm build
echo "[vbuddy] devcontainer ready"
