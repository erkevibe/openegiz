#!/usr/bin/env bash
# Run the Extended API Jest integration suite against a running Dev Profile
# Docker Compose stack (`make up`).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$ROOT/deploy/compose/.env"

if [ ! -f "$ENV_FILE" ]; then
  echo "ERROR: $ENV_FILE not found. Start the Compose stack with 'make up' first." >&2
  exit 1
fi

set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a

HOST="${EXTENDED_API_TEST_HOST:-127.0.0.1}"
PORT="${EXTENDED_API_PORT:-8085}"
DITTO_URI_THINGS="${DITTO_URI_THINGS:-http://127.0.0.1:${DITTO_PORT:-8080}}"

export HOST
export PORT
export DITTO_URI_THINGS
export DITTO_USERNAME_API="ditto"
export DITTO_PASSWORD_API="${DITTO_PASSWORD}"
export DITTO_USERNAME_DEVOPS="devops"
export DITTO_PASSWORD_DEVOPS="${DITTO_DEVOPS_PASSWORD}"
export TEST_POLICY_ID="default:basic_policy"

cd "$ROOT/services/extended-api"
[ -x node_modules/.bin/jest ] || yarn install --frozen-lockfile
yarn test:integration --runInBand
