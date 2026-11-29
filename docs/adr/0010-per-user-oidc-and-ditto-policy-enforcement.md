---
status: accepted
---

# Per-user OIDC authentication and end-to-end Ditto Policy enforcement

Up to `v2.1`, Grafana reaches Eclipse Ditto and the Extended API with one shared service credential (the `ditto` Basic credential on the app plugin's proxy routes), and the Extended API calls Ditto with that same credential no matter who called it. Every Grafana user is the same Ditto subject, so Policies cannot tell operators apart, and the Ditto `devops` credential sits on a proxy route that any Editor can reach.

OpenEgiz `v2.2` adds an opt-in **Per-User OIDC Auth Mode** to the Production Profile in Docker Compose and Helm. The default stays **Shared-Credential Auth Mode**, and the Dev Profile keeps its single-command start ([ADR-0004](0004-two-profile-security-and-offline-independence.md)).

## Decision

### Identity flow

1. Grafana signs users in through its generic OAuth (OIDC) client against one issuer: either the bundled **Reference IdP** (Keycloak, for local Production Profile testing and CI) or an external corporate issuer (Keycloak, Entra ID, Authentik, and so on). Grafana keeps the user's access and ID tokens server-side and refreshes them (`use_refresh_token`). The Grafana organization role comes from the groups claim (`role_attribute_path`): `openegiz-admins` maps to Admin, `openegiz-editors` maps to Editor, and anyone else becomes Viewer.
2. The app plugin package gains a Go backend: a nested backend datasource plugin, the **Identity Proxy** (`openegiz-identity-datasource`, provisioned with UID `openegiz-identity` and `jsonData.oauthPassThru: true`). Grafana 12 forwards a signed-in user's OAuth tokens only to datasource backends with `oauthPassThru` enabled (`pkg/services/pluginsintegration/clientmiddleware/oauthtoken_middleware.go`), and never to app plugin routes or app backends. A datasource is therefore the only supported way to get the user's own IdP token into a plugin backend.
3. In Per-User OIDC Auth Mode the app frontend calls `api/datasources/uid/openegiz-identity/resources/{ditto|extended|devops}/…` instead of `api/plugin-proxy/<app>/…`. The Identity Proxy:
   - forwards the user's IdP access token as `Authorization: Bearer <jwt>` to Ditto (`ditto/…`) and to the Extended API (`extended/…`). If Grafana supplied no token (for example the local `admin` account, or an expired session), it answers 401 and never falls back to a service credential;
   - serves `devops/…` (Ditto Connections, `api/2/connections…`) only when the Grafana organization role is Admin **and** the user's current, unexpired access token still lists an admin group (`openegiz-admins` by default). Grafana evaluates the role only at login, so the group check makes removal from the IdP admin group take effect within one access-token lifetime. Everyone else gets 403 (401 without a token, which includes Grafana's local `admin`) before the proxy contacts Ditto. Only on that path does it attach the Ditto `devops` Basic credential, which lives in the datasource's `secureJsonData`;
   - refuses the Extended API's connection routes (`extended/api/connections…`, `extended/api/v1/connections…`) to everyone, because those stay machine endpoints for the `devops` credential;
   - forwards only allowlisted paths and request headers, builds upstream headers from scratch with exactly one `Authorization`, drops client-supplied `Authorization`, `Cookie`, `X-Id-Token` and `x-ditto-*` headers, rejects path traversal and tokens in query strings, and does not follow upstream redirects.
4. In Per-User OIDC Auth Mode, the app's provisioning sets every legacy `secureJsonData` key to an empty string. That overwrites secrets stored by an earlier shared-mode start, so the legacy proxy routes have no credential to attach. The `dittodevops/*` route also gains `reqRole: Admin` in both Auth Modes, and the Connections page requires the Admin role.

### Eclipse Ditto

The Ditto gateway validates the forwarded JWT itself. The OIDC overlay sets `ditto.gateway.authentication.oauth.openid-connect-issuers.oidc` with:

- `issuer`: the issuer URL without its scheme. It must equal the token's `iss`, and Ditto fetches `<scheme>://<issuer>/.well-known/openid-configuration` from inside the network;
- `auth-subjects`: `user:{{ jwt:sub }}` and `group:{{ jwt:groups }}` (Helm uses `oidc.groupsClaim` for the group claim).

Every user then has the Ditto subjects `oidc:user:<sub>` and `oidc:group:<group>` for each of their groups. User and group subjects never share a namespace, even if an issuer emitted a `sub` that looks like a group, and Policies grant to group subjects. The overlay also points Ditto's built-in `google` issuer at `disabled.invalid`, so Google-issued tokens are no longer accepted. `OAUTH_PROTOCOL` stays `https` for external issuers. The Reference IdP runs on plain HTTP on loopback and sets it to `http`. The Ditto nginx keeps passing Bearer requests (`Authorization` starting with `Bearer `) straight to the gateway and clears `x-ditto-pre-authenticated` on them, so a Bearer caller cannot pose as a pre-authenticated service subject. Ditto 3.8.15 reads that subject only from the header; Ditto 3.8.0 also read a query parameter of the same name, so nginx additionally rejects requests that carry it in the query string. The Extended API does not receive the shared `ditto` credential in this mode, and `OAUTH_PROTOCOL=http` is set only by the Reference IdP overlay.

The OIDC overlay replaces the default Policy `default:basic_policy` with a group-based template:

| Entry | Subject | Grants |
|---|---|---|
| `ADMINS` | `oidc:group:openegiz-admins` | READ/WRITE on `policy:/`, `thing:/`, `message:/` |
| `EDITORS` | `oidc:group:openegiz-editors` | READ/WRITE on `thing:/` and `message:/`, READ on `policy:/` |
| `VIEWERS` | `oidc:group:openegiz-viewers` | READ on `thing:/` |
| `SERVICE` | `nginx:ditto` | READ/WRITE (init job, MQTT connections' authorization context) |

Line-scoped Policy templates such as `openegiz.lines:line-1` grant `oidc:group:line-1-engineers` READ/WRITE and `oidc:group:line-1-operators` READ on `thing:/`, so access to a plant line follows group membership in the IdP.

### Extended API

With `OIDC_ENABLED=true` the Extended API:

- verifies `Authorization: Bearer <jwt>` on every `/api/*` route except connections against the issuer's JWKS: asymmetric signature from an algorithm allowlist, exact `iss`, required `exp` and `sub`, the required `OIDC_AUDIENCE`, and access tokens only (Keycloak ID tokens, `typ: ID`, are refused). A missing or invalid token gets 401, and the shared `AUTH_TOKEN` gate does not apply in this mode;
- calls Ditto with the caller's own JWT through a per-request context instead of its shared `ditto` credential, so Ditto enforces the caller's Policies on every aggregated operation;
- keeps connection administration for the `devops` Basic credential only, in both Auth Modes. Interactive administrators manage connections through the Identity Proxy, so Grafana's Admin role is the one authority for people.

### Reference IdP

`docker-compose.keycloak.yml` and Helm's `oidc.keycloak.enabled` run a pinned Keycloak with an imported `openegiz` realm. The realm has the `openegiz-grafana` confidential client, an `openegiz-smoke` client that allows direct grants (for smoke tests only), a groups claim mapper and an audience mapper. It also has three users: `oe-admin` (`openegiz-admins`), `alice` (`openegiz-editors` and `line-1-engineers`) and `bob` (`line-2-operators`). Client secret and passwords are generated into `deploy/compose/.env`, or read from `oidc.existingSecret` in Helm. In Compose its issuer is `http://keycloak.localhost:<KEYCLOAK_PORT>/realms/openegiz`. Browsers resolve `*.localhost` to loopback, and inside the Compose network `keycloak.localhost` is a network alias of the Keycloak container, so browsers, Grafana, Ditto and the Extended API all see the same `iss`.

## Considered Options

- **Grafana's own ID token (`X-Grafana-Id`) forwarded to app backends**: Rejected because Grafana signs it, not the IdP. It carries no IdP groups, and Grafana publishes no OIDC discovery document that Ditto could validate it against.
- **Ditto pre-authentication (`x-ditto-pre-authenticated`) set by the plugin backend from Grafana's user**: Rejected because every Ditto decision would then rest on a header trusted across the network, with no signature check, and Grafana's plugin context carries no groups.
- **Frontend-only datasource proxy routes with `oauthPassThru`**: Rejected because no backend would own per-request role checks, path allowlists and the refusal to fall back to shared credentials, and those rules could not be unit-tested.
- **Routing Shared-Credential Auth Mode through the Identity Proxy as well**: Deferred. The Dev Profile and existing `v2.x` provisioning keep the plugin proxy routes unchanged, which also keeps this change apart from the app plugin ID rename.

## Consequences

- Per-User OIDC Auth Mode requires the Production Profile. Compose layers `docker-compose.oidc.yml` (and optionally `docker-compose.keycloak.yml`) when `OIDC_ENABLED=true` in `.env`. Helm uses `oidc.enabled` with `oidc.existingSecret`.
- Users without a token from the IdP, including Grafana's local `admin`, see no Twins in Per-User OIDC Auth Mode. Keep the local admin only for break-glass Grafana administration.
- The `ditto` service credential remains for the init job, MQTT connections and operators. Grafana no longer holds it in Per-User OIDC Auth Mode.
- The bundled Reference IdP is for localhost and CI. Shared deployments point at an external HTTPS issuer.
- Ditto 3.8 checks a token's signature, issuer and expiry but not its audience (`prerequisite-conditions` arrive in Ditto 3.9). Any token the configured issuer signs for the user is therefore accepted by Ditto. Point Per-User OIDC Auth Mode at a dedicated realm or tenant for OpenEgiz, or at least one whose clients you trust; the Extended API still requires the OpenEgiz audience. Adopt Ditto's audience condition when Ditto is upgraded.
- Telemetry history is not line-scoped: Grafana's history datasource uses one service credential, so any Grafana user can query history for every Twin. Per-User OIDC Auth Mode isolates live Twin state, Twin Types and Policies in Ditto, not stored history.
- Inside the container network or cluster, the Ditto gateway still trusts `x-ditto-pre-authenticated` from any workload that reaches it directly. Keep the gateway internal and apply NetworkPolicies, as before.
