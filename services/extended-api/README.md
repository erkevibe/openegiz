# Extended API for Eclipse Ditto

First-party OpenEgiz service adopted from
[`ertis-research/extended-api-for-eclipse-ditto`](https://github.com/ertis-research/extended-api-for-eclipse-ditto)
at commit `b49663dea326854a2323423eaeab7e7f54d325a7` and maintained in this
monorepo from `v2.0.0` onward (see `NOTICE` at the repository root and
`services/extended-api/LICENSE` for dual `ISC AND MIT` licensing and ERTIS
attribution). High-level decisions: `docs/adr/0002-extended-api-and-plugin-packaging.md`.

Changes against upstream:

- **No direct MongoDB coupling:** Policy listing (`GET /api/v1/policies` and
  `GET /api/policies`) queries Eclipse Ditto's supported HTTP API
  (`/api/2/search/things?fields=policyId` plus configured default Policy IDs via
  `/api/2/policies/{policyId}`) instead of reading Ditto's internal MongoDB
  journal collection.
- **Versioned API & OpenAPI 3.0.3 contract:** Clean RESTful `/api/v1/*` routes
  (including `DELETE /api/v1/connections/{connectionId}` and `GET /api/v1/openapi.json`)
  alongside legacy `/api/*` paths preserved for Grafana Plugin Bundle proxy
  compatibility.
- **Hardened dependencies & configurable CORS:** Upgraded HTTP client and
  framework dependencies, removed `mongoose`, and replaced open wildcard CORS
  with `CORS_ORIGINS` (cross-origin browser requests disabled by default).
- **Optional authentication middleware:** `src/middleware/auth.ts`, disabled by
  default; set `AUTH_ENABLED=true` and `AUTH_TOKEN` when exposing the service.
- **Optional Per-User OIDC Auth Mode:** `src/middleware/oidc.ts`, disabled by
  default; see [OIDC mode](#oidc-mode).
- **Multi-stage multi-arch Dockerfile:** Compiles TypeScript to plain JavaScript
  (`linux/amd64`, `linux/arm64`) with pinned `yarn.lock`.

## Configuration

| Variable | Meaning |
| --- | --- |
| `PORT` | Listen port (default `3001`; compose sets `8080`) |
| `DITTO_URI_THINGS` | Base URL of the Ditto nginx gateway |
| `DITTO_USERNAME_API` / `DITTO_PASSWORD_API` | Ditto API credentials |
| `DITTO_USERNAME_DEVOPS` / `DITTO_PASSWORD_DEVOPS` | Ditto devops credentials |
| `DEFAULT_POLICY_IDS` | Comma-separated Policy IDs checked via Ditto Policies API (default `default:basic_policy`) |
| `CORS_ORIGINS` | Allowed browser origins: empty/unset denies cross-origin (default), `*` allows all, or comma-separated exact origins |
| `AUTH_ENABLED` | `true` enforces authentication (default: off) |
| `AUTH_TOKEN` | Required when authentication is enabled. Accepts `Bearer <token>` or Basic auth |

## OIDC mode

The Extended API side of the Per-User OIDC Auth Mode
([ADR-0010](../../docs/adr/0010-per-user-oidc-and-ditto-policy-enforcement.md)).
With `OIDC_ENABLED` unset the service behaves as described above.

| Variable | Meaning |
| --- | --- |
| `OIDC_ENABLED` | `true` turns the mode on (default: off) |
| `OIDC_ISSUER` | Required. Full issuer URL, equal to the tokens' `iss` character for character |
| `OIDC_AUDIENCE` | Required. The tokens' `aud` must contain it |
| `OIDC_JWKS_URI` | JWKS URL. If unset, it is read from `jwks_uri` in `${OIDC_ISSUER}/.well-known/openid-configuration`, whose `issuer` must equal `OIDC_ISSUER`, and cached until restart |
| `OIDC_ALGORITHMS` | Comma-separated signature algorithm allowlist (default `RS256,ES256,PS256`). Accepts `RS*`, `PS*`, `ES*` (256/384/512) and `EdDSA`; `none` and `HS*` are refused |
| `OIDC_CLOCK_TOLERANCE_SECONDS` | Clock skew allowed for `exp` and `nbf` (default `30`) |

The service refuses to start if a required variable is missing or any value is
invalid.

- **Authentication:** every route except `/health` and the connection routes,
  including `/docs` and `/api/v1/openapi.json`, requires
  `Authorization: Bearer <access token>` with a valid signature, `iss`, `aud`,
  `exp` and `sub`. The `typ` header must be absent, `JWT` or `at+jwt` (also
  written `application/at+jwt`), and tokens with the claim `typ: ID` (Keycloak
  ID tokens) are refused. Other identity providers may not mark ID tokens, so
  set `OIDC_AUDIENCE` to an audience that only access tokens carry, not to a
  client ID.
- **Responses:** a missing or invalid token gets `401`. If the discovery
  document or JWKS cannot be obtained, the answer is `503`.
- **Calls to Ditto:** Twin, Twin Type and Policy operations send the caller's
  own token, so Ditto Policies apply per user. The `DITTO_USERNAME_API`
  credential is not used and need not be set. Redirects from Ditto are not
  followed.
- **Connection routes** (`/api/connections`, `/api/v1/connections`): the Ditto
  `devops` Basic credential only, as in shared mode. A Bearer token gets `401`.
- `AUTH_ENABLED` and `AUTH_TOKEN` are ignored; a startup warning says so if
  `AUTH_ENABLED=true`.

`/api/twins/fix` and `/api/types/fix` remove parent links whose parent Ditto
reports as not found. Ditto reports the same for a parent the caller may not
read, so in this mode run them only as a user who can read every Twin and Twin
Type.

## Local development

    yarn install
    yarn lint              # type-check + unit tests (auth, OIDC, CORS, Policy API)
    yarn openapi:generate  # regenerate docs/openapi-v1.json
    yarn build             # tsc -> dist/
    yarn start             # node dist/src/app.js
    yarn test:integration  # integration suite against a live OpenEgiz stack
