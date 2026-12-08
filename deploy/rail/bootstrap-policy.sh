#!/bin/sh
# One-shot: create the rail Policy that wagon Twins reference.
#
# Ditto substitutes {{ request:subjectId }} with the authenticated caller, so the
# same template gives the operator account read/write in the Dev Profile and the
# right subject under any other credential. Re-running is safe: an existing
# Policy is kept, because an operator may have edited its grants.
set -eu

: "${DITTO_URL:?}"
: "${DITTO_USER:?}"
: "${DITTO_PASSWORD:?}"

policy_id="rail:basic_policy"
url="$DITTO_URL/api/2/policies/$policy_id"
auth="$DITTO_USER:$DITTO_PASSWORD"

i=0
status=""
while [ "$i" -lt 40 ]; do
  status=$(curl --silent --show-error --max-time 30 --output /dev/null --write-out '%{http_code}' \
    --user "$auth" "$url" || true)
  [ "$status" = "200" ] || [ "$status" = "404" ] && break
  i=$((i + 1))
  sleep 3
done

if [ "$status" = "200" ]; then
  echo "rail-bootstrap: $policy_id already exists"
  exit 0
fi
if [ "$status" != "404" ]; then
  echo "rail-bootstrap: unexpected $status on GET $url" >&2
  exit 1
fi

body=$(cat <<'JSON'
{
  "entries": {
    "OWNER": {
      "subjects": {
        "{{ request:subjectId }}": { "type": "Ditto user authenticated via nginx" }
      },
      "resources": {
        "policy:/": { "grant": ["READ", "WRITE"], "revoke": [] },
        "thing:/": { "grant": ["READ", "WRITE"], "revoke": [] },
        "message:/": { "grant": ["READ", "WRITE"], "revoke": [] }
      }
    }
  }
}
JSON
)

status=$(printf '%s' "$body" | curl --silent --show-error --max-time 30 \
  --output /dev/null --write-out '%{http_code}' \
  --user "$auth" -X PUT -H 'Content-Type: application/json' --data-binary @- "$url")

case "$status" in
  200|201|204) echo "rail-bootstrap: created $policy_id" ;;
  *) echo "rail-bootstrap: PUT $url returned $status" >&2; exit 1 ;;
esac
