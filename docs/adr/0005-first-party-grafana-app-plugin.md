---
status: accepted
---

# First-party Grafana app plugin source in the monorepo

OpenEgiz will adopt the upstream Apache-2.0 Grafana app plugin source (`ertis-research/grafana-app-opentwins` v2.0.2, commit `8463e8bf5b2a2a550222630769e0eb32bdb4f013`) directly into `plugins/grafana-app/` in the monorepo and build the **Plugin Bundle** container image (`packaging/grafana-plugins/Dockerfile`) reproducibly from TypeScript/React source across `linux/amd64` and `linux/arm64`. This supersedes the app-plugin byte-patching decision of [ADR-0002](0002-extended-api-and-plugin-packaging.md) while keeping the operator interface inside Grafana as an app plugin.

During `v2.1`, the plugin keeps its existing Grafana plugin identifier (`ertis-opentwins-app`) so existing `v2.0.0` provisioning, plugin proxy routes (`/api/plugin-proxy/ertis-opentwins-app/...`), and navigation URLs continue working with zero breaking migration. Source ownership enables removing dead upstream UI sections (Agents, Simulations, and Kafka connection forms), migrating deprecated React Router v5 APIs to React Router v6 for Grafana 12+ compatibility, replacing branding assets with self-contained outlined SVGs, and retiring the vendored upstream app zip archive and byte-patching/SRI-rewriting scripts. The Unity **3D Scene** panel (`ertis-unity-panel`) remains packaged alongside the app plugin until a native glTF panel replaces it.

## Considered Options

- **Continue byte-patching vendored upstream zips (ADR-0002)**: Rejected because dead upstream sections (Agents, Simulations, Kafka) remain visible to operators, deprecated React Router v5 APIs risk breaking on upcoming Grafana 12+ releases, and byte-level string/SRI patching cannot support bug fixes, UX improvements, or future Go backend capabilities.
- **Build a standalone SPA outside Grafana**: Rejected because Grafana already provides operator authentication, dashboards, InfluxDB time-series visualization, and the plugin proxy to Ditto and the Extended API; a standalone SPA would duplicate shell, auth, and deployment surface.
- **Rename the plugin identifier to `openegiz-app` in `v2.1`**: Rejected for this parity-and-cleanup milestone to avoid breaking existing Grafana provisioning and bookmarks; deferred to the follow-on UX and migration spec.

## Consequences

- `plugins/grafana-app/` is the single source of truth for the Grafana app plugin, built with `@grafana/create-plugin`'s webpack toolchain inside a multi-stage multi-arch container build (`packaging/grafana-plugins/Dockerfile`).
- `make lint` and CI type-check, lint, and compile `plugins/grafana-app/` from source instead of running byte-patch reproducibility checks on a vendored app zip.
- Upstream ERTIS Research Group attribution and Apache-2.0 license notices are preserved in `plugins/grafana-app/LICENSE`, `plugins/grafana-app/src/plugin.json`, and `NOTICE`.
- The vendored `ertis-opentwins-app.zip` archives and legacy `patch-branding.py` / SRI-rewriting pipeline are retired; `vendor/grafana-plugins/` retains `ertis-unity-panel.zip` as a frozen patched artifact (1-line README attribution update over upstream v1.0.0; both upstream and patched SHA-256 digests are recorded in `vendor/grafana-plugins/README.md`) until the native glTF panel milestone.
