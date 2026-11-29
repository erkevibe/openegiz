#!/usr/bin/env bash
#
# Run the headless browser E2E suite against the active Compose Grafana stack
# (Dev Profile or Production Profile) and write deterministic PNG screenshots
# into tests/e2e/screenshots/ (or SCREENSHOT_DIR).
#
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=scripts/compose-lib.sh
. "$ROOT/scripts/compose-lib.sh"

compose_resolve_profile "${1:-}"

# shellcheck disable=SC1091
set -a; . "$ROOT/deploy/compose/.env"; set +a
compose_prod_base_url

if [ "$PROFILE" = "prod" ]; then
  GRAFANA_URL="${BASE_URL}"
else
  GRAFANA_URL="http://127.0.0.1:${GRAFANA_PORT:-3000}"
fi

E2E_DIR="$ROOT/tests/e2e"
if [ ! -d "$E2E_DIR/node_modules/playwright-core" ]; then
  (cd "$E2E_DIR" && npm install --no-audit --no-fund)
fi

SCREENSHOT_DIR="${SCREENSHOT_DIR:-$E2E_DIR/screenshots}"
export GRAFANA_URL
export GRAFANA_USER="admin"
export GRAFANA_PASSWORD="$GRAFANA_ADMIN_PASSWORD"
export SCREENSHOT_DIR
# Snap-packaged Chromium on Ubuntu cannot create profile locks under hidden
# directories; ensure Playwright creates its ephemeral profile under /tmp.
export TMPDIR="/tmp"

exec node "$E2E_DIR/grafana-e2e.mjs"
