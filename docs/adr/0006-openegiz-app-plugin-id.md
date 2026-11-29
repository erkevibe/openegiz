---
status: accepted
---

# Rename the Grafana app plugin to `openegiz-app`

In v2.1 the first-party Grafana app plugin (ADR-0005) changes its plugin identifier from the inherited `ertis-opentwins-app` to `openegiz-app`. The rename covers `plugin.json`, the app page and plugin proxy URLs (`/a/openegiz-app`, `/api/plugin-proxy/openegiz-app/...`), Compose and Helm provisioning, `grafana.ini` allow-lists and navigation, the Plugin Bundle layout, and the smoke and E2E checks. The Unity **3D Scene** panel keeps `ertis-unity-panel` because existing dashboards store that panel type.

ADR-0005 kept the old ID to make v2.1's source adoption a zero-migration change and deferred the rename to the operator UX milestone (#73). That milestone already asks operators to upgrade the Plugin Bundle and adds new pages, so the one-time cost lands once.

## Considered Options

- **Keep `ertis-opentwins-app` permanently**: Rejected. It leaks the upstream project into every URL, proxy path, and provisioning file, and the repository hygiene check needs a standing exception for it.
- **Ship both IDs (an alias plugin that redirects)**: Rejected. Grafana has no plugin alias mechanism; a second app plugin would need its own provisioning and secure settings and would double the proxy surface for a one-time move.

## Consequences

- Upgrades follow the one-time steps in `MIGRATION.md` (*Upgrade from OpenEgiz v2.0.0 to v2.1*). Provisioned Compose and Helm installs need no manual step; UI-entered app settings must be re-entered.
- The Plugin Bundle init container deletes a stale `ertis-opentwins-app` directory from a reused plugins volume.
- The legacy ID may only appear in migration notes, ADRs, the changelog, and the Plugin Bundle packaging; `scripts/repo-hygiene.py` and `scripts/helm-lint.sh` no longer allow it elsewhere.
