"""Shared fixtures for rail-core tests.

Only the standard library is used. The fixtures build contract-shaped raw
dictionaries so the observation loader is exercised on every test.
"""

from __future__ import annotations

import sys
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

PACKAGE_ROOT = Path(__file__).resolve().parents[1]
if str(PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(PACKAGE_ROOT))

from rail_core.observation import Observation, load_observation  # noqa: E402

NOW = datetime(2026, 12, 9, 12, 0, tzinfo=timezone.utc)

VALID_STEM = "1234567"
VALID_NUMBER = "12345674"
SECOND_STEM = "2000002"
SECOND_NUMBER = "20000022"
THIRD_STEM = "3000003"
THIRD_NUMBER = "30000038"
INVALID_NUMBER = "12345670"


def iso(moment: datetime) -> str:
    return (
        moment.astimezone(timezone.utc)
        .isoformat(timespec="milliseconds")
        .replace("+00:00", "Z")
    )


def event_id(index: int) -> str:
    return str(uuid.UUID(int=index, version=4))


def raw_observation(
    *,
    id_index: int = 1,
    source_id: str = "cam-test-01",
    source_type: str = "cv",
    reliability: float | None = 0.9,
    sequence: int | None = None,
    age_seconds: float = 0.0,
    claimed_number: str | None = None,
    candidates: list[dict[str, Any]] | None = None,
    identity_confidence: float = 0.0,
    anonymous: bool = False,
    check_digit_valid: bool | None = None,
    lat: float = 43.2,
    lon: float = 76.9,
    track_id: str | None = "T-1",
    chainage_m: float | None = 1000.0,
    station_code: str | None = None,
    speed_kmh: float | None = None,
    direction: str | None = None,
    zone: str = "in_transit",
    with_point: bool = True,
    attributes: dict[str, Any] | None = None,
    extra: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Build a raw observation payload close to what a real connector sends."""
    observed_at = NOW - timedelta(seconds=age_seconds)
    subject: dict[str, Any] = {
        "identity_confidence": identity_confidence,
        "anonymous": anonymous,
    }
    if claimed_number is not None:
        subject["claimed_number"] = claimed_number
    if check_digit_valid is not None:
        subject["check_digit_valid"] = check_digit_valid
    if candidates:
        subject["candidates"] = candidates
    location: dict[str, Any] = {
        "accuracy_m": 4.0,
        "zone": zone,
    }
    if with_point:
        location["point"] = {"lat": lat, "lon": lon, "accuracy_m": 4.0}
    if track_id is not None:
        location["track_id"] = track_id
    if chainage_m is not None:
        location["chainage_m"] = chainage_m
    if station_code is not None:
        location["station_code"] = station_code
    source: dict[str, Any] = {"id": source_id, "type": source_type}
    if reliability is not None:
        source["reliability"] = reliability
    if sequence is not None:
        source["sequence"] = sequence
    kinematics: dict[str, Any] = {}
    if speed_kmh is not None:
        kinematics["speed_kmh"] = speed_kmh
    if direction is not None:
        kinematics["direction"] = direction
    evidence_attributes: dict[str, Any] = {"frame_index": 7}
    if attributes:
        evidence_attributes.update(attributes)
    payload: dict[str, Any] = {
        "event_id": event_id(id_index),
        "schema_version": "1.0",
        "observed_at": iso(observed_at),
        "clock_quality": "ntp",
        "source": source,
        "subject": subject,
        "location": location,
        "evidence": {"attributes": evidence_attributes},
        "provenance": {
            "received_at": iso(observed_at + timedelta(seconds=0.4)),
            "connector_version": "test-connector/0.1.0",
            "transport": "file",
        },
    }
    if kinematics:
        payload["kinematics"] = kinematics
    if extra:
        payload.update(extra)
    return payload


def make_observation(**kwargs: Any) -> Observation:
    """Build and validate one observation from the fixture defaults."""
    return load_observation(raw_observation(**kwargs))


def strong_identity(
    *,
    id_index: int,
    source_id: str,
    source_type: str = "rfid",
    age_seconds: float,
    stem: str = VALID_STEM,
    number: str = VALID_NUMBER,
    confidence: float = 0.99,
    **kwargs: Any,
) -> Observation:
    """One high-confidence, check-digit-valid observation."""
    return make_observation(
        id_index=id_index,
        source_id=source_id,
        source_type=source_type,
        age_seconds=age_seconds,
        claimed_number=number,
        check_digit_valid=True,
        candidates=[{"number": stem, "confidence": confidence}],
        identity_confidence=confidence,
        **kwargs,
    )
