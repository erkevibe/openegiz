"""Load and validate canonical rail observations.

The loader mirrors ``contracts/rail/observation-1.0.schema.json`` for every
field fusion and identity resolution depend on. Unknown keys inside
``evidence.attributes`` are kept verbatim because the contract explicitly
allows source-specific extras there. Everything else is strict: required keys,
enums, ranges, patterns and timezone-aware instants.

The module performs no I/O and reads no clock. Parsing is pure.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Final, Mapping, NoReturn

SCHEMA_VERSION: Final = "1.0"

SOURCE_TYPES: Final = frozenset(
    {
        "cv", "rfid", "ble", "uwb", "gnss", "weight", "xray",
        "das", "acoustic", "vibration", "magnetic", "electrical",
        "lidar", "thermal", "radar", "manual", "legacy", "sim",
    }
)
CLOCK_QUALITIES: Final = frozenset({"ptp", "gnss", "ntp", "device", "unknown"})
ZONES: Final = frozenset(
    {"approach", "crossing", "yard", "station", "platform", "in_transit", "unknown"}
)
DIRECTIONS: Final = frozenset({"forward", "reverse", "unknown"})
TRANSPORTS: Final = frozenset({"mqtt", "http", "file", "db", "manual"})
MEDIA_KINDS: Final = frozenset({"image", "video", "audio", "frame_batch"})
FINGERPRINT_KINDS: Final = frozenset(
    {
        "electrical_impedance", "magnetic", "acoustic", "vibration",
        "visual_embedding", "luminescent",
    }
)

_UUID_RE: Final = re.compile(
    r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-"
    r"[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
)
_THING_ID_RE: Final = re.compile(r"^org\.openegiz\.rail:sensor-[A-Za-z0-9._-]+$")
_SHA256_RE: Final = re.compile(r"^[a-f0-9]{64}$")
_WAGON_NUMBER_RE: Final = re.compile(r"^[0-9]{7,8}$")
_STEM_RE: Final = re.compile(r"^[0-9]{7}$")


class ObservationError(ValueError):
    """Raised when a payload does not satisfy the observation contract."""


@dataclass(frozen=True)
class Point:
    """A WGS84 point; ``lat``/``lon`` are decimal degrees."""

    lat: float
    lon: float
    accuracy_m: float | None = None


@dataclass(frozen=True)
class Candidate:
    """One proposed seven-digit wagon number."""

    number: str
    confidence: float
    reason: str | None = None


@dataclass(frozen=True)
class Source:
    """Who produced the observation."""

    id: str
    type: str
    reliability: float | None = None
    thing_id: str | None = None
    sequence: int | None = None
    vendor: str | None = None
    position: Point | None = None


@dataclass(frozen=True)
class Subject:
    """What the source claims about wagon identity."""

    claimed_number: str | None
    candidates: tuple[Candidate, ...]
    identity_confidence: float
    anonymous: bool
    check_digit_valid: bool | None


@dataclass(frozen=True)
class Location:
    """Where the detection happened."""

    point: Point | None
    track_id: str | None
    chainage_m: float | None
    station_code: str | None
    accuracy_m: float
    heading_deg: float | None
    zone: str


@dataclass(frozen=True)
class Kinematics:
    """Reported motion and mass properties."""

    speed_kmh: float | None
    direction: str | None
    axle_count: int | None
    weight_t: float | None
    axle_loads_t: tuple[float, ...]


@dataclass(frozen=True)
class Provenance:
    """Ingest-side metadata."""

    received_at: datetime
    connector_version: str
    correlation_id: str | None
    transport: str | None


@dataclass(frozen=True)
class Observation:
    """A validated canonical observation."""

    event_id: str
    schema_version: str
    observed_at: datetime
    clock_quality: str
    source: Source
    subject: Subject
    kinematics: Kinematics
    location: Location
    evidence_attributes: Mapping[str, Any]
    provenance: Provenance

    @property
    def received_at(self) -> datetime:
        return self.provenance.received_at


def _fail(path: str, message: str) -> NoReturn:
    raise ObservationError(f"{path}: {message}")


def _as_object(
    value: Any,
    path: str,
    required: set[str],
    allowed: set[str],
) -> Mapping[str, Any]:
    if not isinstance(value, Mapping):
        _fail(path, "expected an object")
    keys = set(value)
    missing = sorted(required - keys)
    if missing:
        _fail(path, f"missing required keys {missing}")
    extra = sorted(keys - allowed)
    if extra:
        _fail(path, f"unexpected keys {extra}")
    return value


def _as_string(
    value: Any,
    path: str,
    *,
    max_length: int | None = None,
    enum: frozenset[str] | None = None,
    pattern: re.Pattern[str] | None = None,
    min_length: int | None = None,
) -> str:
    if not isinstance(value, str):
        _fail(path, "expected a string")
    if min_length is not None and len(value) < min_length:
        _fail(path, f"shorter than {min_length} characters")
    if max_length is not None and len(value) > max_length:
        _fail(path, f"longer than {max_length} characters")
    if enum is not None and value not in enum:
        _fail(path, f"{value!r} is not one of {sorted(enum)}")
    if pattern is not None and pattern.match(value) is None:
        _fail(path, f"{value!r} does not match {pattern.pattern}")
    return value


def _as_number(
    value: Any,
    path: str,
    *,
    minimum: float | None = None,
    maximum: float | None = None,
    exclusive_maximum: float | None = None,
) -> float:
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


def _as_integer(
    value: Any,
    path: str,
    *,
    minimum: int | None = None,
    maximum: int | None = None,
) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        _fail(path, "expected an integer")
    if minimum is not None and value < minimum:
        _fail(path, f"below minimum {minimum}")
    if maximum is not None and value > maximum:
        _fail(path, f"above maximum {maximum}")
    return value


def _as_boolean(value: Any, path: str) -> bool:
    if not isinstance(value, bool):
        _fail(path, "expected a boolean")
    return value


def _as_datetime(value: Any, path: str) -> datetime:
    text = _as_string(value, path)
    try:
        moment = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        _fail(path, f"{text!r} is not an RFC 3339 date-time")
    if moment.tzinfo is None or moment.utcoffset() is None:
        _fail(path, "date-time must carry a UTC offset")
    return moment.astimezone(timezone.utc)


def _as_uuid(value: Any, path: str) -> str:
    text = _as_string(value, path)
    if _UUID_RE.match(text) is None:
        _fail(path, f"{text!r} is not a uuid")
    return text


def _parse_point(value: Any, path: str) -> Point:
    point = _as_object(value, path, {"lat", "lon"}, {"lat", "lon", "accuracy_m"})
    lat = _as_number(point["lat"], f"{path}.lat", minimum=-90, maximum=90)
    lon = _as_number(point["lon"], f"{path}.lon", minimum=-180, maximum=180)
    accuracy = None
    if "accuracy_m" in point:
        accuracy = _as_number(point["accuracy_m"], f"{path}.accuracy_m", minimum=0)
    return Point(lat=lat, lon=lon, accuracy_m=accuracy)


def _parse_source(value: Any, path: str) -> Source:
    source = _as_object(
        value,
        path,
        {"id", "type"},
        {"id", "type", "vendor", "thing_id", "reliability", "sequence", "position"},
    )
    source_id = _as_string(
        source["id"], f"{path}.id", min_length=1, max_length=64
    )
    source_type = _as_string(source["type"], f"{path}.type", enum=SOURCE_TYPES)
    vendor = None
    if "vendor" in source:
        vendor = _as_string(source["vendor"], f"{path}.vendor")
    thing_id = None
    if "thing_id" in source:
        thing_id = _as_string(source["thing_id"], f"{path}.thing_id", pattern=_THING_ID_RE)
    reliability = None
    if "reliability" in source:
        reliability = _as_number(
            source["reliability"], f"{path}.reliability", minimum=0, maximum=1
        )
    sequence = None
    if "sequence" in source:
        sequence = _as_integer(source["sequence"], f"{path}.sequence", minimum=0)
    position = None
    if "position" in source:
        position = _parse_point(source["position"], f"{path}.position")
    return Source(
        id=source_id,
        type=source_type,
        reliability=reliability,
        thing_id=thing_id,
        sequence=sequence,
        vendor=vendor,
        position=position,
    )


def _parse_candidates(value: Any, path: str) -> tuple[Candidate, ...]:
    if not isinstance(value, list):
        _fail(path, "expected an array")
    if len(value) > 8:
        _fail(path, "more than 8 items")
    candidates: list[Candidate] = []
    for index, item in enumerate(value):
        item_path = f"{path}[{index}]"
        candidate = _as_object(
            item, item_path, {"number", "confidence"}, {"number", "confidence", "reason"}
        )
        number = _as_string(candidate["number"], f"{item_path}.number", pattern=_STEM_RE)
        confidence = _as_number(
            candidate["confidence"], f"{item_path}.confidence", minimum=0, maximum=1
        )
        reason = None
        if "reason" in candidate:
            reason = _as_string(candidate["reason"], f"{item_path}.reason")
        candidates.append(Candidate(number=number, confidence=confidence, reason=reason))
    return tuple(candidates)


def _parse_subject(value: Any, path: str) -> Subject:
    subject = _as_object(
        value,
        path,
        set(),
        {
            "claimed_number", "check_digit_valid", "candidates",
            "identity_confidence", "anonymous",
        },
    )
    claimed_number = None
    if "claimed_number" in subject:
        claimed_number = _as_string(
            subject["claimed_number"], f"{path}.claimed_number", pattern=_WAGON_NUMBER_RE
        )
    check_digit_valid = None
    if "check_digit_valid" in subject:
        check_digit_valid = _as_boolean(
            subject["check_digit_valid"], f"{path}.check_digit_valid"
        )
    candidates: tuple[Candidate, ...] = ()
    if "candidates" in subject:
        candidates = _parse_candidates(subject["candidates"], f"{path}.candidates")
    identity_confidence = 0.0
    if "identity_confidence" in subject:
        identity_confidence = _as_number(
            subject["identity_confidence"],
            f"{path}.identity_confidence",
            minimum=0,
            maximum=1,
        )
    anonymous = False
    if "anonymous" in subject:
        anonymous = _as_boolean(subject["anonymous"], f"{path}.anonymous")
    return Subject(
        claimed_number=claimed_number,
        candidates=candidates,
        identity_confidence=identity_confidence,
        anonymous=anonymous,
        check_digit_valid=check_digit_valid,
    )


def _parse_kinematics(value: Any, path: str) -> Kinematics:
    kinematics = _as_object(
        value,
        path,
        set(),
        {"speed_kmh", "direction", "axle_count", "weight_t", "axle_loads_t"},
    )
    speed_kmh = None
    if "speed_kmh" in kinematics:
        speed_kmh = _as_number(
            kinematics["speed_kmh"], f"{path}.speed_kmh", minimum=0, maximum=400
        )
    direction = None
    if "direction" in kinematics:
        direction = _as_string(
            kinematics["direction"], f"{path}.direction", enum=DIRECTIONS
        )
    axle_count = None
    if "axle_count" in kinematics:
        axle_count = _as_integer(
            kinematics["axle_count"], f"{path}.axle_count", minimum=0, maximum=400
        )
    weight_t = None
    if "weight_t" in kinematics:
        weight_t = _as_number(
            kinematics["weight_t"], f"{path}.weight_t", minimum=0, maximum=500
        )
    loads: list[float] = []
    if "axle_loads_t" in kinematics:
        raw_loads = kinematics["axle_loads_t"]
        if not isinstance(raw_loads, list):
            _fail(f"{path}.axle_loads_t", "expected an array")
        if len(raw_loads) > 64:
            _fail(f"{path}.axle_loads_t", "more than 64 items")
        for index, load in enumerate(raw_loads):
            loads.append(
                _as_number(
                    load, f"{path}.axle_loads_t[{index}]", minimum=0, maximum=60
                )
            )
    return Kinematics(
        speed_kmh=speed_kmh,
        direction=direction,
        axle_count=axle_count,
        weight_t=weight_t,
        axle_loads_t=tuple(loads),
    )


def _parse_location(value: Any, path: str) -> Location:
    location = _as_object(
        value,
        path,
        {"accuracy_m"},
        {
            "point", "track_id", "chainage_m", "station_code",
            "accuracy_m", "heading_deg", "zone",
        },
    )
    accuracy_m = _as_number(
        location["accuracy_m"], f"{path}.accuracy_m", minimum=0, maximum=100000
    )
    point = None
    if "point" in location:
        point = _parse_point(location["point"], f"{path}.point")
    track_id = None
    if "track_id" in location:
        track_id = _as_string(location["track_id"], f"{path}.track_id", max_length=64)
    chainage_m = None
    if "chainage_m" in location:
        chainage_m = _as_number(location["chainage_m"], f"{path}.chainage_m")
    station_code = None
    if "station_code" in location:
        station_code = _as_string(
            location["station_code"], f"{path}.station_code", max_length=16
        )
    heading_deg = None
    if "heading_deg" in location:
        heading_deg = _as_number(
            location["heading_deg"],
            f"{path}.heading_deg",
            minimum=0,
            exclusive_maximum=360,
        )
    zone = "unknown"
    if "zone" in location:
        zone = _as_string(location["zone"], f"{path}.zone", enum=ZONES)
    return Location(
        point=point,
        track_id=track_id,
        chainage_m=chainage_m,
        station_code=station_code,
        accuracy_m=accuracy_m,
        heading_deg=heading_deg,
        zone=zone,
    )


def _validate_evidence(value: Any, path: str) -> Mapping[str, Any]:
    evidence = _as_object(
        value, path, set(), {"media", "raw_ref", "fingerprint", "attributes"}
    )
    if "raw_ref" in evidence:
        _as_string(evidence["raw_ref"], f"{path}.raw_ref")
    if "media" in evidence:
        media = evidence["media"]
        if not isinstance(media, list):
            _fail(f"{path}.media", "expected an array")
        if len(media) > 16:
            _fail(f"{path}.media", "more than 16 items")
        for index, item in enumerate(media):
            item_path = f"{path}.media[{index}]"
            entry = _as_object(
                item, item_path, {"kind", "ref"},
                {"kind", "ref", "captured_at", "sha256"},
            )
            _as_string(entry["kind"], f"{item_path}.kind", enum=MEDIA_KINDS)
            _as_string(entry["ref"], f"{item_path}.ref")
            if "captured_at" in entry:
                _as_datetime(entry["captured_at"], f"{item_path}.captured_at")
            if "sha256" in entry:
                _as_string(entry["sha256"], f"{item_path}.sha256", pattern=_SHA256_RE)
    if "fingerprint" in evidence:
        fingerprint = _as_object(
            evidence["fingerprint"],
            f"{path}.fingerprint",
            {"kind", "vector"},
            {"kind", "vector", "model"},
        )
        _as_string(
            fingerprint["kind"], f"{path}.fingerprint.kind", enum=FINGERPRINT_KINDS
        )
        vector = fingerprint["vector"]
        if not isinstance(vector, list) or not 1 <= len(vector) <= 4096:
            _fail(f"{path}.fingerprint.vector", "expected an array of 1..4096 numbers")
        for index, entry in enumerate(vector):
            _as_number(entry, f"{path}.fingerprint.vector[{index}]")
        if "model" in fingerprint:
            _as_string(fingerprint["model"], f"{path}.fingerprint.model")
    attributes: Mapping[str, Any] = {}
    if "attributes" in evidence:
        raw_attributes = evidence["attributes"]
        if not isinstance(raw_attributes, Mapping):
            _fail(f"{path}.attributes", "expected an object")
        # Source-specific keys are intentionally not interpreted.
        attributes = dict(raw_attributes)
    return attributes


def _parse_provenance(value: Any, path: str) -> Provenance:
    provenance = _as_object(
        value,
        path,
        {"received_at", "connector_version"},
        {"received_at", "connector_version", "correlation_id", "transport"},
    )
    received_at = _as_datetime(provenance["received_at"], f"{path}.received_at")
    connector_version = _as_string(
        provenance["connector_version"], f"{path}.connector_version", max_length=32
    )
    correlation_id = None
    if "correlation_id" in provenance:
        correlation_id = _as_uuid(
            provenance["correlation_id"], f"{path}.correlation_id"
        )
    transport = None
    if "transport" in provenance:
        transport = _as_string(
            provenance["transport"], f"{path}.transport", enum=TRANSPORTS
        )
    return Provenance(
        received_at=received_at,
        connector_version=connector_version,
        correlation_id=correlation_id,
        transport=transport,
    )


def load_observation(payload: Mapping[str, Any]) -> Observation:
    """Validate ``payload`` and return a typed :class:`Observation`.

    Raises:
        ObservationError: when the payload violates the observation contract.
    """
    top = _as_object(
        payload,
        "$",
        {
            "event_id", "schema_version", "source", "observed_at",
            "subject", "location", "provenance",
        },
        {
            "event_id", "schema_version", "observed_at", "clock_quality",
            "source", "subject", "kinematics", "location", "evidence",
            "provenance",
        },
    )
    event_id = _as_uuid(top["event_id"], "$.event_id")
    if top["schema_version"] != SCHEMA_VERSION:
        _fail("$.schema_version", f"must be {SCHEMA_VERSION!r}")
    observed_at = _as_datetime(top["observed_at"], "$.observed_at")
    clock_quality = "unknown"
    if "clock_quality" in top:
        clock_quality = _as_string(
            top["clock_quality"], "$.clock_quality", enum=CLOCK_QUALITIES
        )
    source = _parse_source(top["source"], "$.source")
    subject = _parse_subject(top["subject"], "$.subject")
    kinematics = Kinematics(
        speed_kmh=None, direction=None, axle_count=None, weight_t=None,
        axle_loads_t=(),
    )
    if "kinematics" in top:
        kinematics = _parse_kinematics(top["kinematics"], "$.kinematics")
    location = _parse_location(top["location"], "$.location")
    evidence_attributes: Mapping[str, Any] = {}
    if "evidence" in top:
        evidence_attributes = _validate_evidence(top["evidence"], "$.evidence")
    provenance = _parse_provenance(top["provenance"], "$.provenance")
    return Observation(
        event_id=event_id,
        schema_version=SCHEMA_VERSION,
        observed_at=observed_at,
        clock_quality=clock_quality,
        source=source,
        subject=subject,
        kinematics=kinematics,
        location=location,
        evidence_attributes=evidence_attributes,
        provenance=provenance,
    )
