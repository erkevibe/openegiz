# OpenEgiz first-party multi-arch PostGIS image (ADR-0011).
#
# Upstream `postgis/postgis` publishes linux/amd64 only; layering Debian's
# PostGIS 3 packages on official pinned multi-arch PostgreSQL 17 provides
# reproducible linux/amd64 and linux/arm64 builds for Offline Bundle parity
# (ADR-0004) without relying on third-party personal registries.

FROM docker.io/library/postgres:17.12-bookworm

LABEL org.opencontainers.image.title="openegiz-postgis" \
      org.opencontainers.image.description="OpenEgiz multi-arch PostGIS database for the Geospatial Capability Overlay" \
      org.opencontainers.image.source="https://github.com/openegiz-io/openegiz"

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
       postgresql-17-postgis-3 \
       postgresql-17-postgis-3-scripts \
    && rm -rf /var/lib/apt/lists/*

COPY 10-postgis.sql /docker-entrypoint-initdb.d/10-postgis.sql
