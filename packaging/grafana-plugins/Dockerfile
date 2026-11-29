# OpenEgiz Plugin Bundle init container (issue #72, ADR-0005).
#
# Delivers both source-built OpenEgiz plugins and the vendored Unity panel
# into the shared Grafana plugins volume with no downloads at deploy time.
#
# Multi-arch: the frontend webpack build produces platform-independent static
# assets on $BUILDPLATFORM, the Identity Proxy is cross-compiled,
# and the final busybox runtime stage builds natively for linux/amd64 and
# linux/arm64 (`docker buildx build --platform linux/amd64,linux/arm64`).

FROM --platform=$BUILDPLATFORM docker.io/library/node:22.23.5-alpine AS builder
WORKDIR /src
COPY plugins/grafana-app/package.json plugins/grafana-app/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY plugins/grafana-app/ ./
RUN npm run typecheck && npm run build && node -e ' \
  const fs = require("node:fs"), crypto = require("node:crypto"), path = require("node:path"); \
  const dist = path.resolve("dist"); \
  const meta = JSON.parse(fs.readFileSync(path.join(dist, "plugin.json"), "utf8")); \
  if (meta.id !== "openegiz-app" || meta.name !== "OpenEgiz" || meta.info?.author?.name !== "ERTIS") process.exit(1); \
  const identity = JSON.parse(fs.readFileSync(path.join(dist, "datasource/plugin.json"), "utf8")); \
  if (identity.id !== "openegiz-identity-datasource" || identity.executable !== "gpx_openegiz_identity") process.exit(1); \
  if (!fs.existsSync(path.join(dist, "datasource/module.js"))) process.exit(1); \
  if (!fs.readFileSync(path.join(dist, "LICENSE"), "utf8").includes("Apache License")) process.exit(1); \
  for (const svg of ["img/logo-mark.svg", "img/logo.svg", "img/logo-light.svg", "img/default-twin.svg"]) { \
    if (fs.readFileSync(path.join(dist, svg), "utf8").toLowerCase().includes("<text")) process.exit(1); \
  } \
  const mod = fs.readFileSync(path.join(dist, "module.js"), "utf8"); \
  const chunks = fs.readdirSync(dist).filter((f) => f.endsWith(".js") && f !== "module.js"); \
  const m = mod.match(/sriHashes=\{([\s\S]*?)\}/); \
  if (chunks.length && !m) process.exit(1); \
  if (m) { \
    const names = mod.match(/\.u=(\w+)=>\(\(\{([^}]+)\}\[\1\]\|\|\1\)/); \
    const chunkNames = Object.fromEntries([...(names?.[2] ?? "").matchAll(/(\d+):"([A-Za-z0-9_-]+)"/g)].map((x) => [x[1], x[2]])); \
    const pinned = Object.fromEntries([...m[1].matchAll(/(\d+):"(sha256-[A-Za-z0-9+/=]+)"/g)].map((x) => [(chunkNames[x[1]] ?? x[1]) + ".js", x[2]])); \
    for (const c of Object.keys(pinned)) { \
      if (!chunks.includes(c)) process.exit(1); \
    } \
    for (const c of chunks) { \
      const actual = "sha256-" + crypto.createHash("sha256").update(fs.readFileSync(path.join(dist, c))).digest("base64"); \
      if (pinned[c] !== actual) process.exit(1); \
    } \
  } \
  console.log("dist bundle verified inside image build");'

FROM --platform=$BUILDPLATFORM docker.io/library/golang:1.27.4-alpine AS backend
ARG TARGETARCH
WORKDIR /src
COPY plugins/grafana-app/go.mod plugins/grafana-app/go.sum ./
RUN go mod download
COPY plugins/grafana-app/pkg/ ./pkg/
RUN CGO_ENABLED=0 GOOS=linux GOARCH=$TARGETARCH go build -trimpath -ldflags "-s -w" \
    -o /dist/datasource/gpx_openegiz_identity_linux_$TARGETARCH ./pkg

FROM --platform=$BUILDPLATFORM docker.io/library/node:22.23.5-alpine AS gltf-builder
WORKDIR /src
COPY plugins/gltf-panel/package.json plugins/gltf-panel/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY plugins/gltf-panel/ ./
RUN npm run typecheck && npm run build

FROM docker.io/library/busybox:1.38
ARG TARGETARCH
LABEL org.opencontainers.image.title="openegiz-grafana-plugins" \
      org.opencontainers.image.description="OpenEgiz Grafana Plugin Bundle init container" \
      org.opencontainers.image.source="https://github.com/openegiz-io/openegiz"
COPY --from=builder /src/dist /bundle/openegiz-app
COPY --from=backend --chmod=755 /dist/datasource/ /bundle/openegiz-app/datasource/
RUN test -x /bundle/openegiz-app/datasource/gpx_openegiz_identity_linux_$TARGETARCH
COPY --from=gltf-builder /src/dist /bundle/openegiz-gltf-panel
COPY vendor/grafana-plugins/ertis-unity-panel.zip /bundle/ertis-unity-panel.zip
COPY packaging/grafana-plugins/install-plugins.sh /usr/local/bin/install-plugins
ENV PLUGINS_DIR=/plugins
ENTRYPOINT ["/bin/sh", "/usr/local/bin/install-plugins"]
