"""Small in-repo structural validator for the wagon Twin projection.

It mirrors the required keys, closed objects and enums of
``contracts/rail/wagon-twin-1.0.schema.json`` so the tests do not depend on the
``jsonschema`` package. When jsonschema is installed the test suite also runs
the real contract as an extra check.
"""

from __future__ import annotations

import math
import re
from datetime import datetime
from typing import Any

POLICY_RE = re.compile(r"^rail:(basic_policy|polygon-[A-Za-z0-9_-]+|admin)$")
WAGON_NUMBER_RE = re.compile(r"^[0-9]{8}$")
_DATE_TIME_RE = re.compile(
    r"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}"
    r"(\.[0-9]+)?(Z|[+-][0-9]{2}:[0-9]{2})$"
)

STATUSES = {"UNKNOWN", "OBSERVED", "CONFIRMED", "STALE", "CONFLICT"}
METHODS = {
    "number_ocr", "rfid", "manual", "elimination",
    "fingerprint", "legacy", "unknown",
}
DIRECTIONS = {"forward", "reverse", "unknown"}


class ProjectionValidationError(AssertionError):
    """Raised when a payload does not match the twin contract structure."""


def _fail(path: str, message: str) -> None:
    raise ProjectionValidationError(f"{path}: {message}")


def _object(value: Any, path: str, required: set[str], allowed: set[str]) -> dict[str, Any]:
    if not isinstance(value, dict):
        _fail(path, "expected an object")
    keys = set(value)
    missing = sorted(required - keys)
    if missing:
        _fail(path, f"missing required keys {missing}")
    extra = sorted(keys - allowed)
    if extra:
        _fail(path, f"unexpected keys {extra}")
    return value


def _string(value: Any, path: str, *, pattern: re.Pattern[str] | None = None,
            enum: set[str] | None = None, max_length: int | None = None) -> str:
    if not isinstance(value, str):
        _fail(path, "expected a string")
    if max_length is not None and len(value) > max_length:
        _fail(path, f"longer than {max_length} characters")
    if enum is not None and value not in enum:
        _fail(path, f"{value!r} is not one of {sorted(enum)}")
    if pattern is not None and pattern.match(value) is None:
        _fail(path, f"{value!r} does not match {pattern.pattern}")
    return value


def _number(value: Any, path: str, *, minimum: float | None = None,
            maximum: float | None = None) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        _fail(path, "expected a number")
    number = float(value)
    if math.isnan(number) or math.isinf(number):
        _fail(path, "expected a finite number")
    if minimum is not None and number < minimum:
        _fail(path, f"below minimum {minimum}")
    if maximum is not None and number > maximum:
        _fail(path, f"above maximum {maximum}")
    return number


def _integer(value: Any, path: str, *, minimum: int | None = None) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        _fail(path, "expected an integer")
    if minimum is not None and value < minimum:
        _fail(path, f"below minimum {minimum}")
    return value


def _date_time(value: Any, path: str) -> str:
    text = _string(value, path)
    if _DATE_TIME_RE.match(text) is None:
        _fail(path, f"{text!r} is not an RFC 3339 date-time")
    try:
        moment = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        _fail(path, f"{text!r} is not a valid date-time")
    if moment.tzinfo is None or moment.utcoffset() is None:
        _fail(path, "date-time must carry an offset")
    return text


def _feature(value: Any, path: str, *, allowed_properties: set[str],
             required_properties: set[str]) -> dict[str, Any]:
    feature = _object(value, path, {"properties"}, {"properties"})
    properties = _object(
        feature["properties"], f"{path}.properties",
        required_properties, allowed_properties,
    )
    return properties


def _validate_status(features: dict[str, Any]) -> None:
    properties = _feature(
        features["status"], "$.features.status",
        allowed_properties={"value"}, required_properties={"value"},
    )
    _string(properties["value"], "$.features.status.properties.value", enum=STATUSES)


def _validate_position(features: dict[str, Any]) -> None:
    properties = _feature(
        features["position"], "$.features.position",
        allowed_properties={"value", "unit"}, required_properties={"value"},
    )
    if "unit" in properties:
        _string(properties["unit"], "$.features.position.properties.unit")
    point = _object(
        properties["value"], "$.features.position.properties.value",
        {"lat", "lon"},
        {
            "lat", "lon", "track_id", "chainage_m", "accuracy_m",
            "direction", "speed_kmh", "station_code",
        },
    )
    _number(point["lat"], "$.features.position.properties.value.lat", minimum=-90, maximum=90)
    _number(point["lon"], "$.features.position.properties.value.lon", minimum=-180, maximum=180)
    if "track_id" in point:
        _string(point["track_id"], "$.features.position.properties.value.track_id",
                max_length=64)
    if "chainage_m" in point:
        _number(point["chainage_m"], "$.features.position.properties.value.chainage_m")
    if "accuracy_m" in point:
        _number(point["accuracy_m"], "$.features.position.properties.value.accuracy_m",
                minimum=0)
    if "direction" in point:
        _string(point["direction"], "$.features.position.properties.value.direction",
                enum=DIRECTIONS)
    if "speed_kmh" in point:
        _number(point["speed_kmh"], "$.features.position.properties.value.speed_kmh",
                minimum=0)
    if "station_code" in point:
        _string(point["station_code"], "$.features.position.properties.value.station_code",
                max_length=16)


def _validate_identity(features: dict[str, Any]) -> None:
    properties = _feature(
        features["identity"], "$.features.identity",
        allowed_properties={"value"}, required_properties={"value"},
    )
    value = _object(
        properties["value"], "$.features.identity.properties.value",
        {"confidence", "method"},
        {"confidence", "method", "conflicting_sources"},
    )
    _number(value["confidence"], "$.features.identity.properties.value.confidence",
            minimum=0, maximum=1)
    _string(value["method"], "$.features.identity.properties.value.method",
            enum=METHODS)
    if "conflicting_sources" in value:
        sources = value["conflicting_sources"]
        if not isinstance(sources, list) or len(sources) > 8:
            _fail("$.features.identity.properties.value.conflicting_sources",
                  "expected an array of at most 8 strings")
        for index, source in enumerate(sources):
            _string(source, f"$.features.identity.properties.value.conflicting_sources[{index}]")


def _validate_last_seen(features: dict[str, Any]) -> None:
    properties = _feature(
        features["last_seen"], "$.features.last_seen",
        allowed_properties={"value", "source_type", "source_id"},
        required_properties={"value"},
    )
    _date_time(properties["value"], "$.features.last_seen.properties.value")
    if "source_type" in properties:
        _string(properties["source_type"], "$.features.last_seen.properties.source_type",
                max_length=32)
    if "source_id" in properties:
        _string(properties["source_id"], "$.features.last_seen.properties.source_id",
                max_length=64)


def _validate_confidence(features: dict[str, Any]) -> None:
    properties = _feature(
        features["confidence"], "$.features.confidence",
        allowed_properties={"value", "unit", "factors"},
        required_properties={"value"},
    )
    _number(properties["value"], "$.features.confidence.properties.value",
            minimum=0, maximum=1)
    if "unit" in properties:
        _string(properties["unit"], "$.features.confidence.properties.unit")
        if properties["unit"] != "probability":
            _fail("$.features.confidence.properties.unit", "must be 'probability'")
    if "factors" in properties:
        _object(properties["factors"], "$.features.confidence.properties.factors",
                set(), set(properties["factors"]))


def _validate_conflicts(features: dict[str, Any]) -> None:
    properties = _feature(
        features["conflicts"], "$.features.conflicts",
        allowed_properties={"value", "open"}, required_properties=set(),
    )
    if "value" in properties:
        _integer(properties["value"], "$.features.conflicts.properties.value", minimum=0)
    if "open" in properties:
        items = properties["open"]
        if not isinstance(items, list) or len(items) > 8:
            _fail("$.features.conflicts.properties.open",
                  "expected an array of at most 8 items")
        for index, item in enumerate(items):
            path = f"$.features.conflicts.properties.open[{index}]"
            entry = _object(item, path, set(), {"source_id", "claim", "observed_at"})
            if "source_id" in entry:
                _string(entry["source_id"], f"{path}.source_id")
            if "claim" in entry:
                _string(entry["claim"], f"{path}.claim")
            if "observed_at" in entry:
                _date_time(entry["observed_at"], f"{path}.observed_at")


def validate_projection(document: Any) -> None:
    """Validate a twin projection against the contract structure."""
    top = _object(
        document, "$",
        {"policyId", "attributes", "features"},
        {"policyId", "attributes", "features"},
    )
    _string(top["policyId"], "$.policyId", pattern=POLICY_RE)
    attributes = _object(
        top["attributes"], "$.attributes",
        {"name", "wagon_number", "_isType"},
        {
            "_isType", "_parents", "name", "wagon_number", "wagon_type",
            "operator", "polygon", "projection_version", "projection_source",
        },
    )
    _string(attributes["name"], "$.attributes.name", max_length=128)
    _string(attributes["wagon_number"], "$.attributes.wagon_number",
            pattern=WAGON_NUMBER_RE)
    if attributes["_isType"] is not False:
        _fail("$.attributes._isType", "must be false")
    if "_parents" in attributes:
        _string(attributes["_parents"], "$.attributes._parents")
    if "wagon_type" in attributes:
        _string(attributes["wagon_type"], "$.attributes.wagon_type", max_length=32)
    if "operator" in attributes:
        _string(attributes["operator"], "$.attributes.operator", max_length=128)
    if "polygon" in attributes:
        _string(attributes["polygon"], "$.attributes.polygon", max_length=32)
    if "projection_version" in attributes:
        _integer(attributes["projection_version"], "$.attributes.projection_version",
                 minimum=0)
    if "projection_source" in attributes:
        _string(attributes["projection_source"], "$.attributes.projection_source")

    features = _object(
        top["features"], "$.features",
        {"status", "position", "identity", "last_seen", "confidence"},
        {"status", "position", "identity", "last_seen", "confidence", "conflicts", "fingerprint"},
    )
    _validate_status(features)
    _validate_position(features)
    _validate_identity(features)
    _validate_last_seen(features)
    _validate_confidence(features)
    if "conflicts" in features:
        _validate_conflicts(features)
