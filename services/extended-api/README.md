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

## Local development

    yarn install
    yarn lint              # type-check + unit tests (auth, CORS, Policy API)
    yarn openapi:generate  # regenerate docs/openapi-v1.json
    yarn build             # tsc -> dist/
    yarn start             # node dist/src/app.js
    yarn test:integration  # integration suite against a live OpenEgiz stack
