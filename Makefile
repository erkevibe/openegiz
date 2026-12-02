.PHONY: up up-prod down ps logs smoke e2e-ui e2e-hydro test-extended-api clean example-mine example-mine-stop example-opcua example-opcua-stop verify-opcua-gateway example-hydro example-hydro-stop hydro-data install upgrade uninstall status endpoints upload-build generate-data copy-build unity-demo check-secrets helm-smoke lint

# ---------------------------------------------------------------------------
# Docker Compose deployment (local development, production, and CI): deploy/compose/
# ---------------------------------------------------------------------------
COMPOSE_BASE := docker compose -f deploy/compose/docker-compose.yml
ifneq ($(strip $(OPENEGIZ_RELEASE)),)
export OPENEGIZ_RELEASE
COMPOSE_BASE += -f deploy/compose/docker-compose.release.yml
endif
# Once `make up-prod` has run, compose commands include the Production Profile
# overlay (Caddy HTTPS, MQTT auth, internal-only storage/API). `make up` or
# `make clean` clears it.
PROD_MARKER   := deploy/compose/.prod
PROD_COMPOSE  := deploy/compose/docker-compose.prod.yml
MQTTS_COMPOSE := deploy/compose/docker-compose.mqtts.yml
MQTTS_ACTIVE  := $(if $(filter true,$(MQTTS_ENABLED)),yes,$(if $(filter false,$(MQTTS_ENABLED)),,$(shell grep -qE '^MQTTS_ENABLED=true$$' deploy/compose/.env 2>/dev/null && echo yes)))
# Per-User OIDC Auth Mode (ADR-0010): OIDC_ENABLED=true in .env or the
# environment. The bundled Reference IdP joins unless OIDC_BUNDLED_IDP=false.
OIDC_COMPOSE     := deploy/compose/docker-compose.oidc.yml
KEYCLOAK_COMPOSE := deploy/compose/docker-compose.keycloak.yml
OIDC_ACTIVE      := $(if $(filter true,$(OIDC_ENABLED)),yes,$(if $(filter false,$(OIDC_ENABLED)),,$(shell grep -qE '^OIDC_ENABLED=true$$' deploy/compose/.env 2>/dev/null && echo yes)))
OIDC_IDP_ACTIVE  := $(if $(OIDC_ACTIVE),$(if $(filter true,$(OIDC_BUNDLED_IDP)),yes,$(if $(filter false,$(OIDC_BUNDLED_IDP)),,$(shell grep -qE '^OIDC_BUNDLED_IDP=false$$' deploy/compose/.env 2>/dev/null || echo yes))))
# Once `make example-mine` has run, every compose command also loads the mine
# overlay, so `down` stops its simulator and `up` keeps its Grafana dashboard.
# `make clean` forgets it.
MINE_MARKER    := deploy/compose/.example-mine
MINE_COMPOSE   := examples/mine/compose.yml
OPCUA_MARKER   := deploy/compose/.example-opcua
GATEWAY_COMPOSE := deploy/compose/docker-compose.gateway.yml
OPCUA_COMPOSE  := examples/opcua/compose.yml
GEO_COMPOSE        := deploy/compose/docker-compose.geo.yml
GEO_PROD_COMPOSE   := deploy/compose/docker-compose.geo.prod.yml
HYDRO_MARKER       := deploy/compose/.example-hydro
HYDRO_COMPOSE      := deploy/compose/docker-compose.example-hydro.yml
HYDRO_PROD_COMPOSE := deploy/compose/docker-compose.example-hydro.prod.yml
HYDRO_DEV_ARGS     := -f $(GEO_COMPOSE) -f $(HYDRO_COMPOSE)
HYDRO_PROD_ARGS    := -f $(GEO_COMPOSE) -f $(GEO_PROD_COMPOSE) -f $(HYDRO_COMPOSE) -f $(HYDRO_PROD_COMPOSE)
COMPOSE_PROD_BASE   := $(COMPOSE_BASE) -f $(PROD_COMPOSE)$(if $(MQTTS_ACTIVE), -f $(MQTTS_COMPOSE))$(if $(OIDC_ACTIVE), -f $(OIDC_COMPOSE))$(if $(OIDC_IDP_ACTIVE), -f $(KEYCLOAK_COMPOSE))
COMPOSE_ACTIVE_BASE := $(if $(wildcard $(PROD_MARKER)),$(COMPOSE_PROD_BASE),$(COMPOSE_BASE))
COMPOSE_EXAMPLES_DEV  := $(if $(wildcard $(MINE_MARKER)), -f $(MINE_COMPOSE))$(if $(wildcard $(OPCUA_MARKER)), -f $(GATEWAY_COMPOSE) -f $(OPCUA_COMPOSE))$(if $(wildcard $(HYDRO_MARKER)), $(HYDRO_DEV_ARGS))
COMPOSE_EXAMPLES_PROD := $(if $(wildcard $(MINE_MARKER)), -f $(MINE_COMPOSE))$(if $(wildcard $(OPCUA_MARKER)), -f $(GATEWAY_COMPOSE) -f $(OPCUA_COMPOSE))$(if $(wildcard $(HYDRO_MARKER)), $(HYDRO_PROD_ARGS))
COMPOSE_DEV         := $(COMPOSE_BASE)$(COMPOSE_EXAMPLES_DEV)
COMPOSE_PROD        := $(COMPOSE_PROD_BASE)$(COMPOSE_EXAMPLES_PROD)
COMPOSE             := $(if $(wildcard $(PROD_MARKER)),$(COMPOSE_PROD),$(COMPOSE_DEV))

## Start the Dev Profile with Docker Compose (first run: generates credentials)
up:
	@bash scripts/compose-env.sh
	@bash scripts/compose-preflight.sh
	@rm -f $(PROD_MARKER)
	$(COMPOSE_DEV) up -d --build --remove-orphans --wait --wait-timeout 900
	@# `--wait` does not wait for one-shot jobs to finish: a running init counts
	@# as up. Wait for it to exit, then check how.
	@test "$$(docker wait $$($(COMPOSE_DEV) ps -a -q init))" = 0 || { \
	  echo "ERROR: the init job (policy + Ditto connections) failed:"; $(COMPOSE_DEV) logs init; exit 1; }
	@bash scripts/compose-wait-ready.sh
	@bash scripts/compose-urls.sh

## Start the Production Profile with Caddy HTTPS, MQTT auth, and internal-only storage/API
up-prod:
	@bash scripts/compose-env.sh
	@bash scripts/compose-preflight.sh --prod
	$(COMPOSE_PROD) up -d --build --remove-orphans --wait --wait-timeout 900
	@test "$$(docker wait $$($(COMPOSE_PROD) ps -a -q init))" = 0 || { \
	  echo "ERROR: the init job (policy + Ditto connections) failed:"; $(COMPOSE_PROD) logs init; exit 1; }
	@touch $(PROD_MARKER)
	@bash scripts/compose-wait-ready.sh --prod
	@bash scripts/compose-urls.sh --prod

## Stop the platform, keep data
down:
	$(COMPOSE) down

## Show compose service status
ps:
	@$(COMPOSE) ps -a

## Follow logs (one service: make logs S=gateway)
logs:
	$(COMPOSE) logs -f --tail=100 $(S)

## End-to-end check of the running compose stack (Dev or Production Profile)
smoke:
	@bash scripts/compose-smoke.sh

## Run Extended API Jest integration suite against the running Dev Profile stack
test-extended-api:
	@bash scripts/test-extended-api-integration.sh

## Headless browser E2E check of Grafana UI plugin with screenshot capture
## (in Per-User OIDC Auth Mode: the two-user OIDC suite)
e2e-ui:
	@bash scripts/compose-e2e-ui.sh

## Headless Playwright browser E2E check of the Hydro Portal (3D Map, CAD profile, Three.js cutaway, Validation Lab, EN/KZ)
e2e-hydro:
	@bash scripts/compose-e2e-hydro.sh

## Run the Example Mine (twins + haul-cycle simulator + Grafana dashboard) on the compose stack
example-mine: $(if $(wildcard $(PROD_MARKER)),up-prod,up)
	$(COMPOSE) -f $(MINE_COMPOSE) up -d --build --wait --wait-timeout 300
	@touch $(MINE_MARKER)
	@echo "Example Mine running: Grafana -> Dashboards -> OpenEgiz Examples -> Example Mine"

## Stop the Example Mine simulator (twins and data stay)
example-mine-stop:
	$(COMPOSE) -f $(MINE_COMPOSE) stop mine-simulator

## Run the simulated OPC UA + Telegraf industrial gateway Reference Example
example-opcua: $(if $(wildcard $(PROD_MARKER)),up-prod,up)
	$(COMPOSE) -f $(GATEWAY_COMPOSE) -f $(OPCUA_COMPOSE) up -d --build --wait --wait-timeout 300
	@touch $(OPCUA_MARKER)
	@echo "OPC UA Reference Example running: org.openegiz.opcua:pump-01 -> Telegraf -> Ditto -> TimescaleDB"

## Stop the simulated OPC UA server and Telegraf gateway (twins and data stay)
example-opcua-stop:
	$(COMPOSE) -f $(GATEWAY_COMPOSE) -f $(OPCUA_COMPOSE) stop telegraf-gateway opcua-simulator

## Verify simulated OPC UA -> Telegraf -> MQTT -> Ditto -> TimescaleDB end-to-end
verify-opcua-gateway:
	@bash scripts/verify-opcua-gateway.sh

## Download Zenodo BOKU/Hydro4U + HP:CA datasets (SHA-256 verified), build
## Kazakhstan SQLite catalog across all 3 Optimization Profiles, and verify invariants
hydro-data:
	python3 -m examples.hydro.pipeline.build --online-swot --verify

## Run the OpenEgiz Hydro Reference Example (PostGIS + Martin + Hydro Portal + starter Twins + seasonal simulator + Grafana dashboard)
example-hydro: $(if $(wildcard $(PROD_MARKER)),up-prod,up)
	@mkdir -p examples/hydro/data
	$(COMPOSE) $(if $(wildcard $(PROD_MARKER)),$(HYDRO_PROD_ARGS),$(HYDRO_DEV_ARGS)) up -d --build --wait --wait-timeout 300
	@touch $(HYDRO_MARKER)
	@echo "Example Hydro running: Hydro Portal http://localhost:$${HYDRO_PORTAL_PORT:-8088} | Grafana -> Dashboards -> OpenEgiz Examples -> Example Hydro"

## Stop the Example Hydro simulator and portal (PostGIS catalog, Twins, and telemetry stay)
example-hydro-stop:
	$(COMPOSE) $(if $(wildcard $(PROD_MARKER)),$(HYDRO_PROD_ARGS),$(HYDRO_DEV_ARGS)) stop hydro-simulator hydro-portal

## Stop the platform and DELETE all its data and credentials
clean:
	docker compose -p $${COMPOSE_PROJECT_NAME:-openegiz} down -v --remove-orphans
	rm -f deploy/compose/.env $(MINE_MARKER) $(OPCUA_MARKER) $(HYDRO_MARKER) $(PROD_MARKER)

# ---------------------------------------------------------------------------
# Helm v3 deployment (Kubernetes): charts/openegiz
# ---------------------------------------------------------------------------
RELEASE_NAME ?= openegiz
NAMESPACE    ?= openegiz
CHART_PATH   := charts/openegiz

# Credentials live OUTSIDE this repo. values.yaml leaves all credentials empty
# so installs fail fast unless either SECRETS_FILE or EXISTING_SECRET is set.
SECRETS_FILE    ?= $(HOME)/openegiz-deploy/secrets.values.yaml
EXISTING_SECRET ?=
HELM_VALUES     ?=

HELM_CRED_ARGS = $(if $(EXISTING_SECRET),--set credentials.existingSecret=$(EXISTING_SECRET),-f "$(SECRETS_FILE)")

check-secrets:
	@if [ -z "$(EXISTING_SECRET)" ] && [ ! -f "$(SECRETS_FILE)" ]; then \
	  echo "ERROR: secrets override not found: $(SECRETS_FILE)"; \
	  echo "       Create it from charts/openegiz/secrets.values.yaml.example, or pass:"; \
	  echo "       make install SECRETS_FILE=/path/to/file"; \
	  echo "       make install EXISTING_SECRET=<k8s-secret-name>"; \
	  exit 1; \
	fi

## Install the OpenEgiz Helm v3 chart (override RELEASE_NAME, NAMESPACE, HELM_VALUES)
install: check-secrets
	helm install $(RELEASE_NAME) $(CHART_PATH) -n $(NAMESPACE) --create-namespace $(HELM_VALUES) $(HELM_CRED_ARGS) --wait --timeout=15m

## Upgrade the OpenEgiz Helm v3 chart
upgrade: check-secrets
	helm upgrade --install $(RELEASE_NAME) $(CHART_PATH) -n $(NAMESPACE) --create-namespace $(HELM_VALUES) $(HELM_CRED_ARGS) --wait --timeout=15m

## Uninstall the OpenEgiz Helm v3 chart
uninstall:
	helm uninstall $(RELEASE_NAME) -n $(NAMESPACE) --wait

## Show pod statuses for the Helm release
status:
	@kubectl get pods -n $(NAMESPACE) -l app.kubernetes.io/instance=$(RELEASE_NAME) -o wide

## Show Service and Ingress endpoints for the Helm release
endpoints:
	@RELEASE_NAME=$(RELEASE_NAME) NAMESPACE=$(NAMESPACE) bash scripts/show-endpoints.sh

## Upload 3D Scene WebGL build files to the persistent scene-server pod
upload-build:
	@NAMESPACE=$(NAMESPACE) bash scripts/upload-build.sh $(RELEASE_NAME)

## End-to-end black-box smoke check against a running Helm release
helm-smoke:
	@RELEASE_NAME=$(RELEASE_NAME) NAMESPACE=$(NAMESPACE) bash scripts/helm-smoke.sh

## Oven demo: create the oven twins, then stream telemetry (Ctrl+C to stop).
## Compose by default; against Helm use port-forward or Ingress (DITTO_URL, MQTT_PORT, DITTO_PASSWORD).
generate-data:
	@bash scripts/demo-oven.sh

## Download the demo Unity WebGL scene (88 MB, kept out of git) into ./build/
unity-demo:
	@bash scripts/unity-demo.sh

## Copy 4 Unity WebGL build files from SRC into ./build/
## Usage: make copy-build SRC=/path/to/source
copy-build:
	@bash scripts/copy-build.sh $(SRC)

# ---------------------------------------------------------------------------
# Checks
# ---------------------------------------------------------------------------

## Static checks, same as the CI lint job: run before pushing
.PHONY: lint
lint:
	@bash scripts/helm-lint.sh
	git ls-files -z '*.sh' | xargs -0 -n1 bash -n
	git ls-files -z 'scripts/*.sh' 'deploy/*.sh' | xargs -0 shellcheck --severity=warning
	git ls-files -z '*.py' | xargs -0 python3 -c 'import ast, sys; [ast.parse(open(f, encoding="utf-8").read(), f) for f in sys.argv[1:]]'
	@# Repository hygiene: no banned lab/course identifiers or stray legacy naming.
	@python3 scripts/repo-hygiene.py
	@# First-party Grafana plugins: TypeScript type-check, lint,
	@# EN/RU/KK catalog completeness, unit tests, production webpack build, and
	@# Plugin Bundle integrity verification.
	command -v node >/dev/null || { echo "ERROR: lint: node is required to check Grafana plugins"; exit 1; }
	@[ -x plugins/grafana-app/node_modules/.bin/tsc ] || (cd plugins/grafana-app && npm ci --no-audit --no-fund)
	command -v go >/dev/null || { echo "ERROR: lint: go is required to check the Identity Proxy"; exit 1; }
	cd plugins/grafana-app && go vet ./... && go test ./...
	cd plugins/grafana-app && npm run typecheck && npm run lint && npm run i18n:check && npm run test:ci && npm run build
	@[ -x plugins/gltf-panel/node_modules/.bin/tsc ] || (cd plugins/gltf-panel && npm ci --no-audit --no-fund)
	cd plugins/gltf-panel && npm run typecheck && npm run lint && npm run i18n:check && npm run test:ci && npm run build
	python3 packaging/grafana-plugins/verify_bundle.py
	@bash scripts/compose-env.sh
	docker compose -f deploy/compose/docker-compose.yml config -q
	docker compose -f deploy/compose/docker-compose.yml -f deploy/compose/docker-compose.geo.yml config -q
	docker compose -f deploy/compose/docker-compose.yml -f deploy/compose/docker-compose.geo.yml -f deploy/compose/docker-compose.example-hydro.yml config -q
	docker compose -f deploy/compose/docker-compose.yml -f deploy/compose/docker-compose.prod.yml config -q
	docker compose -f deploy/compose/docker-compose.yml -f deploy/compose/docker-compose.prod.yml -f deploy/compose/docker-compose.geo.yml -f deploy/compose/docker-compose.geo.prod.yml config -q
	docker compose -f deploy/compose/docker-compose.yml -f deploy/compose/docker-compose.prod.yml -f deploy/compose/docker-compose.geo.yml -f deploy/compose/docker-compose.geo.prod.yml -f deploy/compose/docker-compose.example-hydro.yml -f deploy/compose/docker-compose.example-hydro.prod.yml config -q
	docker compose -f deploy/compose/docker-compose.yml -f deploy/compose/docker-compose.prod.yml -f deploy/compose/docker-compose.mqtts.yml config -q
	docker compose -f deploy/compose/docker-compose.yml -f deploy/compose/docker-compose.prod.yml -f deploy/compose/docker-compose.oidc.yml config -q
	docker compose -f deploy/compose/docker-compose.yml -f deploy/compose/docker-compose.prod.yml -f deploy/compose/docker-compose.oidc.yml -f deploy/compose/docker-compose.keycloak.yml config -q
	python3 scripts/check-compose-profiles.py
	python3 scripts/test-compose-prod-cli.py
	python3 -m unittest discover -s sdk/python/tests -v
	python3 -m unittest scripts/test_migrate_influx_history.py
	python3 -m unittest discover -s examples/hydro/tests -v
	@# Every compose image must be pinned to an exact x.y.z version (no
	@# :latest, no floating major.minor tags).
	@bash scripts/compose-pinned-images.sh deploy/compose/docker-compose.yml
	@bash scripts/compose-pinned-images.sh deploy/compose/docker-compose.prod.yml
	@bash scripts/compose-pinned-images.sh deploy/compose/docker-compose.gateway.yml
	@bash scripts/compose-pinned-images.sh deploy/compose/docker-compose.geo.yml
	@bash scripts/compose-pinned-images.sh deploy/compose/docker-compose.example-hydro.yml
	@bash scripts/compose-pinned-images.sh deploy/compose/docker-compose.keycloak.yml
	@# Extended API (services/extended-api/): TypeScript must compile and its
	@# stack-independent unit tests (auth middleware) must pass. Needs node/yarn.
	command -v node >/dev/null || { echo "ERROR: lint: node is required to check services/extended-api"; exit 1; }
	@[ -x services/extended-api/node_modules/.bin/tsc ] || (cd services/extended-api && yarn install --frozen-lockfile)
	cd services/extended-api && yarn lint
	@echo "lint: ok"
