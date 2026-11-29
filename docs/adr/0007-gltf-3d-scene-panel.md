---
status: accepted
---

# First-party glTF 3D Scene panel next to the legacy Unity panel

OpenEgiz ships a second first-party Grafana plugin, the panel `openegiz-gltf-panel` in `plugins/gltf-panel/`, built from source into the **Plugin Bundle** with the app plugin. It renders standard glTF 2.0 scenes (`.glb` / `.gltf`) with three.js and binds scene nodes to Twins declaratively in the panel options: node name, `thingId`, a value field, and rules for color thresholds, visibility, rotation, and translation. Clicking a bound node sets a dashboard variable. Scene files come from the existing 3D Scene server (`build/` in Compose, the PVC in Helm). A small sample scene ships inside the plugin so the example dashboard works offline in every Deployment Profile.

The Unity panel (`ertis-unity-panel`, ADR-0005) stays in the Plugin Bundle unchanged as an optional legacy visualization, so existing Unity 3D Scenes keep working.

The panel reads Grafana data frames through a storage-neutral contract (a `thingId` column or label plus a value field named in the binding, latest timestamp wins), so the Telemetry storage behind the query can change without changing the panel.

## Considered Options

- **Keep Unity as the only 3D Scene path**: Rejected. It needs the proprietary Unity Editor, ships ~88 MB of uncompressed WebGL files, and binds data through hand-written C# `SendMessage` handlers.
- **Use a community glTF panel**: Rejected. It would be a third-party, unversioned artifact in the Plugin Bundle, against ADR-0002/0005's reproducible, first-party packaging, and none offers the Twin binding and selection model OpenEgiz needs.
- **Replace the Unity panel outright**: Rejected for v2.1 to avoid breaking existing dashboards; removal can follow once users have migrated.

## Consequences

- `make lint`, the Plugin Bundle image build, `verify_bundle.py`, and both smoke suites build and check two first-party plugins.
- DRACO / meshopt-compressed glTF files are not supported yet; the panel reports them explicitly.
- The glossary's **3D Scene** now covers glTF scenes as well as legacy Unity builds.
