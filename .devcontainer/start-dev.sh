#!/usr/bin/env bash
set -euo pipefail
cd /workspaces/vbuddy

if curl -fsS --noproxy '*' http://127.0.0.1:4000/health >/dev/null 2>&1; then
  echo "[vbuddy] services already running"
  exit 0
fi

nohup pnpm dev > /tmp/vbuddy-dev.log 2>&1 &
echo "[vbuddy] starting api + worker + web (log: /tmp/vbuddy-dev.log)"

for _ in $(seq 1 90); do
  if curl -fsS --noproxy '*' http://127.0.0.1:3000/api/health >/dev/null 2>&1; then
    echo "[vbuddy] ready: open forwarded port 3000"
    exit 0
  fi
  sleep 1
done

echo "[vbuddy] startup timed out; last log lines:" >&2
tail -n 40 /tmp/vbuddy-dev.log >&2 || true
exit 1
