# Changelog

## 2.1.0

- Adopted `ertis-research/grafana-app-opentwins` v2.0.2 into the OpenEgiz monorepo (ADR-0005), preserving Apache-2.0 licensing and ERTIS Research Group attribution.
- Removed dead upstream UI sections (Agents, Simulations, and Kafka connection forms).
- Migrated routing from deprecated React Router v5 APIs to React Router v6 (`react-router`) for Grafana 12+ compatibility.
- Replaced branding assets with self-contained outlined OpenEgiz SVGs (mark-only nav icon, theme-aware header logos, and bundled Twin placeholder).
