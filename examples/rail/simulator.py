#!/usr/bin/env python3
"""Rail observation simulator for OpenEgiz.

Drives a fleet of wagons along examples/rail/network.geojson and emits
detections from cameras, an RFID reader and a track scale as canonical rail
observations (contracts/rail/observation-1.0.schema.json).

    --mode jsonl  write newline-delimited observations to a file
    --mode mqtt   publish to rail/obs/{source_type}/{source_id}

The scenario is seeded: the same --seed produces the same observations, in the
same order, with the same event IDs. Delivery noise (duplicates, reordering) is
applied after generation, so the observation content does not depend on it.

Only the standard library is required. --mode mqtt needs paho-mqtt.
"""

import argparse
import hashlib
import json
import logging
import math
import os
import random
import re
import sys
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any, Final, Iterable, Optional

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from checkdigit import is_valid, make_check_digit  # noqa: E402

log = logging.getLogger("rail-sim")

HERE = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
OBSERVATION_SCHEMA = os.path.join(REPO_ROOT, "contracts", "rail", "observation-1.0.schema.json")

SCHEMA_VERSION: Final = "1.0"
SIM_START = datetime(2026, 12, 9, 8, 0, 0, tzinfo=timezone.utc)
LAT_M_PER_DEG: Final = 111132.0
LON_M_PER_DEG: Final = 111320.0 * math.cos(math.radians(43.2))

DT_S: Final = 1.0
MIN_SPEED_MPS: Final = 5.5
MAX_SPEED_MPS: Final = 11.0
STATION_DWELL_S: Final = (20.0, 75.0)
TERMINUS_DWELL_S: Final = (60.0, 160.0)
YARD_DWELL_S: Final = (90.0, 240.0)

CV_MISREAD_RATE: Final = 0.18
CV_FALSE_POSITIVE_RATE: Final = 0.02
RFID_MISREAD_RATE: Final = 0.03

DUPLICATE_RATE: Final = 0.01
REORDER_RATE: Final = 0.05
REORDER_WINDOW: Final = 3


# ---------------------------------------------------------------------------
# Contract checks
# ---------------------------------------------------------------------------

SOURCE_TYPES = {
    "cv", "rfid", "ble", "uwb", "gnss", "weight", "xray", "das", "acoustic",
    "vibration", "magnetic", "electrical", "lidar", "thermal", "radar",
    "manual", "legacy", "sim",
}
CLOCK_QUALITY = {"ptp", "gnss", "ntp", "device", "unknown"}
ZONES = {"approach", "crossing", "yard", "station", "platform", "in_transit", "unknown"}
DIRECTIONS = {"forward", "reverse", "unknown"}
TRANSPORTS = {"mqtt", "http", "file", "db", "manual"}
MEDIA_KINDS = {"image", "video", "audio", "frame_batch"}
FINGERPRINT_KINDS = {
    "electrical_impedance", "magnetic", "acoustic", "vibration",
    "visual_embedding", "luminescent",
}

_UUID_RE = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
_SHA256_RE = re.compile(r"^[a-f0-9]{64}$")
_THING_ID_RE = re.compile(r"^org\.openegiz\.rail:sensor-[A-Za-z0-9._-]+$")
_WAGON_NUMBER_RE = re.compile(r"^[0-9]{7,8}$")
_STEM_RE = re.compile(r"^[0-9]{7}$")


class ContractError(ValueError):
    """Raised when a generated observation does not satisfy the contract."""


def _fail(path: str, message: str) -> None:
    raise ContractError(f"{path}: {message}")


def _object(value: Any, path: str, required: set[str], allowed: set[str]) -> dict[str, Any]:
    if not isinstance(value, dict):
        _fail(path, "expected an object")
    missing = sorted(required - set(value))
    if missing:
        _fail(path, f"missing required keys {missing}")
    extra = sorted(set(value) - allowed)
    if extra:
        _fail(path, f"additional properties are not allowed: {extra}")
    return value


def _string(value: Any, path: str, pattern: Optional[re.Pattern[str]] = None,
            max_length: Optional[int] = None, enum: Optional[set[str]] = None) -> str:
    if not isinstance(value, str):
        _fail(path, "expected a string")
    if max_length is not None and len(value) > max_length:
        _fail(path, f"longer than {max_length} characters")
    if enum is not None and value not in enum:
        _fail(path, f"{value!r} is not one of {sorted(enum)}")
    if pattern is not None and not pattern.match(value):
        _fail(path, f"{value!r} does not match {pattern.pattern}")
    return value


def _number(value: Any, path: str, minimum: Optional[float] = None,
            maximum: Optional[float] = None, exclusive_maximum: Optional[float] = None) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        _fail(path, "expected a number")
    number = float(value)
    if math.isnan(number) or math.isinf(number):
        _fail(path, "expected a finite number")
    if minimum is not None and number < minimum:
        _fail(path, f"below minimum {minimum}")
    if maximum is not None and number > maximum:
        _fail(path, f"above maximum {maximum}")
    if exclusive_maximum is not None and number >= exclusive_maximum:
        _fail(path, f"not below {exclusive_maximum}")
    return number


def _integer(value: Any, path: str, minimum: Optional[int] = None,
             maximum: Optional[int] = None) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        _fail(path, "expected an integer")
    if minimum is not None and value < minimum:
        _fail(path, f"below minimum {minimum}")
    if maximum is not None and value > maximum:
        _fail(path, f"above maximum {maximum}")
    return value


def _boolean(value: Any, path: str) -> bool:
    if not isinstance(value, bool):
        _fail(path, "expected a boolean")
    return value


def _date_time(value: Any, path: str) -> datetime:
    _string(value, path)
    try:
        moment = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        _fail(path, f"{value!r} is not an RFC 3339 date-time")
    if moment.tzinfo is None:
        _fail(path, "date-time must carry a UTC offset")
    return moment


def _uuid(value: Any, path: str) -> str:
    _string(value, path)
    if not _UUID_RE.match(value):
        _fail(path, f"{value!r} is not a uuid")
    return value


def _point(value: Any, path: str) -> None:
    point = _object(value, path, {"lat", "lon"}, {"lat", "lon", "accuracy_m"})
    _number(point["lat"], f"{path}.lat", -90, 90)
    _number(point["lon"], f"{path}.lon", -180, 180)
    if "accuracy_m" in point:
        _number(point["accuracy_m"], f"{path}.accuracy_m", 0)


_JSONSCHEMA: Any = False  # False until tried, None when unavailable


def _build_jsonschema() -> Optional[tuple[Any, Any]]:
    try:
        import jsonschema
    except ImportError:
        return None
    if not os.path.exists(OBSERVATION_SCHEMA):
        return None
    with open(OBSERVATION_SCHEMA, "r", encoding="utf-8") as handle:
        schema = json.load(handle)
    validator = jsonschema.Draft202012Validator(schema)
    return jsonschema, validator


def _jsonschema_validate(message: dict[str, Any]) -> None:
    global _JSONSCHEMA
    if _JSONSCHEMA is False:
        _JSONSCHEMA = _build_jsonschema()
    if _JSONSCHEMA is None:
        return
    module, validator = _JSONSCHEMA
    try:
        validator.validate(message)
    except module.ValidationError as exc:
        _fail("$", f"json schema: {exc.message} at {list(exc.absolute_path)}")


def validate_observation(message: dict[str, Any]) -> None:
    """Assert that a message matches contracts/rail/observation-1.0.schema.json.

    The checks mirror the schema (required keys, additionalProperties, enums,
    ranges, patterns and date-times). When the jsonschema package is installed,
    the real schema is applied as well.
    """
    top = _object(
        message,
        "$",
        {"event_id", "schema_version", "source", "observed_at", "subject", "location", "provenance"},
        {
            "event_id", "schema_version", "observed_at", "clock_quality", "source",
            "subject", "kinematics", "location", "evidence", "provenance",
        },
    )
    _uuid(top["event_id"], "$.event_id")
    if top["schema_version"] != SCHEMA_VERSION:
        _fail("$.schema_version", f"must be {SCHEMA_VERSION!r}")
    _date_time(top["observed_at"], "$.observed_at")
    if "clock_quality" in top:
        _string(top["clock_quality"], "$.clock_quality", enum=CLOCK_QUALITY)

    source = _object(
        top["source"],
        "$.source",
        {"id", "type"},
        {"id", "type", "vendor", "thing_id", "reliability", "sequence", "position"},
    )
    _string(source["id"], "$.source.id", max_length=64)
    _string(source["type"], "$.source.type", enum=SOURCE_TYPES)
    if "vendor" in source:
        _string(source["vendor"], "$.source.vendor")
    if "thing_id" in source:
        _string(source["thing_id"], "$.source.thing_id", pattern=_THING_ID_RE)
    if "reliability" in source:
        _number(source["reliability"], "$.source.reliability", 0, 1)
    if "sequence" in source:
        _integer(source["sequence"], "$.source.sequence", 0)
    if "position" in source:
        _point(source["position"], "$.source.position")

    subject = _object(
        top["subject"],
        "$.subject",
        set(),
        {"claimed_number", "check_digit_valid", "candidates", "identity_confidence", "anonymous"},
    )
    if "claimed_number" in subject:
        _string(subject["claimed_number"], "$.subject.claimed_number", pattern=_WAGON_NUMBER_RE)
    if "check_digit_valid" in subject:
        _boolean(subject["check_digit_valid"], "$.subject.check_digit_valid")
    if "identity_confidence" in subject:
        _number(subject["identity_confidence"], "$.subject.identity_confidence", 0, 1)
    if "anonymous" in subject:
        _boolean(subject["anonymous"], "$.subject.anonymous")
    if "candidates" in subject:
        candidates = subject["candidates"]
        if not isinstance(candidates, list):
            _fail("$.subject.candidates", "expected an array")
        if len(candidates) > 8:
            _fail("$.subject.candidates", "more than 8 items")
        for index, candidate in enumerate(candidates):
            path = f"$.subject.candidates[{index}]"
            item = _object(candidate, path, {"number", "confidence"}, {"number", "confidence", "reason"})
            _string(item["number"], f"{path}.number", pattern=_STEM_RE)
            _number(item["confidence"], f"{path}.confidence", 0, 1)
            if "reason" in item:
                _string(item["reason"], f"{path}.reason")

    if "kinematics" in top:
        kinematics = _object(
            top["kinematics"],
            "$.kinematics",
            set(),
            {"speed_kmh", "direction", "axle_count", "weight_t", "axle_loads_t"},
        )
        if "speed_kmh" in kinematics:
            _number(kinematics["speed_kmh"], "$.kinematics.speed_kmh", 0, 400)
        if "direction" in kinematics:
            _string(kinematics["direction"], "$.kinematics.direction", enum=DIRECTIONS)
        if "axle_count" in kinematics:
            _integer(kinematics["axle_count"], "$.kinematics.axle_count", 0, 400)
        if "weight_t" in kinematics:
            _number(kinematics["weight_t"], "$.kinematics.weight_t", 0, 500)
        if "axle_loads_t" in kinematics:
            loads = kinematics["axle_loads_t"]
            if not isinstance(loads, list):
                _fail("$.kinematics.axle_loads_t", "expected an array")
            if len(loads) > 64:
                _fail("$.kinematics.axle_loads_t", "more than 64 items")
            for index, load in enumerate(loads):
                _number(load, f"$.kinematics.axle_loads_t[{index}]", 0, 60)

    location = _object(
        top["location"],
        "$.location",
        {"accuracy_m"},
        {"point", "track_id", "chainage_m", "station_code", "accuracy_m", "heading_deg", "zone"},
    )
    _number(location["accuracy_m"], "$.location.accuracy_m", 0, 100000)
    if "point" in location:
        _point(location["point"], "$.location.point")
    if "track_id" in location:
        _string(location["track_id"], "$.location.track_id", max_length=64)
    if "chainage_m" in location:
        _number(location["chainage_m"], "$.location.chainage_m")
    if "station_code" in location:
        _string(location["station_code"], "$.location.station_code", max_length=16)
    if "heading_deg" in location:
        _number(location["heading_deg"], "$.location.heading_deg", 0, exclusive_maximum=360)
    if "zone" in location:
        _string(location["zone"], "$.location.zone", enum=ZONES)

    if "evidence" in top:
        evidence = _object(
            top["evidence"],
            "$.evidence",
            set(),
            {"media", "raw_ref", "fingerprint", "attributes"},
        )
        if "raw_ref" in evidence:
            _string(evidence["raw_ref"], "$.evidence.raw_ref")
        if "media" in evidence:
            media = evidence["media"]
            if not isinstance(media, list):
                _fail("$.evidence.media", "expected an array")
            if len(media) > 16:
                _fail("$.evidence.media", "more than 16 items")
            for index, entry in enumerate(media):
                path = f"$.evidence.media[{index}]"
                item = _object(entry, path, {"kind", "ref"}, {"kind", "ref", "captured_at", "sha256"})
                _string(item["kind"], f"{path}.kind", enum=MEDIA_KINDS)
                _string(item["ref"], f"{path}.ref")
                if "captured_at" in item:
                    _date_time(item["captured_at"], f"{path}.captured_at")
                if "sha256" in item:
                    _string(item["sha256"], f"{path}.sha256", pattern=_SHA256_RE)
        if "fingerprint" in evidence:
            path = "$.evidence.fingerprint"
            fingerprint = _object(evidence["fingerprint"], path, {"kind", "vector"}, {"kind", "vector", "model"})
            _string(fingerprint["kind"], f"{path}.kind", enum=FINGERPRINT_KINDS)
            vector = fingerprint["vector"]
            if not isinstance(vector, list) or not 1 <= len(vector) <= 4096:
                _fail(f"{path}.vector", "expected an array of 1..4096 numbers")
            for index, value in enumerate(vector):
                _number(value, f"{path}.vector[{index}]")
            if "model" in fingerprint:
                _string(fingerprint["model"], f"{path}.model")
        if "attributes" in evidence:
            if not isinstance(evidence["attributes"], dict):
                _fail("$.evidence.attributes", "expected an object")

    provenance = _object(
        top["provenance"],
        "$.provenance",
        {"received_at", "connector_version"},
        {"received_at", "connector_version", "correlation_id", "transport"},
    )
    _date_time(provenance["received_at"], "$.provenance.received_at")
    _string(provenance["connector_version"], "$.provenance.connector_version", max_length=32)
    if "correlation_id" in provenance:
        _uuid(provenance["correlation_id"], "$.provenance.correlation_id")
    if "transport" in provenance:
        _string(provenance["transport"], "$.provenance.transport", enum=TRANSPORTS)

    _jsonschema_validate(message)


# ---------------------------------------------------------------------------
# Network fixture
# ---------------------------------------------------------------------------

@dataclass
class Track:
    track_id: str
    points: list[tuple[float, float]]  # (lon, lat)
    length_m: float
    cumulative_m: float = 0.0
    segment_lengths: list[float] = field(default_factory=list)
    segment_headings: list[float] = field(default_factory=list)


@dataclass(frozen=True)
class Station:
    code: str
    chainage_m: float
    zone: str


def _planar_distance(a: tuple[float, float], b: tuple[float, float]) -> float:
    east = (b[0] - a[0]) * LON_M_PER_DEG
    north = (b[1] - a[1]) * LAT_M_PER_DEG
    return math.hypot(east, north)


def _planar_heading(a: tuple[float, float], b: tuple[float, float]) -> float:
    east = (b[0] - a[0]) * LON_M_PER_DEG
    north = (b[1] - a[1]) * LAT_M_PER_DEG
    return math.degrees(math.atan2(east, north)) % 360.0


class Network:
    def __init__(self, tracks: list[Track], stations: list[Station]) -> None:
        self.tracks = tracks
        self.stations = stations
        cumulative = 0.0
        for track in tracks:
            track.cumulative_m = cumulative
            cumulative += track.length_m
        self.total_m = cumulative

    def point_at(self, chainage_m: float) -> tuple[float, float, str, float]:
        """Return (lat, lon, track_id, heading_deg) at a route chainage."""
        chainage = min(max(chainage_m, 0.0), self.total_m)
        for track in self.tracks:
            end = track.cumulative_m + track.length_m
            if chainage <= end + 1e-6:
                offset = min(max(chainage - track.cumulative_m, 0.0), track.length_m)
                return self._interpolate(track, offset)
        return self._interpolate(self.tracks[-1], self.tracks[-1].length_m)

    @staticmethod
    def _interpolate(track: Track, offset_m: float) -> tuple[float, float, str, float]:
        remaining = offset_m
        for index, segment_length in enumerate(track.segment_lengths):
            if remaining <= segment_length + 1e-9 or index == len(track.segment_lengths) - 1:
                ratio = 0.0 if segment_length == 0 else min(max(remaining / segment_length, 0.0), 1.0)
                start = track.points[index]
                end = track.points[index + 1]
                lon = start[0] + (end[0] - start[0]) * ratio
                lat = start[1] + (end[1] - start[1]) * ratio
                return lat, lon, track.track_id, track.segment_headings[index]
            remaining -= segment_length
        start = track.points[-1]
        return start[1], start[0], track.track_id, 0.0

    def crossed_station(self, previous_m: float, current_m: float) -> Optional[Station]:
        low, high = sorted((previous_m, current_m))
        inside = [station for station in self.stations if low < station.chainage_m < high]
        if not inside:
            return None
        return inside[0] if current_m > previous_m else inside[-1]

    def nearest_station(self, chainage_m: float, max_distance_m: float) -> Optional[Station]:
        best: Optional[Station] = None
        best_distance = max_distance_m
        for station in self.stations:
            distance = abs(station.chainage_m - chainage_m)
            if distance <= best_distance:
                best = station
                best_distance = distance
        return best


def load_network(path: str) -> Network:
    with open(path, "r", encoding="utf-8") as handle:
        fixture = json.load(handle)
    if fixture.get("type") != "FeatureCollection":
        raise ValueError(f"{path}: expected a GeoJSON FeatureCollection")

    tracks: list[Track] = []
    stations: list[Station] = []
    for feature in fixture.get("features", []):
        geometry = feature.get("geometry") or {}
        properties = feature.get("properties") or {}
        kind = properties.get("kind")
        if geometry.get("type") == "LineString" and kind == "track":
            coordinates = [(float(lon), float(lat)) for lon, lat in geometry["coordinates"]]
            if len(coordinates) < 2:
                raise ValueError(f"{path}: track {properties.get('track_id')} needs two points")
            segments = [_planar_distance(coordinates[i], coordinates[i + 1])
                        for i in range(len(coordinates) - 1)]
            track = Track(
                track_id=str(properties["track_id"]),
                points=coordinates,
                length_m=float(properties["length_m"]),
                segment_lengths=segments,
                segment_headings=[_planar_heading(coordinates[i], coordinates[i + 1])
                                  for i in range(len(coordinates) - 1)],
            )
            geometry_length = sum(segments)
            if abs(geometry_length - track.length_m) > 0.02 * max(geometry_length, 1.0):
                raise ValueError(
                    f"{path}: {track.track_id} declares {track.length_m} m, geometry is "
                    f"{geometry_length:.1f} m"
                )
            tracks.append(track)
        elif geometry.get("type") == "Point" and kind in ("station", "yard"):
            stations.append(Station(
                code=str(properties["code"]),
                chainage_m=float(properties["chainage_m"]),
                zone=str(properties.get("zone", kind)),
            ))

    if not tracks:
        raise ValueError(f"{path}: no track features")
    if not stations:
        raise ValueError(f"{path}: no station or yard features")
    return Network(tracks, stations)


# ---------------------------------------------------------------------------
# Fleet and sensors
# ---------------------------------------------------------------------------

WAGON_TYPES = ("gondola", "hopper", "tank", "flat", "boxcar")
OPERATORS = ("KTZ-Freight", "KazTransRail", "TransAsia Logistics", "Almaty Depot")


@dataclass
class Wagon:
    stem: str
    number: str
    wagon_type: str
    operator: str
    registered: bool
    loaded: bool
    weight_t: float
    axle_count: int
    axle_loads_t: list[float]
    position_m: float
    direction: int
    cruise_mps: float
    dwell_s: float = 0.0

    def step(self, dt_s: float, network: Network, rng: random.Random) -> tuple[float, float]:
        """Advance one tick and return the (previous, current) chainage span."""
        if self.dwell_s > 0:
            self.dwell_s = max(0.0, self.dwell_s - dt_s)
            return self.position_m, self.position_m

        if rng.random() < 0.02:
            self.cruise_mps = rng.uniform(MIN_SPEED_MPS, MAX_SPEED_MPS)

        previous = self.position_m
        target = previous + self.direction * self.cruise_mps * dt_s
        station = network.crossed_station(previous, target)
        if station is not None:
            target = station.chainage_m
            self.dwell_s = rng.uniform(*STATION_DWELL_S)

        if target >= network.total_m:
            target = network.total_m
            self.direction = -1
            self.dwell_s = rng.uniform(*YARD_DWELL_S)
        elif target <= 0.0:
            target = 0.0
            self.direction = 1
            self.dwell_s = rng.uniform(*TERMINUS_DWELL_S)

        self.position_m = target
        return previous, target


def build_fleet(count: int, network: Network, rng: random.Random) -> list[Wagon]:
    if count < 1:
        raise ValueError("wagon count must be at least 1")
    stems = rng.sample(range(10_000_000), count)
    wagons: list[Wagon] = []
    for index, stem_value in enumerate(stems):
        stem = f"{stem_value:07d}"
        number = stem + str(make_check_digit(stem))
        loaded = rng.random() < 0.55
        weight_t = rng.uniform(68.0, 95.0) if loaded else rng.uniform(20.0, 26.0)
        axle_count = 8 if loaded else 4
        axle_loads = [round(weight_t / axle_count * rng.uniform(0.85, 1.15), 2)
                      for _ in range(axle_count)]
        position = (index + rng.random()) * network.total_m / count
        wagon = Wagon(
            stem=stem,
            number=number,
            wagon_type=rng.choice(WAGON_TYPES),
            operator=rng.choice(OPERATORS),
            registered=rng.random() < 0.65,
            loaded=loaded,
            weight_t=round(weight_t, 1),
            axle_count=axle_count,
            axle_loads_t=axle_loads,
            position_m=min(max(position, 0.0), network.total_m),
            direction=1 if index % 2 == 0 else -1,
            cruise_mps=rng.uniform(MIN_SPEED_MPS, MAX_SPEED_MPS),
            dwell_s=rng.uniform(5.0, 40.0) if rng.random() < 0.3 else 0.0,
        )
        wagons.append(wagon)
    return wagons


@dataclass(frozen=True)
class Source:
    id: str
    type: str
    reliability: float
    thing_id: str
    clock_quality: str
    skew_s: float
    accuracy_m: float
    connector_version: str
    chainage_m: float
    zone: str


# Fixed sensor inventory. Two sources carry a skewed clock on purpose; their
# observed_at differs from the true detection instant, while received_at does
# not. The fixture puts stations at chainage 0 and 1600.7 and the yard at 1994.1.
SENSORS: Final = (
    Source(
        id="cam-alm-a-01", type="cv", reliability=0.93,
        thing_id="org.openegiz.rail:sensor-cam-alm-a-01",
        clock_quality="ntp", skew_s=0.0, accuracy_m=4.0,
        connector_version="cv-connector/0.1.0", chainage_m=35.0, zone="approach",
    ),
    Source(
        id="cam-alm-b-01", type="cv", reliability=0.93,
        thing_id="org.openegiz.rail:sensor-cam-alm-b-01",
        clock_quality="ntp", skew_s=0.0, accuracy_m=4.5,
        connector_version="cv-connector/0.1.0", chainage_m=1560.0, zone="approach",
    ),
    Source(
        id="cam-yard-01", type="cv", reliability=0.90,
        thing_id="org.openegiz.rail:sensor-cam-yard-01",
        clock_quality="device", skew_s=37.0, accuracy_m=5.0,
        connector_version="cv-connector/0.1.0", chainage_m=1850.0, zone="yard",
    ),
    Source(
        id="rfid-alm-a-01", type="rfid", reliability=0.99,
        thing_id="org.openegiz.rail:sensor-rfid-alm-a-01",
        clock_quality="ntp", skew_s=0.0, accuracy_m=6.0,
        connector_version="rfid-connector/0.1.0", chainage_m=120.0, zone="station",
    ),
    Source(
        id="rfid-alm-b-01", type="rfid", reliability=0.99,
        thing_id="org.openegiz.rail:sensor-rfid-alm-b-01",
        clock_quality="device", skew_s=-9.0, accuracy_m=6.5,
        connector_version="rfid-connector/0.1.0", chainage_m=1620.0, zone="station",
    ),
    Source(
        id="scale-yard-01", type="weight", reliability=0.88,
        thing_id="org.openegiz.rail:sensor-scale-yard-01",
        clock_quality="device", skew_s=2.0, accuracy_m=0.5,
        connector_version="scale-connector/0.1.0", chainage_m=1750.0, zone="yard",
    ),
)


# ---------------------------------------------------------------------------
# Observation building
# ---------------------------------------------------------------------------

def _iso(moment: datetime) -> str:
    return moment.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _event_id(rng: random.Random) -> str:
    # A version-4 UUID drawn from the seeded stream keeps a run reproducible.
    return str(uuid.UUID(int=rng.getrandbits(128), version=4))


def _corrupt_number(number: str, rng: random.Random) -> str:
    position = rng.randrange(len(number))
    replacement = str((int(number[position]) + rng.randint(1, 9)) % 10)
    return number[:position] + replacement + number[position + 1:]


def _candidate(number: str, confidence: float, reason: str) -> dict[str, Any]:
    return {"number": number, "confidence": round(confidence, 3), "reason": reason}


def _cv_subject(wagon: Wagon, rng: random.Random) -> dict[str, Any]:
    if rng.random() < CV_MISREAD_RATE:
        claim = _corrupt_number(wagon.number, rng)
        valid = is_valid(claim)
        claimed_stem = claim[:7]
        candidates = []
        if claimed_stem == wagon.stem:
            candidates.append(_candidate(claimed_stem, rng.uniform(0.62, 0.80),
                                         "stem_read_check_digit_uncertain"))
        else:
            candidates.append(_candidate(claimed_stem, rng.uniform(0.45, 0.65),
                                         "ocr_digit_uncertain"))
            candidates.append(_candidate(wagon.stem, rng.uniform(0.20, 0.35),
                                         "check_digit_correction" if not valid else "second_reading"))
        return {
            "claimed_number": claim,
            "check_digit_valid": valid,
            "candidates": candidates,
            "identity_confidence": round(max(c["confidence"] for c in candidates), 3),
            "anonymous": False,
        }

    confidence = rng.uniform(0.86, 0.97)
    return {
        "claimed_number": wagon.number,
        "check_digit_valid": True,
        "candidates": [_candidate(wagon.stem, confidence, "ocr_full_read")],
        "identity_confidence": round(confidence, 3),
        "anonymous": False,
    }


def _cv_false_positive_subject(rng: random.Random) -> dict[str, Any]:
    claim = "".join(str(rng.randrange(10)) for _ in range(8))
    confidence = rng.uniform(0.32, 0.55)
    return {
        "claimed_number": claim,
        "check_digit_valid": is_valid(claim),
        "candidates": [_candidate(claim[:7], confidence, "single_frame_low_score")],
        "identity_confidence": round(confidence, 3),
        "anonymous": False,
    }


def _rfid_subject(wagon: Wagon, rng: random.Random) -> dict[str, Any]:
    if rng.random() < RFID_MISREAD_RATE:
        claim = _corrupt_number(wagon.number, rng)
        valid = is_valid(claim)
        confidence = rng.uniform(0.80, 0.90)
        return {
            "claimed_number": claim,
            "check_digit_valid": valid,
            "candidates": [_candidate(wagon.stem, confidence, "rfid_check_digit_correction")],
            "identity_confidence": round(confidence, 3),
            "anonymous": False,
        }
    return {
        "claimed_number": wagon.number,
        "check_digit_valid": True,
        "candidates": [_candidate(wagon.stem, 0.995, "rfid_tag_read")],
        "identity_confidence": 0.995,
        "anonymous": False,
    }


def _weight_subject(wagon: Wagon, rng: random.Random) -> dict[str, Any]:
    if not wagon.registered:
        return {"anonymous": True, "identity_confidence": 0.0}
    confidence = rng.uniform(0.94, 0.99)
    return {
        "claimed_number": wagon.number,
        "check_digit_valid": True,
        "candidates": [_candidate(wagon.stem, confidence, "registered_wagon")],
        "identity_confidence": round(confidence, 3),
        "anonymous": False,
    }


def _kinematics(wagon: Optional[Wagon], source_type: str, rng: random.Random) -> dict[str, Any]:
    if wagon is None:
        return {"speed_kmh": round(rng.uniform(0.0, 3.0), 1), "direction": "unknown"}
    if source_type == "weight":
        return {
            "weight_t": round(wagon.weight_t, 1),
            "axle_count": wagon.axle_count,
            "axle_loads_t": [round(load, 1) for load in wagon.axle_loads_t],
        }
    return {
        "speed_kmh": round(wagon.cruise_mps * 3.6, 1),
        "direction": "forward" if wagon.direction > 0 else "reverse",
    }


def _evidence(source: Source, event_id: str, event_time: datetime,
              wagon: Optional[Wagon], rng: random.Random) -> dict[str, Any]:
    day = event_time.strftime("%Y/%m/%d")
    if source.type == "cv":
        return {
            "media": [{
                "kind": "image",
                "ref": f"rail/{day}/{source.id}/{event_id}.jpg",
                "captured_at": _iso(event_time),
                "sha256": hashlib.sha256(event_id.encode("ascii")).hexdigest(),
            }],
            "attributes": {
                "detector_version": "yolo-rail-1.3",
                "score": round(rng.uniform(0.61, 0.98), 3),
                "frame_index": rng.randrange(1, 400),
            },
        }
    if source.type == "rfid":
        return {
            "raw_ref": f"rail/{day}/{source.id}/{event_id}.json",
            "attributes": {
                "reader_power_dbm": 27.0,
                "antenna": rng.choice((1, 2)),
                "rssi_dbm": round(rng.uniform(-72.0, -45.0), 1),
            },
        }
    registered = bool(wagon is not None and wagon.registered)
    return {
        "raw_ref": f"rail/{day}/{source.id}/{event_id}.json",
        "attributes": {
            "lane": "L1",
            "gross_weight_t": round(wagon.weight_t, 1) if wagon is not None else None,
            "registry_match": registered,
        },
    }


class Scenario:
    def __init__(self, network: Network, seed: int, wagon_count: int, transport: str) -> None:
        self.network = network
        self.transport = transport
        self.rng = random.Random(seed)
        self.id_rng = random.Random(seed ^ 0x5DEECE66D)
        self.delivery_rng = random.Random(seed + 7919)
        self.wagons = build_fleet(wagon_count, network, self.rng)
        self.sequence: dict[str, int] = {}
        self.invalid_check_digits = 0
        self.anonymous = 0
        self.false_positives = 0

    def observe(self, source: Source, chainage_m: float, event_time: datetime,
                wagon: Optional[Wagon]) -> dict[str, Any]:
        event_id = _event_id(self.id_rng)
        sequence = self.sequence.get(source.id, 0)
        self.sequence[source.id] = sequence + 1

        if wagon is None:
            subject = _cv_false_positive_subject(self.rng)
            self.false_positives += 1
        elif source.type == "cv":
            subject = _cv_subject(wagon, self.rng)
        elif source.type == "rfid":
            subject = _rfid_subject(wagon, self.rng)
        else:
            subject = _weight_subject(wagon, self.rng)

        if subject.get("anonymous"):
            self.anonymous += 1
        if subject.get("claimed_number") and subject.get("check_digit_valid") is False:
            self.invalid_check_digits += 1

        lat, lon, track_id, heading = self.network.point_at(chainage_m)
        if wagon is not None and wagon.direction < 0:
            heading = (heading + 180.0) % 360.0

        location: dict[str, Any] = {
            "point": {
                "lat": round(lat, 6),
                "lon": round(lon, 6),
                "accuracy_m": source.accuracy_m,
            },
            "track_id": track_id,
            "chainage_m": round(chainage_m, 1),
            "accuracy_m": source.accuracy_m,
            "heading_deg": round(heading, 1),
            "zone": source.zone,
        }
        station = self.network.nearest_station(chainage_m, 150.0) if source.zone != "yard" else None
        if station is not None:
            location["station_code"] = station.code

        observed_at = event_time + timedelta(seconds=source.skew_s)
        received_at = event_time + timedelta(seconds=self.rng.uniform(0.15, 1.2))

        provenance: dict[str, Any] = {
            "received_at": _iso(received_at),
            "connector_version": source.connector_version,
            "transport": self.transport,
        }
        if self.rng.random() < 0.3:
            provenance["correlation_id"] = _event_id(self.id_rng)

        return {
            "event_id": event_id,
            "schema_version": SCHEMA_VERSION,
            "observed_at": _iso(observed_at),
            "clock_quality": source.clock_quality,
            "source": {
                "id": source.id,
                "type": source.type,
                "reliability": source.reliability,
                "thing_id": source.thing_id,
                "sequence": sequence,
            },
            "subject": subject,
            "kinematics": _kinematics(wagon, source.type, self.rng),
            "location": location,
            "evidence": _evidence(source, event_id, observed_at, wagon, self.rng),
            "provenance": provenance,
        }

    def generate(self, duration_s: int, max_per_second: int) -> tuple[list[dict[str, Any]], int]:
        messages: list[dict[str, Any]] = []
        dropped = 0
        for second in range(duration_s):
            tick: list[tuple[datetime, dict[str, Any]]] = []
            for wagon in self.wagons:
                previous, current = wagon.step(DT_S, self.network, self.rng)
                if previous == current:
                    continue
                for source in SENSORS:
                    fraction = _crossing_fraction(previous, current, source.chainage_m)
                    if fraction is None:
                        continue
                    event_time = SIM_START + timedelta(seconds=second * DT_S + fraction * DT_S)
                    tick.append((event_time, self.observe(source, source.chainage_m, event_time, wagon)))
                    if source.type == "cv" and self.rng.random() < CV_FALSE_POSITIVE_RATE:
                        phantom_time = event_time + timedelta(seconds=self.rng.uniform(0.05, 0.9))
                        tick.append((phantom_time, self.observe(source, source.chainage_m, phantom_time, None)))

            tick.sort(key=lambda item: item[0])
            if len(tick) > max_per_second:
                dropped += len(tick) - max_per_second
                tick = tick[:max_per_second]
            messages.extend(message for _, message in tick)
        return messages, dropped


def _crossing_fraction(previous_m: float, current_m: float, chainage_m: float) -> Optional[float]:
    if previous_m == current_m:
        return None
    low, high = sorted((previous_m, current_m))
    if not low < chainage_m < high:
        return None
    return (chainage_m - previous_m) / (current_m - previous_m)


def apply_delivery_noise(messages: list[dict[str, Any]], rng: random.Random) -> tuple[list[dict[str, Any]], int, int]:
    """Return messages with out-of-order delivery and duplicate deliveries."""
    delivered = list(messages)
    reordered = 0
    index = 0
    while index < len(delivered) - 1:
        if rng.random() < REORDER_RATE:
            other = min(len(delivered) - 1, index + rng.randint(1, REORDER_WINDOW))
            delivered[index], delivered[other] = delivered[other], delivered[index]
            reordered += 1
        index += 1

    duplicated = 0
    index = 0
    while index < len(delivered):
        if rng.random() < DUPLICATE_RATE:
            delivered.insert(index + 1, delivered[index])
            duplicated += 1
            index += 1
        index += 1
    return delivered, duplicated, reordered


# ---------------------------------------------------------------------------
# Transports and CLI
# ---------------------------------------------------------------------------

def write_jsonl(messages: Iterable[dict[str, Any]], path: str) -> int:
    written = 0
    with open(path, "w", encoding="utf-8", newline="\n") as handle:
        for message in messages:
            handle.write(json.dumps(message, sort_keys=True))
            handle.write("\n")
            written += 1
    return written


def publish_mqtt(messages: Iterable[dict[str, Any]], host: str, port: int) -> Optional[int]:
    """Publish observations and return the count, or None when the broker is unreachable."""
    try:
        import paho.mqtt.client as mqtt
    except ImportError:
        print("paho-mqtt is required for --mode mqtt (pip install -r requirements.txt)",
              file=sys.stderr)
        return None

    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2,
                         client_id=f"openegiz-rail-sim-{os.getpid()}")
    try:
        client.connect(host, port, keepalive=30)
    except OSError as exc:
        log.error("cannot connect to MQTT broker %s:%d (errno %s)", host, port, exc.errno)
        return None
    client.loop_start()
    published = 0
    try:
        for message in messages:
            topic = f"rail/obs/{message['source']['type']}/{message['source']['id']}"
            payload = json.dumps(message, sort_keys=True)
            info = client.publish(topic, payload, qos=1)
            if info.rc != mqtt.MQTT_ERR_SUCCESS:
                raise RuntimeError(f"publish to {topic} failed with rc={info.rc}")
            info.wait_for_publish(timeout=10)
            published += 1
    finally:
        client.loop_stop()
        client.disconnect()
    return published


def _positive_int(text: str) -> int:
    value = int(text)
    if value < 1:
        raise argparse.ArgumentTypeError("must be at least 1")
    return value


def _resolve_start(text: str) -> datetime:
    """Return the first simulated instant, anchored to now when asked."""
    if text.strip().lower() == "now":
        moment = datetime.now(timezone.utc).replace(second=0, microsecond=0)
        return moment - timedelta(minutes=5)
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError as exc:
        raise SystemExit(f"--start must be an ISO instant or 'now', got {text!r}") from exc
    if parsed.tzinfo is None:
        raise SystemExit("--start must carry a timezone offset or Z")
    return parsed.astimezone(timezone.utc)


def main() -> int:
    parser = argparse.ArgumentParser(
        description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument("--mode", choices=("jsonl", "mqtt"), default="jsonl",
                        help="jsonl writes a file, mqtt publishes to the broker")
    parser.add_argument("--out", default="rail-observations.jsonl",
                        help="output file for --mode jsonl (default rail-observations.jsonl)")
    parser.add_argument("--mqtt-host", default="127.0.0.1")
    parser.add_argument("--mqtt-port", type=int, default=1883)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--wagon-count", type=_positive_int, default=40)
    parser.add_argument("--duration-s", type=_positive_int, default=600,
                        help="simulated seconds to generate (default 600)")
    parser.add_argument("--rate", type=_positive_int, default=20,
                        help="maximum observations per simulated second (default 20)")
    parser.add_argument("--network", default=os.path.join(HERE, "network.geojson"))
    parser.add_argument("--start", default="2026-12-09T08:00:00Z",
                        help="first simulated instant in UTC, or 'now' to anchor the run "
                             "to the current time minus five minutes (default 2026-12-09T08:00:00Z)")
    args = parser.parse_args()

    global SIM_START
    SIM_START = _resolve_start(args.start)

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

    network = load_network(args.network)
    transport = "mqtt" if args.mode == "mqtt" else "file"
    scenario = Scenario(network, args.seed, args.wagon_count, transport)

    log.info("network %s: %d tracks, %.1f m; %d stations; %d wagons",
             os.path.basename(args.network), len(network.tracks), network.total_m,
             len(network.stations), len(scenario.wagons))
    log.info("generating %d simulated seconds at up to %d observations/s",
             args.duration_s, args.rate)

    messages, dropped = scenario.generate(args.duration_s, args.rate)
    for message in messages:
        validate_observation(message)

    delivered, duplicated, reordered = apply_delivery_noise(messages, scenario.delivery_rng)
    log.info("%d observations (%d invalid check digits, %d anonymous, %d cv false positives)",
             len(messages), scenario.invalid_check_digits, scenario.anonymous,
             scenario.false_positives)
    log.info("delivery noise: %d duplicates, %d reordered, %d over rate limit",
             duplicated, reordered, dropped)

    if args.mode == "mqtt":
        published = publish_mqtt(delivered, args.mqtt_host, args.mqtt_port)
        if published is None:
            return 1
        log.info("published %d messages to %s:%d", published, args.mqtt_host, args.mqtt_port)
        return 0

    written = write_jsonl(delivered, args.out)
    log.info("wrote %d messages to %s", written, args.out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
