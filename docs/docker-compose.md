# Docker Compose deployment

Install Docker Engine or Docker Desktop with Compose v2, Git, Make, and at least 6 GiB of memory available to Docker. For Windows, install [Docker Desktop with WSL2](https://docs.docker.com/desktop/setup/install/windows-install/), enable integration for your Linux distribution, and clone the project into its Linux filesystem.

## Dev Profile

Run these commands from the repository root with Compose v2.20 or newer.

```bash
make up
make example-mine
make smoke
```

`make up` generates credentials on first start in the git-ignored `deploy/compose/.env` and prints the endpoints and login details. The default host bind address is `127.0.0.1`. MQTT on port 1883 accepts anonymous clients in this profile. The Extended API on port 8085 is unauthenticated by default. MongoDB has no published port.

| Endpoint | Default |
|---|---|
| Grafana | `http://localhost:3000` |
| Ditto HTTP API | `http://localhost:8080/api/2` |
| TimescaleDB | `localhost:5432` (PostgreSQL; Dev Profile only, user `postgres`, password `TIMESCALEDB_PASSWORD` from `deploy/compose/.env`; read-only SQL user `openegiz_reader`) |
| MQTT | `localhost:1883` |
| 3D Scene files | `http://localhost:8090/build/<filename>` |

Use `make ps` and `make logs S=<service>` for diagnostics. If a port is busy, change its setting in `deploy/compose/.env` before starting the stack. `make down` stops containers and keeps their data. `make clean` removes Compose volumes and credentials. When Example Mine is active, `make down` and later starts include the simulator. Use `make example-mine-stop` to stop it while keeping the Twins and history.

## Use published images

Check out the matching release tag. Compose v2.24.4 or newer can run the released Extended API and Plugin Bundle images on `amd64` and `arm64`.

```bash
git switch --detach v2.0.0
export OPENEGIZ_RELEASE=2.0.0
make up
make smoke
```

Keep `OPENEGIZ_RELEASE` set in the shell that manages the deployment. The same setting applies to `make up-prod`. The [release overlay](../deploy/compose/docker-compose.release.yml) selects both GHCR images and removes their build contexts. Use the same version in `git switch` and `OPENEGIZ_RELEASE` for upgrades. If you unset the variable, the Make targets build these two images from the checkout. The Example Mine simulator has its own local build.

## Production Profile

Use Compose v2.24.4 or newer. Generate the configuration, then edit `deploy/compose/.env` for the host before starting the stack.

```bash
bash scripts/compose-env.sh
```

- For a private hostname or localhost, set `OPENEGIZ_DOMAIN` to that hostname and retain `CADDY_TLS=internal`. Install Caddy's root CA on the clients that should trust the deployment. After startup, extract it with the command below.
- For a public deployment, point DNS at the server, allow inbound HTTP/HTTPS on ports 80 and 443, and set `OPENEGIZ_DOMAIN=twins.example.com` and `CADDY_TLS=ops@example.com` with your own hostname and contact. Caddy then obtains certificates using ACME.
- The default bind is `OPENEGIZ_PROD_BIND=0.0.0.0`. Choose the server interface if needed. If you change `HTTPS_PORT`, set `GRAFANA_ROOT_URL` to the full external Grafana URL including that port and the trailing slash.

```bash
make up-prod
make smoke
```

Extract the local root CA after starting a deployment with `CADDY_TLS=internal`.

```bash
docker compose -f deploy/compose/docker-compose.yml -f deploy/compose/docker-compose.prod.yml \
  exec -T caddy cat /data/caddy/pki/authorities/local/root.crt > caddy-root.crt
```

Caddy serves Grafana at `/`, Ditto HTTP and WebSocket at `/ditto/api/2` and `/ditto/ws/2`, and 3D Scene files at `/build/<filename>`. MongoDB, TimescaleDB, the Extended API, Grafana, Ditto nginx, and the 3D Scene server have no direct host port.

The broker requires the generated `MQTT_USERNAME` and `MQTT_PASSWORD`. Ditto, Telegraf, and Reference Examples use those credentials. The default host listener on 1883 is plaintext, so restrict access with your network firewall. For external clients using TLS, put `ca.crt`, `server.crt`, and `server.key` in `deploy/compose/mosquitto/certs/` or set `MQTTS_CERTS_DIR`. Give the broker read access to the files, set `MQTTS_ENABLED=true`, and run `make up-prod` again. The default TLS port is 8883 and enabling it keeps the 1883 listener active.

See [Security and hardening](security.md) for the network and authentication boundaries.

## Per-User OIDC Auth Mode

By default Grafana reaches Ditto and the Extended API with one shared service credential. In Per-User OIDC Auth Mode, users sign in to Grafana through an OIDC provider and each request reaches Ditto with that user's own token, so Ditto Policies decide per user and per group what each person can read or change. The mode needs the Production Profile. See [ADR-0010](adr/0010-per-user-oidc-and-ditto-policy-enforcement.md) for the design and [Security and hardening](security.md#auth-modes) for how the two modes compare.

### Try it with the Reference IdP

The Reference IdP is a bundled Keycloak with three users. Use it on localhost and in CI only: it serves plain HTTP on the loopback interface.

```bash
bash scripts/compose-env.sh
sed -i 's/^OIDC_ENABLED=.*/OIDC_ENABLED=true/' deploy/compose/.env
make up-prod
make smoke
```

Open Grafana, choose **Sign in with OpenEgiz SSO** and sign in as one of these users. Their passwords are in `deploy/compose/.env`.

| User | Groups | Grafana role | Ditto access |
|---|---|---|---|
| `oe-admin` (`OIDC_ADMIN_USER_PASSWORD`) | `openegiz-admins` | Admin | All Twins and Policies, Ditto Connections |
| `alice` (`OIDC_ALICE_PASSWORD`) | `openegiz-editors`, `line-1-engineers` | Editor | Reads and edits Twins under the line 1 Policy and the default Policy |
| `bob` (`OIDC_BOB_PASSWORD`) | `line-2-operators` | Viewer | Reads Twins under the line 2 Policy |

Keycloak answers on `http://keycloak.localhost:8180` (`KEYCLOAK_PORT`, `KEYCLOAK_BIND`). Browsers resolve `*.localhost` to this machine, and inside the Compose network `keycloak.localhost` points at the Keycloak container, so browsers and services see the same issuer. Keycloak imports its realm once, so later changes to its secrets or ports in `.env` need `docker compose ... down -v` for the Keycloak volume.

### Use your own OIDC provider

Set `OIDC_BUNDLED_IDP=false` and fill in your provider's values in `deploy/compose/.env`.

| Setting | Value |
|---|---|
| `OIDC_ISSUER` | The exact `iss` of your tokens, an `https` URL that Grafana, Ditto and the Extended API containers can reach |
| `OIDC_AUTH_URL`, `OIDC_TOKEN_URL`, `OIDC_API_URL` | The provider's authorization, token and userinfo endpoints |
| `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | A confidential client with the redirect URI `https://<OPENEGIZ_DOMAIN>[:<HTTPS_PORT>]/login/generic_oauth` |
| `OIDC_AUDIENCE` | An audience that only access tokens for OpenEgiz carry; the Extended API rejects tokens without it |
| `OIDC_SCOPES` | Scopes that put a `groups` claim of group names into the access token |

The provider must issue JWT access tokens with `sub`, `exp` and a `groups` array. Grafana maps `openegiz-admins` to Admin and `openegiz-editors` to Editor; everyone else is a Viewer. Ditto 3.8 does not check a token's audience, so give OpenEgiz its own realm or tenant, or one whose other clients you trust.

### Policies

On the first OIDC start, the init job replaces the shared-mode `default:basic_policy` with a group-based template and creates the line templates `openegiz.lines:line-1` and `openegiz.lines:line-2` (`deploy/compose/init/oidc/`). Later runs keep these Policies as they are, so your edits survive restarts and upgrades. Switching back to Shared-Credential Auth Mode restores the shared `default:basic_policy`. Ditto knows each user as `oidc:user:<sub>` plus `oidc:group:<group>` for every group in the token, so grant Policy entries to group subjects such as `oidc:group:line-1-engineers`. Twins you create with one of these Policy IDs follow the IdP group membership.

Switching back to Shared-Credential Auth Mode deletes the Identity Proxy datasource from Grafana again.

Grafana's local `admin` has no IdP token, so it sees no Twins in this mode. Keep it for break-glass Grafana administration. Telemetry history is not scoped per line: Grafana's history datasource uses one service credential.

### Upgrading an existing stack

`deploy/compose/ditto/nginx.conf` changed in this release: it closes an unauthenticated path to Ditto's pre-authenticated subject. Compose does not recreate a container when only a mounted file changes, so recreate the Ditto nginx once after upgrading:

```bash
docker compose -f deploy/compose/docker-compose.yml -f deploy/compose/docker-compose.prod.yml up -d --force-recreate ditto-nginx
```
