#!/usr/bin/env bash
#
# Run the headless browser E2E suite against the active Compose Grafana stack
# (Dev Profile or Production Profile) and write deterministic PNG screenshots
# into tests/e2e/screenshots/ (or SCREENSHOT_DIR). In Per-User OIDC Auth Mode
# (OIDC_ENABLED=true) it runs the two-user OIDC suite instead.
#
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=scripts/compose-lib.sh
. "$ROOT/scripts/compose-lib.sh"

compose_resolve_profile "${1:-}"

compose_load_env "$ROOT/deploy/compose/.env"
compose_prod_base_url

if [ "$PROFILE" = "prod" ]; then
  GRAFANA_URL="${BASE_URL}"
else
  GRAFANA_URL="http://127.0.0.1:${GRAFANA_PORT:-3000}"
fi

E2E_DIR="$ROOT/tests/e2e"
if [ ! -d "$E2E_DIR/node_modules/playwright-core" ] || [ ! -d "$E2E_DIR/node_modules/mqtt" ]; then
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

if [ "$PROFILE" = "prod" ] && [ "${OIDC_ENABLED:-false}" = "true" ]; then
  if [ "${OIDC_BUNDLED_IDP:-true}" != "true" ]; then
    echo "ERROR: the OIDC browser E2E signs in as the bundled Reference IdP's users (OIDC_BUNDLED_IDP=true)." >&2
    exit 1
  fi
  export DITTO_PASSWORD OIDC_ADMIN_USER_PASSWORD OIDC_ALICE_PASSWORD OIDC_BOB_PASSWORD
  exec node "$E2E_DIR/grafana-oidc-e2e.mjs"
fi

# Operator UX suite (#73) publishes Telemetry over MQTT: the Production Profile
# requires broker credentials, the Dev Profile allows anonymous local clients.
export MQTT_URL="mqtt://127.0.0.1:${MQTT_PORT:-1883}"
if [ "$PROFILE" = "prod" ]; then
  export MQTT_USERNAME MQTT_PASSWORD
else
  unset MQTT_USERNAME MQTT_PASSWORD
fi

node "$E2E_DIR/grafana-e2e.mjs"
node "$E2E_DIR/operator-ux-e2e.mjs"
if [ "$PROFILE" != "prod" ] && [ -f "$ROOT/deploy/compose/.example-hydro" ]; then
  HYDRO_PORTAL_URL="${HYDRO_PORTAL_URL:-http://127.0.0.1:${HYDRO_PORTAL_PORT:-8088}}" \
    node "$E2E_DIR/hydro-e2e.mjs"
fi
