#!/usr/bin/env bash
# Per-User OIDC Auth Mode checks (ADR-0010), sourced by compose-smoke.sh when
# the running Production Profile stack has OIDC_ENABLED=true. Every check uses
# real Reference IdP tokens against real Ditto Policies.
#
# The caller provides pass, fail, check, curl_get, ditto_http, COMPOSE,
# CURL_TLS_ARGS, DITTO (Ditto through Caddy), GRAFANA and OVEN_CLEANUP (Twins to
# delete on exit), plus the values from deploy/compose/.env.
# The checks that sign in need the bundled Reference IdP and its users.

PRESS_1="org.openegiz.lines:press-1"
PRESS_2="org.openegiz.lines:press-2"
LEGACY_PROXY="$GRAFANA/api/plugin-proxy/openegiz-app"
IDENTITY="$GRAFANA/api/datasources/uid/openegiz-identity/resources"
OIDC_TMP="$(mktemp -d)"
ALICE_TOKEN="" BOB_TOKEN=""

# Status code of one request; 000 when there was no HTTP answer.
http_status() {
  curl ${CURL_TLS_ARGS[@]+"${CURL_TLS_ARGS[@]}"} -s -o /dev/null --max-time 20 -w '%{http_code}' "$@" || true
}

# expect_status NAME STATUS COMMAND... ; COMMAND prints a status code and STATUS
# is a shell pattern such as 404 or 2??. While
# Ditto warms up it answers 503 for a few seconds at a time, so a different
# answer of that kind is retried before the check fails.
expect_status() {
  local name="$1" want="$2" got="" _i
  shift 2
  for _i in $(seq 1 10); do
    got="$("$@")" || true
    # shellcheck disable=SC2053  # $want is a pattern on purpose.
    [[ $got == $want ]] && break
    case "$got" in 000|502|503) sleep 3 ;; *) break ;; esac
  done
  # shellcheck disable=SC2053
  if [[ $got == $want ]]; then
    pass "$name -> $got"
  else
    fail "$name: expected HTTP $want, got ${got:-no answer}"
  fi
}

# expect_ids NAME PRESENT ABSENT COMMAND... ; COMMAND prints a JSON Twin list
# (or Ditto search result). Retried: Ditto's search index lags behind writes.
expect_ids() {
  local name="$1" present="$2" absent="$3" _i
  shift 3
  for _i in $(seq 1 20); do
    if "$@" 2>/dev/null | python3 -c '
import json, sys
body = json.load(sys.stdin)
items = body["items"] if isinstance(body, dict) else body
ids = {item["thingId"] for item in items}
sys.exit(0 if sys.argv[1] in ids and sys.argv[2] not in ids else 1)
' "$present" "$absent" 2>/dev/null; then
      pass "$name: has ${present#*:}, not ${absent#*:}"
      return
    fi
    sleep 2
  done
  fail "$name: expected ${present#*:} and not ${absent#*:}"
}

# --- Ditto through Caddy with the user's own token ---------------------------
bearer_status() {
  local token="$1"
  shift
  http_status -H "Authorization: Bearer $token" "$@"
}
bearer_get() {
  local token="$1"
  shift
  curl_get --max-time 20 -H "Authorization: Bearer $token" "$@"
}

# --- Extended API, internal only: called from a container on its network ------
ext_curl() {
  "${COMPOSE[@]}" exec -T gateway curl -s --max-time 20 "$@" </dev/null
}
ext_status() { ext_curl -o /dev/null -w '%{http_code}' "$@" || true; }
EXT="http://extended-api:8080"

# --- Reference IdP -----------------------------------------------------------
# curl does not map keycloak.localhost to loopback for every version, so point it
# at the published port. The issuer in the tokens stays unchanged.
idp_curl() {
  local port="${KEYCLOAK_PORT:-8180}"
  curl -s --max-time 20 --connect-to "keycloak.localhost:$port:127.0.0.1:$port" "$@"
}

# Access token from the smoke-test-only direct grant client.
smoke_token() {
  idp_curl -f -d grant_type=password -d client_id=openegiz-smoke -d scope=openid \
    --data-urlencode "username=$1" --data-urlencode "password=$2" "$OIDC_TOKEN_URL" |
    python3 -c 'import json, sys; print(json.load(sys.stdin)["access_token"])'
}

# --- Grafana sessions --------------------------------------------------------
# The browser's authorization-code flow with PKCE: Grafana -> Keycloak login form
# -> Grafana callback. Leaves the Grafana session in the cookie jar "$1".
# Keycloak marks its cookies Secure although the Reference IdP is plain HTTP;
# browsers accept that on *.localhost but curl drops them, so they are handed
# back by hand here.
grafana_oidc_login() {
  local jar="$OIDC_TMP/jar-$1" headers="$OIDC_TMP/idp-headers" user="$1" password="$2"
  local auth_url page action cookies callback
  rm -f "$jar" "$headers"
  auth_url="$(curl ${CURL_TLS_ARGS[@]+"${CURL_TLS_ARGS[@]}"} -s --max-time 20 -c "$jar" -b "$jar" \
    -o /dev/null -w '%{redirect_url}' "$GRAFANA/login/generic_oauth")" || return 1
  case "$auth_url" in "$OIDC_AUTH_URL"\?*) ;; *) return 1 ;; esac
  page="$(idp_curl -f -D "$headers" "$auth_url")" || return 1
  action="$(printf '%s' "$page" | python3 -c '
import html, re, sys
match = re.search(r"<form[^>]*id=\"kc-form-login\"[^>]*action=\"([^\"]+)\"", sys.stdin.read())
if not match:
    sys.exit(1)
print(html.unescape(match.group(1)))
')" || return 1
  cookies="$(sed -n 's/^[Ss]et-[Cc]ookie: \([^;]*\);.*/\1/p' "$headers" | paste -sd ';' -)"
  callback="$(idp_curl -H "Cookie: $cookies" -o /dev/null -w '%{redirect_url}' \
    --data-urlencode "username=$user" --data-urlencode "password=$password" "$action")" || return 1
  case "$callback" in "$GRAFANA"/login/generic_oauth\?*) ;; *) return 1 ;; esac
  curl ${CURL_TLS_ARGS[@]+"${CURL_TLS_ARGS[@]}"} -s -f --max-time 20 -c "$jar" -b "$jar" -o /dev/null "$callback" || return 1
  [ "$(session_get "$user" "$GRAFANA/api/user" | python3 -c 'import json, sys; print(json.load(sys.stdin)["login"])')" = "$user" ]
}

session_get() {
  local user="$1"
  shift
  curl_get --max-time 20 -b "$OIDC_TMP/jar-$user" "$@"
}
session_status() {
  local user="$1"
  shift
  http_status -b "$OIDC_TMP/jar-$user" "$@"
}

grafana_role_is() {
  session_get "$1" "$GRAFANA/api/user/orgs" |
    python3 -c 'import json, sys; sys.exit(json.load(sys.stdin)[0]["role"] != sys.argv[1])' "$2"
}

# --- seed ----------------------------------------------------------------------
# Idempotent: two Twins on two plant lines, each with its line's Policy (the
# init job creates the Policies). Written with the `ditto` service credential.
# `_isType: false` marks a Twin: the app's Twins page filters with
# ne(attributes/_isType,true), which skips Things without the attribute.
seed_line_twin() {
  local twin_id="$1" line="$2" name="$3" _i status
  if ! ditto_http "$DITTO/api/2/things/$twin_id" >/dev/null 2>&1; then
    OVEN_CLEANUP+=("$twin_id")
  fi
  for _i in $(seq 1 10); do
    status="$(http_status -u "ditto:$DITTO_PASSWORD" -X PUT -H 'Content-Type: application/json' \
      -d "{\"policyId\":\"openegiz.lines:$line\",\"attributes\":{\"name\":\"$name\",\"_isType\":false},\"features\":{\"state\":{\"properties\":{\"running\":true}}}}" \
      "$DITTO/api/2/things/$twin_id")"
    case "$status" in 2??) return 0 ;; esac
    sleep 3
  done
  return 1
}

# --- checks ------------------------------------------------------------------
oidc_check_legacy_routes() {
  echo "Per-User OIDC: legacy plugin proxy routes have no credential left"
  local path
  for path in "ditto/api/2/search/things" "dittodevops/api/2/connections" \
              "extended/api/twins" "extended/api/types" "extended/api/policies"; do
    expect_status "plugin proxy $path (local admin)" 401 \
      http_status -u "admin:$GRAFANA_ADMIN_PASSWORD" "$LEGACY_PROXY/$path"
  done
  for path in "ditto/api/2/things/$PRESS_1" "extended/api/twins" "devops/api/2/connections"; do
    expect_status "Identity Proxy $path (local admin, no IdP token)" 401 \
      http_status -u "admin:$GRAFANA_ADMIN_PASSWORD" "$IDENTITY/$path"
  done
}

# $1 token or empty. A client that names the service subject must be refused.
oidc_check_nginx_hardening() {
  echo "Per-User OIDC: Ditto nginx refuses forged pre-authentication"
  local token="${1:-not.a.token}" traversal
  expect_status "pre-authentication in the query string with a Bearer token" 400 \
    bearer_status "$token" "$DITTO/api/2/things/$PRESS_1?x-ditto-pre-authenticated=nginx:ditto"
  traversal="$DITTO/api/2/things/$PRESS_1/attributes/..%2F..%2F..%2Fconnections"
  expect_status "anonymous traversal PUT into the connections location" 401 \
    http_status --path-as-is -X PUT -H 'x-ditto-pre-authenticated: nginx:ditto' \
    -H 'Content-Type: application/json' -d '"forged"' "$traversal"
}

oidc_check_ditto_policies() {
  echo "Per-User OIDC: Ditto enforces each user's Policies (through Caddy)"
  expect_status "alice GET press-1" 200 bearer_status "$ALICE_TOKEN" "$DITTO/api/2/things/$PRESS_1"
  expect_status "alice PUT press-1 attribute" "2??" bearer_status "$ALICE_TOKEN" -X PUT \
    -H 'Content-Type: application/json' -d '"checked"' "$DITTO/api/2/things/$PRESS_1/attributes/smoke"
  expect_status "alice GET press-2" 404 bearer_status "$ALICE_TOKEN" "$DITTO/api/2/things/$PRESS_2"
  expect_status "bob GET press-2" 200 bearer_status "$BOB_TOKEN" "$DITTO/api/2/things/$PRESS_2"
  expect_status "bob PUT press-2 attribute" 403 bearer_status "$BOB_TOKEN" -X PUT \
    -H 'Content-Type: application/json' -d '"denied"' "$DITTO/api/2/things/$PRESS_2/attributes/smoke"
  expect_status "bob GET press-1" 404 bearer_status "$BOB_TOKEN" "$DITTO/api/2/things/$PRESS_1"
  expect_status "alice's token with a forged pre-authentication header" 404 bearer_status "$ALICE_TOKEN" \
    -H 'x-ditto-pre-authenticated: nginx:ditto' "$DITTO/api/2/things/$PRESS_2"
  local search="$DITTO/api/2/search/things?namespaces=org.openegiz.lines&fields=thingId&option=size(200)"
  expect_ids "alice search" "$PRESS_1" "$PRESS_2" bearer_get "$ALICE_TOKEN" "$search"
  expect_ids "bob search" "$PRESS_2" "$PRESS_1" bearer_get "$BOB_TOKEN" "$search"
}

oidc_check_extended_api() {
  echo "Per-User OIDC: Extended API calls Ditto as the caller (internal network)"
  local path
  for path in "api/v1/twins" "api/twins"; do
    expect_ids "alice GET /$path" "$PRESS_1" "$PRESS_2" \
      ext_curl -f -H "Authorization: Bearer $ALICE_TOKEN" "$EXT/$path"
  done
  expect_status "bob PATCH press-2 via the Extended API" 403 ext_status -X PATCH \
    -H "Authorization: Bearer $BOB_TOKEN" -H 'Content-Type: application/json' \
    -d '{"attributes":{"smoke":"denied"}}' "$EXT/api/v1/twins/$PRESS_2"
  expect_status "GET /api/v1/twins without a token" 401 ext_status "$EXT/api/v1/twins"
  expect_status "shared ditto credential instead of a token" 401 \
    ext_status -u "ditto:$DITTO_PASSWORD" "$EXT/api/v1/twins"
  for path in "api/v1/connections" "api/connections/ids"; do
    expect_status "alice's token on /$path" 401 \
      ext_status -H "Authorization: Bearer $ALICE_TOKEN" "$EXT/$path"
  done
  expect_status "devops credential on /api/v1/connections" 200 \
    ext_status -u "devops:$DITTO_DEVOPS_PASSWORD" "$EXT/api/v1/connections"
}

oidc_check_identity_proxy() {
  echo "Per-User OIDC: Identity Proxy with real Grafana OIDC sessions"
  local user password role
  for user in alice bob oe-admin; do
    case "$user" in
      alice) password="$OIDC_ALICE_PASSWORD" role=Editor ;;
      bob) password="$OIDC_BOB_PASSWORD" role=Viewer ;;
      *) password="$OIDC_ADMIN_USER_PASSWORD" role=Admin ;;
    esac
    if grafana_oidc_login "$user" "$password" >/dev/null 2>&1; then
      pass "$user signs in to Grafana through the authorization-code flow"
    else
      fail "$user could not sign in to Grafana through OIDC"
      continue
    fi
    check "$user has the Grafana role $role from the groups claim" grafana_role_is "$user" "$role"
  done
  expect_status "alice GET ditto/ press-1" 200 session_status alice "$IDENTITY/ditto/api/2/things/$PRESS_1"
  expect_status "alice GET ditto/ press-2" 404 session_status alice "$IDENTITY/ditto/api/2/things/$PRESS_2"
  expect_ids "alice GET extended/ twins" "$PRESS_1" "$PRESS_2" session_get alice "$IDENTITY/extended/api/twins"
  expect_ids "bob GET extended/ twins" "$PRESS_2" "$PRESS_1" session_get bob "$IDENTITY/extended/api/twins"
  # The query the app's Twins page sends.
  local twins_page="ditto/api/2/search/things?option=size(200)&filter=ne(attributes/_isType,true)"
  expect_ids "alice Twins page search" "$PRESS_1" "$PRESS_2" session_get alice "$IDENTITY/$twins_page"
  expect_ids "bob Twins page search" "$PRESS_2" "$PRESS_1" session_get bob "$IDENTITY/$twins_page"
  expect_status "alice PATCH extended/ press-1" "2??" session_status alice -X PATCH \
    -H 'Content-Type: application/json' -d '{"attributes":{"description":"Line 1 press"}}' \
    "$IDENTITY/extended/api/twins/$PRESS_1"
  expect_status "bob PATCH extended/ press-2" 403 session_status bob -X PATCH \
    -H 'Content-Type: application/json' -d '{"attributes":{"description":"denied"}}' \
    "$IDENTITY/extended/api/twins/$PRESS_2"
  expect_status "alice GET devops/ connections" 403 session_status alice "$IDENTITY/devops/api/2/connections"
  expect_status "bob GET devops/ connections" 403 session_status bob "$IDENTITY/devops/api/2/connections"
  expect_status "oe-admin GET devops/ connections" 200 session_status oe-admin "$IDENTITY/devops/api/2/connections"
  expect_status "oe-admin GET extended/api/connections" 403 \
    session_status oe-admin "$IDENTITY/extended/api/connections"
}

run_oidc_checks() {
  oidc_check_legacy_routes
  if [ "${OIDC_BUNDLED_IDP:-true}" != "true" ]; then
    echo "  skip user checks: they need the bundled Reference IdP's users (OIDC_BUNDLED_IDP=false)"
    oidc_check_nginx_hardening ""
    expect_status "Extended API without a token" 401 ext_status "$EXT/api/v1/twins"
    return
  fi
  echo "Per-User OIDC: seed one Twin per plant line"
  # `check` runs seed_line_twin in this shell, so its cleanup list survives.
  check "seed $PRESS_1 (Policy openegiz.lines:line-1)" seed_line_twin "$PRESS_1" line-1 "Press 1"
  check "seed $PRESS_2 (Policy openegiz.lines:line-2)" seed_line_twin "$PRESS_2" line-2 "Press 2"
  ALICE_TOKEN="$(smoke_token alice "$OIDC_ALICE_PASSWORD")" || ALICE_TOKEN=""
  BOB_TOKEN="$(smoke_token bob "$OIDC_BOB_PASSWORD")" || BOB_TOKEN=""
  if [ -z "$ALICE_TOKEN" ] || [ -z "$BOB_TOKEN" ]; then
    fail "the Reference IdP did not issue access tokens for alice and bob"
    return
  fi
  pass "the Reference IdP issues access tokens for alice and bob"
  oidc_check_ditto_policies
  oidc_check_nginx_hardening "$ALICE_TOKEN"
  oidc_check_extended_api
  oidc_check_identity_proxy
}
