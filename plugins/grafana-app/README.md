# OpenEgiz Grafana App Plugin

First-party Grafana app plugin source for OpenEgiz (`ertis-opentwins-app`), adopted from [ertis-research/grafana-app-opentwins](https://github.com/ertis-research/grafana-app-opentwins) v2.0.2 under the Apache License, Version 2.0 (see [LICENSE](LICENSE) and [ADR-0005](../../docs/adr/0005-first-party-grafana-app-plugin.md)).

## Development

```bash
npm ci
npm run typecheck
npm run lint
npm run build
```

Production bundles are built inside the multi-stage, multi-arch Plugin Bundle image at [packaging/grafana-plugins/Dockerfile](../../packaging/grafana-plugins/Dockerfile).

## Attribution & Modifications (Apache-2.0 §4)

Derived from [OpenTwins](https://github.com/ertis-research/opentwins) (`ertis-research/grafana-app-opentwins`, commit `8463e8bf5b2a2a550222630769e0eb32bdb4f013`), Copyright ERTIS Research Group, University of Malaga. Licensed under Apache-2.0.

Modified by OpenEgiz contributors:
- Removed dead upstream sections (Agents, Simulations, Kafka connection forms).
- Migrated routing from React Router v5 (`react-router-dom`) to React Router v6 (`react-router`) for Grafana 12+ compatibility.
- Replaced branding assets with self-contained outlined OpenEgiz SVGs and bundled default Twin artwork.
- Hardened edit-route form state handling and deterministic webpack production builds.
