#!/bin/sh
# Plugin Bundle init-container entrypoint: install the source-built OpenEgiz
# Grafana app plugin (`ertis-opentwins-app`) and the Unity 3D Scene panel
# (`ertis-unity-panel`) into the plugins volume shared with Grafana, then exit 0.
#
# Nothing is downloaded at runtime. The target directory is configurable for
# Helm/Compose volume layouts via PLUGINS_DIR.
set -eu

: "${PLUGINS_DIR:=/plugins}"
mkdir -p "$PLUGINS_DIR"

# 1. Source-built OpenEgiz Grafana app plugin (ADR-0005)
rm -rf "${PLUGINS_DIR:?}/ertis-opentwins-app"
cp -r /bundle/ertis-opentwins-app "$PLUGINS_DIR/ertis-opentwins-app"
test -f "$PLUGINS_DIR/ertis-opentwins-app/plugin.json"
echo "installed ertis-opentwins-app -> $PLUGINS_DIR/ertis-opentwins-app"

# 2. Unity 3D Scene panel plugin (preserved until native glTF panel milestone)
rm -rf "${PLUGINS_DIR:?}/ertis-unity-panel"
unzip -q -o /bundle/ertis-unity-panel.zip -d "$PLUGINS_DIR"
test -f "$PLUGINS_DIR/ertis-unity-panel/plugin.json"
echo "installed ertis-unity-panel -> $PLUGINS_DIR/ertis-unity-panel"

echo "OpenEgiz plugin bundle installed into $PLUGINS_DIR"
