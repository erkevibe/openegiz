#!/usr/bin/env bash
#
# Run the headless Playwright browser E2E suite against the running OpenEgiz
# Hydro Portal and write deterministic PNG screenshots into
# tests/e2e/screenshots/ (or SCREENSHOT_DIR).
#
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=scripts/compose-lib.sh
. "$ROOT/scripts/compose-lib.sh"

if [ -f "$ROOT/deploy/compose/.env" ]; then
  compose_load_env "$ROOT/deploy/compose/.env"
fi

E2E_DIR="$ROOT/tests/e2e"
if [ ! -d "$E2E_DIR/node_modules/playwright-core" ]; then
  (cd "$E2E_DIR" && npm install --no-audit --no-fund)
fi

HYDRO_PORTAL_URL="${HYDRO_PORTAL_URL:-http://127.0.0.1:${HYDRO_PORTAL_PORT:-8088}}"
SCREENSHOT_DIR="${SCREENSHOT_DIR:-$E2E_DIR/screenshots}"
export HYDRO_PORTAL_URL
export SCREENSHOT_DIR
# Snap-packaged Chromium on Ubuntu cannot create profile locks under hidden
# directories; ensure Playwright creates its ephemeral profile under /tmp.
export TMPDIR="/tmp"

exec node "$E2E_DIR/hydro-e2e.mjs"
