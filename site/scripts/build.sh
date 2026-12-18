#!/usr/bin/env bash
# Build command for Cloudflare Workers Builds (Git integration).
#
# Run from the repository root (the script enters site/ itself):
#   bash site/scripts/build.sh
set -euo pipefail

cd "$(dirname "$0")/.." # site/

npm ci
npm run build
