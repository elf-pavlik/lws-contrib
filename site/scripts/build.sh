#!/usr/bin/env bash
# Build command for Cloudflare Workers Builds (Git integration).
#
# Run from the repository root (the script enters site/ itself):
#   bash site/scripts/build.sh
#
# Workers Builds provides Node and uv (`uvx`); if used on a build image
# without uv, install the pinned LOKF toolkit with pipx or uv instead.
set -euo pipefail

cd "$(dirname "$0")/.." # site/

if ! command -v lokf >/dev/null 2>&1 && ! command -v uvx >/dev/null 2>&1; then
  if command -v pipx >/dev/null 2>&1; then
    pipx install 'lokf[build]==0.12.0'
    export PATH="$HOME/.local/bin:$PATH"
  else
    curl -LsSf https://astral.sh/uv/install.sh | sh
    export PATH="$HOME/.local/bin:$PATH"
  fi
fi

if command -v lokf >/dev/null 2>&1; then
  export LOKF_EXECUTABLE="$(command -v lokf)"
fi

npm ci
npm run build
