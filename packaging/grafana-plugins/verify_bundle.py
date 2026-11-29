#!/usr/bin/env python3
"""Static integrity check for the OpenEgiz Plugin Bundle (ADR-0005).

Run by `make lint` after `plugins/grafana-app` has been built from source:

1. Source-built app plugin (`plugins/grafana-app/dist/`):
   - `plugin.json` carries `id == "openegiz-app"`, `name == "OpenEgiz"`,
     and preserves ERTIS Research attribution (`info.author.name == "ERTIS"`).
   - The nested Identity Proxy datasource metadata and frontend module exist.
   - `LICENSE` (Apache-2.0) is present in `dist/`.
   - `img/logo-mark.svg` and `img/logo.svg` exist and contain zero `<text`
     elements (self-contained outlined SVGs without external font dependencies).
   - Every chunk pinned in `module.js`'s `sriHashes` matches its SHA-256 SRI
     digest, and no root JavaScript chunk is shipped unpinned.
2. Source-built glTF 3D Scene panel: verifies metadata, license, module, SRI
   and the bundled glTF 2.0 binary sample.
3. Vendored Unity 3D Scene panel (`vendor/grafana-plugins/ertis-unity-panel.zip`):
   - Unpacks cleanly and `ertis-unity-panel/plugin.json` carries
     `id == "ertis-unity-panel"`.

    python3 packaging/grafana-plugins/verify_bundle.py [--root DIR]
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import re
import struct
import zipfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent.parent

SRI_BLOCK = re.compile(rb"sriHashes=\{(.*?)\}", re.S)
SRI_ENTRY = re.compile(rb"(\d+):\"(sha256-[A-Za-z0-9+/=]+)\"")
CHUNK_NAMES = re.compile(rb"\.u=(\w+)=>\(\(\{([^}]+)\}\[\1\]\|\|\1\)")
NAMED_CHUNK = re.compile(rb'(\d+):"([A-Za-z0-9_-]+)"')


def sri(blob: bytes) -> str:
    return "sha256-" + base64.b64encode(hashlib.sha256(blob).digest()).decode()


def check_source_app(root: Path) -> list[str]:
    out: list[str] = []
    dist = root / "plugins" / "grafana-app" / "dist"
    if not dist.is_dir():
        return [f"!! {dist}: missing build output (run `npm run build` in plugins/grafana-app)"]

    plugin_json_path = dist / "plugin.json"
    if not plugin_json_path.is_file():
        return ["!! openegiz-app: dist/plugin.json missing"]

    meta = json.loads(plugin_json_path.read_text(encoding="utf-8"))
    if meta.get("id") != "openegiz-app":
        out.append(f"!! openegiz-app: plugin id is {meta.get('id')!r}, want 'openegiz-app'")
    elif meta.get("name") != "OpenEgiz":
        out.append(f"!! openegiz-app: plugin name is {meta.get('name')!r}, want 'OpenEgiz'")
    else:
        out.append(f"    openegiz-app: id {meta['id']} name {meta['name']!r} v{meta.get('info', {}).get('version')}")

    author = meta.get("info", {}).get("author", {}).get("name")
    if author != "ERTIS":
        out.append(f"!! openegiz-app: info.author.name is {author!r}, must preserve 'ERTIS'")

    identity_path = dist / "datasource" / "plugin.json"
    if not identity_path.is_file():
        out.append("!! openegiz-identity-datasource: dist/datasource/plugin.json missing")
    else:
        identity = json.loads(identity_path.read_text(encoding="utf-8"))
        if identity.get("id") != "openegiz-identity-datasource" or identity.get("executable") != "gpx_openegiz_identity":
            out.append("!! openegiz-identity-datasource: unexpected plugin id or executable name")
    if not (dist / "datasource" / "module.js").is_file():
        out.append("!! openegiz-identity-datasource: dist/datasource/module.js missing")

    license_path = dist / "LICENSE"
    if not license_path.is_file() or "Apache License" not in license_path.read_text(encoding="utf-8", errors="replace"):
        out.append("!! openegiz-app: dist/LICENSE missing or not Apache-2.0")
    else:
        out.append("    openegiz-app: Apache-2.0 LICENSE present")

    for svg_rel in ("img/logo-mark.svg", "img/logo.svg", "img/logo-light.svg", "img/default-twin.svg"):
        svg_path = dist / svg_rel
        if not svg_path.is_file():
            out.append(f"!! openegiz-app: missing {svg_rel}")
            continue
        svg_text = svg_path.read_text(encoding="utf-8")
        if "<text" in svg_text.lower():
            out.append(f"!! openegiz-app: {svg_rel} contains <text> element (must be outlined paths)")
        else:
            out.append(f"    openegiz-app: {svg_rel} ok (self-contained outlined SVG)")

    return out + check_module(dist, "openegiz-app")


def check_source_gltf(root: Path) -> list[str]:
    plugin_id = "openegiz-gltf-panel"
    dist = root / "plugins" / "gltf-panel" / "dist"
    if not (dist / "plugin.json").is_file():
        return [f"!! {plugin_id}: dist/plugin.json missing (run npm run build)"]
    out = []
    meta = json.loads((dist / "plugin.json").read_text(encoding="utf-8"))
    if meta.get("id") != plugin_id or meta.get("name") != "OpenEgiz 3D Scene (glTF)":
        out.append(f"!! {plugin_id}: unexpected plugin id or name")
    license_path = dist / "LICENSE"
    if not license_path.is_file() or "Apache License" not in license_path.read_text(encoding="utf-8"):
        out.append(f"!! {plugin_id}: dist/LICENSE missing or not Apache-2.0")
    sample = dist / "static" / "pump-station.glb"
    if not sample.is_file():
        out.append(f"!! {plugin_id}: missing sample 3D Scene")
    else:
        blob = sample.read_bytes()
        if len(blob) < 20 or len(blob) >= 200_000 or struct.unpack("<4sII", blob[:12]) != (b"glTF", 2, len(blob)):
            out.append(f"!! {plugin_id}: invalid sample glTF 2.0 header or size")
        else:
            out.append(f"    {plugin_id}: sample glTF 2.0 header ok ({len(blob)} bytes)")
    return out + check_module(dist, plugin_id)


def check_module(dist: Path, plugin_id: str) -> list[str]:
    out: list[str] = []
    module_path = dist / "module.js"
    if not module_path.is_file():
        out.append(f"!! {plugin_id}: dist/module.js missing")
        return out

    root_chunks = {p.name: p for p in dist.glob("*.js") if p.is_file() and p != module_path}
    module = module_path.read_bytes()
    names_block = CHUNK_NAMES.search(module)
    names = (
        {int(cid): name.decode() for cid, name in NAMED_CHUNK.findall(names_block.group(2))}
        if names_block else {}
    )
    block = SRI_BLOCK.search(module)
    if block is None:
        if root_chunks:
            out.append(
                f"!! {plugin_id}: chunk(s) {sorted(root_chunks)} shipped without sriHashes block"
            )
        else:
            out.append(f"    {plugin_id}: no sriHashes block (single-chunk plugin)")
        return out

    pinned = {
        f"{names.get(int(cid), cid.decode())}.js": digest.decode()
        for cid, digest in SRI_ENTRY.findall(block.group(1))
    }
    if not pinned:
        out.append(f"!! {plugin_id}: sriHashes block parses to no entries")
        return out

    for filename, want in sorted(pinned.items()):
        if filename not in root_chunks:
            out.append(f"!! {plugin_id}: chunk {filename} pinned but absent from dist/")
            continue
        actual = sri(root_chunks[filename].read_bytes())
        if actual != want:
            out.append(f"!! {plugin_id}: chunk {filename} SRI drift: pinned {want}, actual {actual}")
        else:
            out.append(f"    {plugin_id}: chunk {filename} SRI ok  {actual}")

    unpinned = sorted(set(root_chunks) - set(pinned))
    if unpinned:
        out.append(f"!! {plugin_id}: chunk(s) {unpinned} shipped unpinned in sriHashes")

    return out


def check_unity_zip(root: Path) -> list[str]:
    out: list[str] = []
    name = "ertis-unity-panel.zip"
    plugin_id = "ertis-unity-panel"
    path = root / "vendor" / "grafana-plugins" / name
    if not path.is_file():
        return [f"!! {name}: missing at {path}"]

    with zipfile.ZipFile(path) as z:
        if z.testzip() is not None:
            return [f"!! {name}: corrupt entry in archive"]
        meta = json.loads(z.read(f"{plugin_id}/plugin.json"))
        if meta.get("id") != plugin_id:
            out.append(f"!! {name}: plugin id is {meta.get('id')!r}, want {plugin_id!r}")
        else:
            out.append(f"    {name}: id {plugin_id} v{meta.get('info', {}).get('version')}")
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--root", type=Path, default=REPO_ROOT,
                    help="repository root (default: the one containing this script)")
    args = ap.parse_args()
    root = args.root.resolve()

    print("== source-built app plugin (plugins/grafana-app/dist/)", flush=True)
    failures = 0
    for line in check_source_app(root):
        print(line)
        failures += line.startswith("!!")

    print("\n== source-built glTF panel (plugins/gltf-panel/dist/)", flush=True)
    for line in check_source_gltf(root):
        print(line)
        failures += line.startswith("!!")

    print("\n== vendored Unity 3D Scene panel", flush=True)
    for line in check_unity_zip(root):
        print(line)
        failures += line.startswith("!!")

    print(f"\n{'FAILED' if failures else 'plugin bundle verified'}"
          f"{f' ({failures} problem(s))' if failures else ''}")
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
