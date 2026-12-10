#!/usr/bin/env bash
# 管理台 dev 挂载启动：Vite 直接跑源码，API 全部代理到本地 compose 栈。
# 默认后端 http://127.0.0.1:8082（control 容器）、http://127.0.0.1:8801（proxy 容器）。
# 用法：bash scripts/dev-web.sh [端口，默认 5175]
set -euo pipefail

PORT="${1:-5175}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

cd "$ROOT/web"
export MONKEYAI_DEV_BACKEND_URL="${MONKEYAI_DEV_BACKEND_URL:-http://127.0.0.1:8082}"
export MONKEYAI_DEV_API_URL="${MONKEYAI_DEV_API_URL:-http://127.0.0.1:8082}"
export MONKEYAI_DEV_GATEWAY_URL="${MONKEYAI_DEV_GATEWAY_URL:-http://127.0.0.1:8801}"

echo "管理台 dev: http://localhost:$PORT"
echo "  /api /oauth  -> $MONKEYAI_DEV_BACKEND_URL"
echo "  /v1 /mcp     -> $MONKEYAI_DEV_GATEWAY_URL"

exec pnpm dev --port "$PORT" --strictPort
