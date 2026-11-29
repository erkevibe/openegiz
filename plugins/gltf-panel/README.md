# OpenEgiz 3D Scene (glTF)

This Grafana 12+ panel displays glTF 2.0 3D Scenes and binds named nodes to Twin
Telemetry. The Plugin Bundle includes an offline pump station example at
`public/plugins/openegiz-gltf-panel/static/pump-station.glb`.

## Data frames

The panel accepts numeric values from any Grafana datasource. For each binding
it looks for the configured `field` and `thingId` in either form.

| Frame shape | Twin ID | Value |
|---|---|---|
| Table | Value of the `thingId` column in the row | Column named `field`, e.g. `temperature` |
| Series | Value field label `labels.thingId` | Field named `field` or with matching `config.displayName` |

The latest matching numeric value wins using Grafana's time field (epoch
milliseconds). Equal timestamps use the last match. If no matching row has a
timestamp, the last matching row in frame order wins. Missing numeric values
leave the node's original appearance and pose.

## Options

Set **3D Scene URL** to an HTTP(S) URL or same-origin path to a `.glb` or
`.gltf` file. The viewing browser must be able to fetch the scene and any external
buffers and textures. Export without DRACO or meshopt compression.

Use **Bindings** to enter a node name, Twin ID, and value field. The list has a
JSON editor for optional rules on each binding. **Import JSON** replaces the
list with a JSON array and **Export JSON** writes the current list to the text
area. For example:

```json
[
  {
    "node": "Tank",
    "thingId": "org.openegiz.example:pump-station-01",
    "field": "temperature",
    "color": { "thresholds": [{ "value": 50, "color": "#f2cc0c" }] },
    "visible": { "op": ">=", "value": 0 },
    "rotate": { "axis": "y", "inputMin": 0, "inputMax": 100, "outMinDeg": 0, "outMaxDeg": 90 },
    "translate": { "axis": "x", "inputMin": 0, "inputMax": 100, "outMin": 0, "outMax": 0.5 }
  }
]
```

The largest threshold at or below the value sets the color. Values below
all thresholds use the original material. Visibility supports `>`, `>=`, `<`,
`<=`, `==`, and `!=`. Rotation and translation interpolate over the input range,
clamp to its ends, and offset the original pose. Node names are case-sensitive.
With duplicate names, the panel uses the first node in scene traversal order.

The camera auto-fits by default. To keep a starting viewpoint, save the camera
position and target as three-coordinate arrays in **Camera**. Use **Background**
to follow the Grafana theme, show a transparent background, or select a color.
Create a dashboard variable (default `twin`) and set **Selection variable** to
its name. Clicking a bound node highlights it and writes its Twin ID to that
variable. Drag to orbit and scroll to zoom.

To regenerate the sample, run `python3 scripts/generate-pump-station.py` from
this plugin directory.
