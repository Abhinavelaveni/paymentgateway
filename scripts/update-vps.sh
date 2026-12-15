#!/usr/bin/env bash
# Update a VPS deployment (CloudPanel or any PM2 host): pull, install, build, reload.
# Run as the site user from the site folder:  bash scripts/update-vps.sh
set -euo pipefail
cd "$(dirname "$0")/.."

[ -f .env ] || { echo "Missing .env. Create it first (see docs/DEPLOY_CLOUDPANEL.md)."; exit 1; }

git pull --ff-only
# --include=dev: the TypeScript compiler and Next.js build tools are dev dependencies.
npm ci --include=dev
npm run build
npm run build -w @HPG/web

if pm2 describe hpg-pg >/dev/null 2>&1; then
  pm2 reload ecosystem.config.cjs --update-env
else
  pm2 start ecosystem.config.cjs
fi
pm2 save
echo "Done. Check: curl -fsS http://127.0.0.1:\${PORT:-3000}/health"
