"""Pure-Python GeoPackage (GPKG) binary geometry parser and geodesic helpers."""

from __future__ import annotations

import math
import struct
from dataclasses import dataclass

_ENVELOPE_BYTES = {0: 0, 1: 32, 2: 48, 3: 48, 4: 64}
_EARTH_RADIUS_M = 6_371_008.8


@dataclass(frozen=True)
class ParsedGeometry:
    geom_type: str
    start_lon: float
    start_lat: float
    end_lon: float
    end_lat: float
    mid_lon: float
    mid_lat: float
    wkt: str


def haversine_m(lon1: float, lat1: float, lon2: float, lat2: float) -> float:
    """Great-circle distance in meters between two WGS84 (lon, lat) points."""
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    dphi = phi2 - phi1
    dlambda = math.radians(lon2 - lon1)
    a = (
        math.sin(dphi * 0.5) ** 2
        + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda * 0.5) ** 2
    )
    return 2.0 * _EARTH_RADIUS_M * math.asin(min(1.0, math.sqrt(max(0.0, a))))


def _dims_for_wkb_type(gtype: int) -> tuple[int, int]:
    """Return (base_type, coord_dimensions) for ISO or EWKB geometry type."""
    has_z = bool(gtype & 0x80000000)
    has_m = bool(gtype & 0x40000000)
    clean = gtype & 0x0FFFFFFF
    if clean >= 3000:
        return clean - 3000, 4
    if clean >= 2000:
        return clean - 2000, 3
    if clean >= 1000:
        return clean - 1000, 3
    dims = 2 + (1 if has_z else 0) + (1 if has_m else 0)
    return clean, dims


def _fmt_pt(lon: float, lat: float) -> str:
    return f"{lon:.6f} {lat:.6f}"


def parse_gpkg_geometry(blob: bytes | memoryview | None) -> ParsedGeometry | None:
    """Parse a GeoPackage binary geometry blob into endpoints, midpoint, and WKT."""
    if not blob:
        return None
    raw = bytes(blob)
    if len(raw) < 8 or raw[:2] != b"GP":
        return None
    flags = raw[3]
    is_empty = bool((flags >> 4) & 0x01)
    if is_empty:
        return None
    env_ind = (flags >> 1) & 0x07
    env_size = _ENVELOPE_BYTES.get(env_ind)
    if env_size is None:
        return None
    offset = 8 + env_size
    if offset + 5 > len(raw):
        return None
    wkb = raw[offset:]
    byte_order = "<" if wkb[0] == 1 else ">"
    gtype = struct.unpack_from(byte_order + "I", wkb, 1)[0]
    base_type, dims = _dims_for_wkb_type(gtype)
    stride = 8 * dims

    if base_type == 1:  # Point
        if 5 + 16 > len(wkb):
            return None
        lon, lat = struct.unpack_from(byte_order + "dd", wkb, 5)
        return ParsedGeometry(
            geom_type="Point",
            start_lon=lon,
            start_lat=lat,
            end_lon=lon,
            end_lat=lat,
            mid_lon=lon,
            mid_lat=lat,
            wkt=f"POINT({_fmt_pt(lon, lat)})",
        )

    if base_type == 2:  # LineString
        n_pts = struct.unpack_from(byte_order + "I", wkb, 5)[0]
        if n_pts == 0:
            return None
        pts: list[tuple[float, float]] = []
        pos = 9
        for _ in range(n_pts):
            lon, lat = struct.unpack_from(byte_order + "dd", wkb, pos)
            pts.append((lon, lat))
            pos += stride
        mid = pts[len(pts) // 2]
        wkt = "LINESTRING(" + ", ".join(_fmt_pt(x, y) for x, y in pts) + ")"
        return ParsedGeometry(
            geom_type="LineString",
            start_lon=pts[0][0],
            start_lat=pts[0][1],
            end_lon=pts[-1][0],
            end_lat=pts[-1][1],
            mid_lon=mid[0],
            mid_lat=mid[1],
            wkt=wkt,
        )

    if base_type == 5:  # MultiLineString
        n_lines = struct.unpack_from(byte_order + "I", wkb, 5)[0]
        if n_lines == 0:
            return None
        pos = 9
        lines: list[list[tuple[float, float]]] = []
        flat_pts: list[tuple[float, float]] = []
        for _ in range(n_lines):
            bo = "<" if wkb[pos] == 1 else ">"
            lt = struct.unpack_from(bo + "I", wkb, pos + 1)[0]
            _, ldims = _dims_for_wkb_type(lt)
            lstride = 8 * ldims
            n_pts = struct.unpack_from(bo + "I", wkb, pos + 5)[0]
            pos += 9
            line_pts: list[tuple[float, float]] = []
            for _ in range(n_pts):
                lon, lat = struct.unpack_from(bo + "dd", wkb, pos)
                line_pts.append((lon, lat))
                flat_pts.append((lon, lat))
                pos += lstride
            if line_pts:
                lines.append(line_pts)
        if not flat_pts:
            return None
        mid = flat_pts[len(flat_pts) // 2]
        parts_wkt = [
            "(" + ", ".join(_fmt_pt(x, y) for x, y in line) + ")" for line in lines
        ]
        wkt = "MULTILINESTRING(" + ", ".join(parts_wkt) + ")"
        return ParsedGeometry(
            geom_type="MultiLineString",
            start_lon=flat_pts[0][0],
            start_lat=flat_pts[0][1],
            end_lon=flat_pts[-1][0],
            end_lat=flat_pts[-1][1],
            mid_lon=mid[0],
            mid_lat=mid[1],
            wkt=wkt,
        )

    return None
