#!/usr/bin/env bash
# Print where the compose stack can be reached and how to log in.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=scripts/compose-lib.sh
. "$ROOT/scripts/compose-lib.sh"

compose_resolve_profile "${1:-}"
compose_load_env "$ROOT/deploy/compose/.env"

if [ "$PROFILE" = "prod" ]; then
  compose_prod_base_url
  cat <<TXT

OpenEgiz Production Profile is up (TLS: ${CADDY_TLS:-internal}).

  Grafana        $BASE_URL                     admin / $GRAFANA_ADMIN_PASSWORD
  Ditto API      $BASE_URL/ditto/api/2         ditto / $DITTO_PASSWORD   (devops / $DITTO_DEVOPS_PASSWORD)
  Ditto WS       wss://${DOMAIN}${PORT_SUFFIX}/ditto/ws/2
  3D Scene       $BASE_URL/build/<file>        (files from ./build/)
  MQTT           tcp://$DOMAIN:$MQTT_PORT  $MQTT_USERNAME / $MQTT_PASSWORD
TXT
  if [ "${MQTTS_ENABLED:-false}" = "true" ]; then
    printf '  MQTTS          ssl://%s:%s  %s / %s\n' "$DOMAIN" "${MQTTS_PORT:-8883}" "$MQTT_USERNAME" "$MQTT_PASSWORD"
  fi
  if [ "${OIDC_ENABLED:-false}" = "true" ]; then
    printf '\n  Per-User OIDC  sign in to Grafana with "OpenEgiz SSO", issuer %s\n' "$OIDC_ISSUER"
    if [ "${OIDC_BUNDLED_IDP:-true}" = "true" ]; then
      printf '  Keycloak       http://keycloak.localhost:%s     admin (KEYCLOAK_ADMIN_PASSWORD in deploy/compose/.env)\n' "${KEYCLOAK_PORT:-8180}"
      cat <<'TXT'
  Users          oe-admin, alice, bob           (OIDC_ADMIN_USER_PASSWORD, OIDC_ALICE_PASSWORD,
                                                 OIDC_BOB_PASSWORD in deploy/compose/.env)
TXT
    fi
    echo "  The local Grafana admin is for break-glass administration only: it sees no Twins."
  fi
  cat <<TXT

  Internal-only (no host ports): MongoDB, TimescaleDB, Extended API.

Credentials live in deploy/compose/.env. Check everything with: make smoke
TXT
else
  H="${OPENEGIZ_PUBLIC_HOST:-localhost}"
  cat <<TXT

OpenEgiz is up.

  Grafana        http://$H:$GRAFANA_PORT        admin / $GRAFANA_ADMIN_PASSWORD
  Ditto API      http://$H:$DITTO_PORT/api/2    ditto / $DITTO_PASSWORD   (devops / $DITTO_DEVOPS_PASSWORD)
  Extended API   http://$H:$EXTENDED_API_PORT
  TimescaleDB    postgresql://$H:$TIMESCALEDB_PORT/openegiz   postgres / $TIMESCALEDB_PASSWORD   (read-only: openegiz_reader / $TELEMETRY_READER_PASSWORD)
  MQTT           tcp://$H:$MQTT_PORT
  Unity WebGL    http://$H:$UNITY_PORT/build/<file>   (files from ./build/)

Credentials live in deploy/compose/.env. Check everything with: make smoke
TXT
fi
