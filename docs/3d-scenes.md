# 3D Scenes

The Unity Grafana panel loads a compiled WebGL scene. Prepare the scene, serve the files where viewers' browsers can reach them, and connect the panel to Twin data.

## Prepare the build

In Unity, target WebGL and set **Player Settings → Publishing Settings → Compression Format** to **Disabled**. The panel needs the four uncompressed files `*.loader.js`, `*.framework.js`, `*.data`, and `*.wasm`. Use names without spaces or URL-encode spaces as `%20`. Set `WebGLInput.captureAllKeyboardInput = false` in an always-active script so the dashboard keeps its keyboard input.

From the repository root, copy your files into `build/` with `make copy-build SRC=/path/to/unity-output`. This replaces existing files with the four matching extensions. To try a sample scene, use `make unity-demo`, which downloads an approximately 88 MB build.

## Serve the files

| Deployment | Upload | Browser URL |
|---|---|---|
| Compose Dev Profile | Copy into `build/` | `http://localhost:8090/build/<filename>` |
| Compose Production Profile | Copy into `build/` | `https://twins.example.com/build/<filename>` |
| Kubernetes | Copy into `build/`, then run `make upload-build RELEASE_NAME=plant NAMESPACE=twins` | `https://scenes.example.com/build/<filename>` or the equivalent port-forward URL |

Compose serves the local directory. Helm uploads files to the 3D Scene server's PVC, so they survive pod restarts and upgrades. Paste each complete file URL into Grafana. Keep the scene URLs on HTTPS if the dashboard uses HTTPS, and make sure the viewing browser trusts the certificate.

## Connect the panel to Twins

1. Add a visualization of type **Unity**. Under **Unity model**, choose **External links** and paste the four file URLs.
2. Add the following query to return a `thingId` column and a row per Twin.

   ```sql
   SELECT thing_id AS "thingId",
          max(value_num) FILTER (WHERE feature = 'voltage_v') AS voltage_v,
          max(value_num) FILTER (WHERE feature = 'current_a') AS current_a,
          max(value_num) FILTER (WHERE feature = 'active_power_kw') AS active_power_kw
   FROM telemetry_latest
   WHERE thing_id LIKE 'org.openegiz:oven-%'
   GROUP BY thing_id
   ```

   List one `max(...) FILTER (WHERE feature = ...)` column per feature, using the Example Oven features `voltage_v`, `current_a`, `active_power_kw`, and `power_factor`. For text features, select `max(value_str) FILTER (...)` in the same way.
3. Under **Send data to Unity**, choose **Send data to GameObjects by ID column** with ID column `thingId` and function `SetValues`.

Name each active GameObject after its Twin ID, such as `org.openegiz:oven-01`. The panel calls `SendMessage(<thingId>, "SetValues", json)` on dashboard refresh. The receiver takes a JSON string with a `series` object such as `{"series":{"voltage_v":221.4}}`. Multiple rows with overlapping columns can make `series` an array. Use a JSON parser that supports dynamic property names, such as Newtonsoft JSON. If the receiver is missing, check the browser console and verify the GameObject name and method. The panel sends frames from every query and skips sending while in panel edit mode.

To filter a dashboard after selecting a scene object, map a scene event to an existing dashboard variable under **Receive data from Unity**. Add the following event dispatcher to a WebGL JavaScript plugin such as `Assets/Plugins/WebGL/Grafana.jslib`.

```javascript
mergeInto(LibraryManager.library, {
  SelectTwin: function (id) {
    window.dispatchReactUnityEvent("SelectTwin", UTF8ToString(id));
  }
});
```

Call it from C# through `[DllImport("__Internal")] static extern void SelectTwin(string id);`. Grafana sets the mapped dashboard variable to the event's first argument.
