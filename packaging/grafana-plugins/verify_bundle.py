#!/usr/bin/env python3
"""Static integrity check for the OpenEgiz Plugin Bundle (ADR-0005).

Run by `make lint` after `plugins/grafana-app` has been built from source:

1. Source-built app plugin (`plugins/grafana-app/dist/`):
   - `plugin.json` carries `id == "ertis-opentwins-app"`, `name == "OpenEgiz"`,
     and preserves ERTIS Research attribution (`info.author.name == "ERTIS"`).
   - `LICENSE` (Apache-2.0) is present in `dist/`.
   - `img/logo-mark.svg` and `img/logo.svg` exist and contain zero `<text`
     elements (self-contained outlined SVGs without external font dependencies).
   - Every chunk pinned in `module.js`'s `sriHashes` matches its SHA-256 SRI
     digest, and no root `<n>.js` chunk is shipped unpinned.
2. Vendored Unity 3D Scene panel (`vendor/grafana-plugins/ertis-unity-panel.zip`):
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
import zipfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent.parent

SRI_BLOCK = re.compile(rb"sriHashes=\{(.*?)\}", re.S)
SRI_ENTRY = re.compile(rb"(\d+):\"(sha256-[A-Za-z0-9+/=]+)\"")
CHUNK_NAME = re.compile(r"^(\d+)\.js$")


def sri(blob: bytes) -> str:
    return "sha256-" + base64.b64encode(hashlib.sha256(blob).digest()).decode()


def check_source_app(root: Path) -> list[str]:
    out: list[str] = []
    dist = root / "plugins" / "grafana-app" / "dist"
    if not dist.is_dir():
        return [f"!! {dist}: missing build output (run `npm run build` in plugins/grafana-app)"]

    plugin_json_path = dist / "plugin.json"
    if not plugin_json_path.is_file():
        return ["!! ertis-opentwins-app: dist/plugin.json missing"]

    meta = json.loads(plugin_json_path.read_text(encoding="utf-8"))
    if meta.get("id") != "ertis-opentwins-app":
        out.append(f"!! ertis-opentwins-app: plugin id is {meta.get('id')!r}, want 'ertis-opentwins-app'")
    elif meta.get("name") != "OpenEgiz":
        out.append(f"!! ertis-opentwins-app: plugin name is {meta.get('name')!r}, want 'OpenEgiz'")
    else:
        out.append(f"    ertis-opentwins-app: id {meta['id']} name {meta['name']!r} v{meta.get('info', {}).get('version')}")

    author = meta.get("info", {}).get("author", {}).get("name")
    if author != "ERTIS":
        out.append(f"!! ertis-opentwins-app: info.author.name is {author!r}, must preserve 'ERTIS'")

    license_path = dist / "LICENSE"
    if not license_path.is_file() or "Apache License" not in license_path.read_text(encoding="utf-8", errors="replace"):
        out.append("!! ertis-opentwins-app: dist/LICENSE missing or not Apache-2.0")
    else:
        out.append("    ertis-opentwins-app: Apache-2.0 LICENSE present")

    for svg_rel in ("img/logo-mark.svg", "img/logo.svg", "img/logo-light.svg", "img/default-twin.svg"):
        svg_path = dist / svg_rel
        if not svg_path.is_file():
            out.append(f"!! ertis-opentwins-app: missing {svg_rel}")
            continue
        svg_text = svg_path.read_text(encoding="utf-8")
        if "<text" in svg_text.lower():
            out.append(f"!! ertis-opentwins-app: {svg_rel} contains <text> element (must be outlined paths)")
        else:
            out.append(f"    ertis-opentwins-app: {svg_rel} ok (self-contained outlined SVG)")

    module_path = dist / "module.js"
    if not module_path.is_file():
        out.append("!! ertis-opentwins-app: dist/module.js missing")
        return out

    root_chunks = {
        int(m.group(1)): p
        for p in dist.iterdir()
        if p.is_file() and (m := CHUNK_NAME.match(p.name))
    }

    module = module_path.read_bytes()
    block = SRI_BLOCK.search(module)
    if block is None:
        if root_chunks:
            out.append(
                f"!! ertis-opentwins-app: numeric chunk(s) {sorted(root_chunks)} shipped without sriHashes block"
            )
        else:
            out.append("    ertis-opentwins-app: no sriHashes block (single-chunk plugin)")
        return out

    pinned = {int(cid): digest.decode() for cid, digest in SRI_ENTRY.findall(block.group(1))}
    if not pinned:
        out.append("!! ertis-opentwins-app: sriHashes block parses to no entries")
        return out

    for cid, want in sorted(pinned.items()):
        if cid not in root_chunks:
            out.append(f"!! ertis-opentwins-app: chunk {cid}.js pinned but absent from dist/")
            continue
        actual = sri(root_chunks[cid].read_bytes())
        if actual != want:
            out.append(f"!! ertis-opentwins-app: chunk {cid} SRI drift: pinned {want}, actual {actual}")
        else:
            out.append(f"    ertis-opentwins-app: chunk {cid} SRI ok  {actual}")

    unpinned = sorted(set(root_chunks) - set(pinned))
    if unpinned:
        out.append(f"!! ertis-opentwins-app: chunk(s) {unpinned} shipped unpinned in sriHashes")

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

    print("\n== vendored Unity 3D Scene panel", flush=True)
    for line in check_unity_zip(root):
        print(line)
        failures += line.startswith("!!")

    print(f"\n{'FAILED' if failures else 'plugin bundle verified'}"
          f"{f' ({failures} problem(s))' if failures else ''}")
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
