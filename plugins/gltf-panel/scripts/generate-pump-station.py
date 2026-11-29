#!/usr/bin/env python3
"""Generate the bundled pump station as a glTF 2.0 binary."""
import json
import math
import struct
from pathlib import Path

model = {"asset": {"version": "2.0", "generator": "OpenEgiz"},
         "scene": 0, "scenes": [{"nodes": []}], "nodes": [], "meshes": [],
         "accessors": [], "bufferViews": [], "materials": []}
binary = bytearray()


def add_mesh(name, center, size, color, perimeter):
    # Triangulate the caps and the wall of a prism with a counterclockwise XZ perimeter.
    bottom = [(x * size[0], -size[1] / 2, z * size[2]) for x, z in perimeter]
    top = [(x, size[1] / 2, z) for x, _, z in bottom]
    triangles = []
    for i in range(1, len(bottom) - 1):
        triangles.extend((bottom[0], bottom[i], bottom[i + 1], top[0], top[i + 1], top[i]))
    for i in range(len(bottom)):
        j = (i + 1) % len(bottom)
        triangles.extend((bottom[i], top[i], bottom[j], bottom[j], top[i], top[j]))

    index = len(model["nodes"])
    start = len(binary)
    for vertex in triangles:
        binary.extend(struct.pack("<3f", *vertex))
    model["bufferViews"].append({"buffer": 0, "byteOffset": start, "byteLength": len(binary) - start,
                                 "target": 34962})
    model["accessors"].append({"bufferView": index, "componentType": 5126, "count": len(triangles),
                               "type": "VEC3", "min": [min(axis) for axis in zip(*triangles)],
                               "max": [max(axis) for axis in zip(*triangles)]})
    model["materials"].append({"name": name, "pbrMetallicRoughness": {
        "baseColorFactor": [*color, 1], "metallicFactor": 0, "roughnessFactor": 0.8}})
    model["meshes"].append({"primitives": [{"attributes": {"POSITION": index}, "material": index}]})
    model["nodes"].append({"name": name, "mesh": index, "translation": center})
    model["scenes"][0]["nodes"].append(index)


box = [(-0.5, -0.5), (0.5, -0.5), (0.5, 0.5), (-0.5, 0.5)]
round_base = [(0.5 * math.cos(math.tau * i / 24), 0.5 * math.sin(math.tau * i / 24)) for i in range(24)]
add_mesh("Floor", [0, -0.12, 0], [6, 0.24, 3.6], [0.15, 0.20, 0.24], box)
add_mesh("Tank", [-1.65, 1.1, -0.35], [1.7, 2.2, 1.7], [0.13, 0.45, 0.63], round_base)
add_mesh("Pipe", [-0.2, 0.46, -0.35], [2.3, 0.22, 0.22], [0.48, 0.53, 0.57], box)
add_mesh("Pump", [0.75, 0.42, 0], [1.15, 0.84, 0.9], [0.10, 0.34, 0.32], box)
add_mesh("Impeller", [0.75, 0.55, 0.54], [0.68, 0.19, 0.18], [0.92, 0.51, 0.09], box)
add_mesh("Valve", [1.98, 0.74, -0.22], [0.25, 0.2, 0.74], [0.65, 0.20, 0.12], box)
model["nodes"][4]["rotation"] = [0, 0, math.sin(math.pi / 8), math.cos(math.pi / 8)]
add_mesh("Outlet", [1.7, 0.45, -0.22], [1.15, 0.22, 0.22], [0.48, 0.53, 0.57], box)
add_mesh("Valve stem", [1.98, 0.56, -0.22], [0.17, 0.33, 0.17], [0.34, 0.39, 0.43], round_base)

model["buffers"] = [{"byteLength": len(binary)}]
scene_json = json.dumps(model, separators=(",", ":")).encode()
scene_json += b" " * (-len(scene_json) % 4)
payload = struct.pack("<I4s", len(scene_json), b"JSON") + scene_json
payload += struct.pack("<I4s", len(binary), b"BIN\0") + binary
output = Path(__file__).resolve().parents[1] / "src/static/pump-station.glb"
output.write_bytes(struct.pack("<4sII", b"glTF", 2, 12 + len(payload)) + payload)
