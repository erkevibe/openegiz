"""PostgreSQL implementation of the observation store port.

Written for psycopg 3 (``pip install psycopg[binary]``); the import is guarded so
that the rest of rail_core works without the driver installed.

Table and column names follow ``services/rail-geo/sql/001_schema.sql`` exactly:
``rail.observation`` and ``rail.observation_link`` are append-only, ingestion
never updates a row, and ``observation.wagon_number`` stays NULL because
identity lives in the link table.

Fidelity note: the canonical payload carries fields the schema has no column for
-- ``location.station_code`` and ``location.heading_deg``. Both are needed by
conflict detection and the position feature, so they are kept in the open
``attributes`` jsonb column under the reserved key ``_rail_core_location`` and
removed again by :func:`_evidence_from_row`. Media, ``raw_ref`` and fingerprint
come from the delivered payload, which the pipeline passes in unchanged.

The caller owns connection and transaction handling; nothing here commits.
``record`` and the links that follow it belong to one transaction: the pipeline
cannot roll back, so a crash between them would leave an observation that a
redelivery reports as a duplicate and whose links are never written.
"""

from __future__ import annotations

import json
from datetime import datetime
from typing import Any, Mapping, Sequence

try:
    import psycopg
except ImportError:  # pragma: no cover - exercised only without the driver
    psycopg = None

from ..observation import SCHEMA_VERSION, Observation

LOCATION_EXTRA_KEY = "_rail_core_location"
LINK_KINDS = ("identified", "anonymous")

_INSERT_OBSERVATION = """
INSERT INTO rail.observation (
    event_id, observed_at, received_at, source_id, source_type, source_thing_id,
    reliability, clock_quality, claimed_number, check_digit_valid,
    identity_confidence, anonymous, candidates, speed_kmh, direction,
    axle_count, weight_t, axle_loads, point, track_id, chainage_m, accuracy_m,
    zone, media, raw_ref, fingerprint, attributes, connector_version,
    correlation_id, dedup_key
) VALUES (
    %(event_id)s::uuid, %(observed_at)s, %(received_at)s, %(source_id)s,
    %(source_type)s, %(source_thing_id)s, %(reliability)s, %(clock_quality)s,
    %(claimed_number)s, %(check_digit_valid)s, %(identity_confidence)s,
    %(anonymous)s, %(candidates)s::jsonb, %(speed_kmh)s, %(direction)s,
    %(axle_count)s, %(weight_t)s, %(axle_loads)s::jsonb,
    CASE WHEN %(point_lat)s IS NULL OR %(point_lon)s IS NULL THEN NULL
         ELSE ST_SetSRID(ST_MakePoint(%(point_lon)s, %(point_lat)s), 4326)::geography
    END,
    %(track_id)s, %(chainage_m)s, %(accuracy_m)s, %(zone)s, %(media)s::jsonb,
    %(raw_ref)s, %(fingerprint)s::jsonb, %(attributes)s::jsonb,
    %(connector_version)s, %(correlation_id)s::uuid, %(dedup_key)s
)
ON CONFLICT DO NOTHING
RETURNING event_id
"""

_INSERT_LINK = """
INSERT INTO rail.observation_link (
    observation_id, wagon_number, link_kind, confidence
) VALUES (%s::uuid, %s, %s, %s)
ON CONFLICT (observation_id, wagon_number) DO NOTHING
"""

_CLOSE_WAGON_STATE = """
UPDATE rail.wagon_state_history
   SET valid_to = %s
 WHERE wagon_number = %s AND valid_to IS NULL
"""

_INSERT_WAGON_STATE = """
INSERT INTO rail.wagon_state_history (
    wagon_number, valid_from, status, track_id, chainage_m, point,
    confidence, method
) VALUES (
    %s, %s, %s, %s, %s, %s::geography, %s, %s
)
ON CONFLICT (wagon_number, valid_from) DO NOTHING
"""

_SELECT_WAGON_OBSERVATIONS = """
SELECT o.event_id, o.observed_at, o.received_at, o.source_id, o.source_type,
       o.source_thing_id, o.reliability, o.clock_quality, o.claimed_number,
       o.check_digit_valid, o.identity_confidence, o.anonymous, o.candidates,
       o.speed_kmh, o.direction, o.axle_count, o.weight_t, o.axle_loads,
       o.track_id, o.chainage_m, o.accuracy_m, o.zone, o.media, o.raw_ref,
       o.fingerprint, o.attributes, o.connector_version, o.correlation_id,
       o.dedup_key,
       ST_Y(o.point::geometry) AS point_lat,
       ST_X(o.point::geometry) AS point_lon
FROM rail.observation o
JOIN rail.observation_link l ON l.observation_id = o.event_id
WHERE l.wagon_number = %s
  AND l.link_kind = ANY(%s)
  AND o.observed_at >= %s
ORDER BY o.observed_at ASC, o.event_id ASC
"""


def _require_psycopg() -> None:
    if psycopg is None:
        raise RuntimeError("psycopg is not installed; pip install 'psycopg[binary]'")


def _iso(moment: datetime) -> str:
    return moment.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _json(value: Any) -> str | None:
    return None if value is None else json.dumps(value, sort_keys=True)


def _candidates(observation: Observation) -> list[dict[str, Any]] | None:
    items = [
        {
            key: value
            for key, value in (
                ("number", candidate.number),
                ("confidence", candidate.confidence),
                ("reason", candidate.reason),
            )
            if value is not None
        }
        for candidate in observation.subject.candidates
    ]
    return items or None


def _attributes(observation: Observation) -> dict[str, Any] | None:
    attributes = dict(observation.evidence_attributes)
    location_extra: dict[str, Any] = {}
    if observation.location.station_code is not None:
        location_extra["station_code"] = observation.location.station_code
    if observation.location.heading_deg is not None:
        location_extra["heading_deg"] = observation.location.heading_deg
    if location_extra:
        attributes[LOCATION_EXTRA_KEY] = location_extra
    return attributes or None


def _evidence(payload: Mapping[str, Any]) -> Mapping[str, Any]:
    evidence = payload.get("evidence")
    return evidence if isinstance(evidence, Mapping) else {}


class PostgresObservationStore:
    """Observation store on top of an open psycopg 3 connection."""

    def __init__(self, connection: Any) -> None:
        self._connection = connection

    def transaction(self) -> Any:
        """Open a psycopg transaction; commit on clean exit, roll back otherwise."""
        return self._connection.transaction()

    def connection_commit(self) -> None:
        """Commit work performed outside ``transaction`` (used by the service loop)."""
        self._connection.commit()

    def connection_rollback(self) -> None:
        """Roll back a failed unit of work."""
        self._connection.rollback()

    def connection_close(self) -> None:
        """Close the connection on shutdown."""
        self._connection.close()

    def record(
        self,
        observation: Observation,
        dedup_key: str,
        payload: Mapping[str, Any],
    ) -> str | None:
        """Insert one observation; return its event id or ``None`` on replay."""
        _require_psycopg()
        evidence = _evidence(payload)
        point = observation.location.point
        params = {
            "event_id": observation.event_id,
            "observed_at": observation.observed_at,
            "received_at": observation.received_at,
            "source_id": observation.source.id,
            "source_type": observation.source.type,
            "source_thing_id": observation.source.thing_id,
            "reliability": observation.source.reliability,
            "clock_quality": observation.clock_quality,
            "claimed_number": observation.subject.claimed_number,
            "check_digit_valid": observation.subject.check_digit_valid,
            "identity_confidence": observation.subject.identity_confidence,
            "anonymous": observation.subject.anonymous,
            "candidates": _json(_candidates(observation)),
            "speed_kmh": observation.kinematics.speed_kmh,
            "direction": observation.kinematics.direction,
            "axle_count": observation.kinematics.axle_count,
            "weight_t": observation.kinematics.weight_t,
            "axle_loads": _json(list(observation.kinematics.axle_loads_t) or None),
            "point_lat": point.lat if point is not None else None,
            "point_lon": point.lon if point is not None else None,
            "track_id": observation.location.track_id,
            "chainage_m": observation.location.chainage_m,
            "accuracy_m": observation.location.accuracy_m,
            "zone": observation.location.zone,
            "media": _json(evidence.get("media")),
            "raw_ref": evidence.get("raw_ref"),
            "fingerprint": _json(evidence.get("fingerprint")),
            "attributes": _json(_attributes(observation)),
            "connector_version": observation.provenance.connector_version,
            "correlation_id": observation.provenance.correlation_id,
            "dedup_key": dedup_key,
        }
        with self._connection.cursor() as cursor:
            cursor.execute(_INSERT_OBSERVATION, params)
            row = cursor.fetchone()
        if row is None:
            return None
        return str(row["event_id"])

    def link(
        self,
        observation_id: str,
        wagon_number: str,
        link_kind: str,
        confidence: float | None,
    ) -> None:
        """Append one identity link; a repeated pair is ignored."""
        _require_psycopg()
        with self._connection.cursor() as cursor:
            cursor.execute(
                _INSERT_LINK,
                (observation_id, wagon_number, link_kind, confidence),
            )

    def recent_wagon_observations(
        self,
        wagon_number: str,
        since: datetime,
    ) -> Sequence[Mapping[str, Any]]:
        """Return canonical payloads of one wagon observed at or after ``since``."""
        _require_psycopg()
        from psycopg.rows import dict_row

        with self._connection.cursor(row_factory=dict_row) as cursor:
            cursor.execute(
                _SELECT_WAGON_OBSERVATIONS,
                (wagon_number, list(LINK_KINDS), since),
            )
            rows = cursor.fetchall()
        return [_payload_from_row(row) for row in rows]

    def append_state(
        self,
        *,
        wagon_number: str,
        valid_from: datetime,
        status: str,
        track_id: str | None,
        chainage_m: float | None,
        lat: float | None,
        lon: float | None,
        confidence: float | None,
        method: str | None,
    ) -> None:
        """Close the open interval of a wagon and append the new state.

        Both statements run in one transaction so the timeline never holds two
        open intervals for the same wagon, which the schema forbids.
        """
        _require_psycopg()
        point = None
        if lat is not None and lon is not None:
            point = f"SRID=4326;POINT({lon} {lat})"
        with self._connection.transaction():
            with self._connection.cursor() as cursor:
                cursor.execute(_CLOSE_WAGON_STATE, (valid_from, wagon_number))
                cursor.execute(
                    _INSERT_WAGON_STATE,
                    (
                        wagon_number,
                        valid_from,
                        status,
                        track_id,
                        chainage_m,
                        point,
                        confidence,
                        method,
                    ),
                )


def _location_extra(attributes: Any) -> Mapping[str, Any]:
    if isinstance(attributes, Mapping):
        extra = attributes.get(LOCATION_EXTRA_KEY)
        if isinstance(extra, Mapping):
            return extra
    return {}


def _source_from_row(row: Mapping[str, Any]) -> dict[str, Any]:
    source: dict[str, Any] = {
        "id": row["source_id"],
        "type": row["source_type"],
    }
    if row["source_thing_id"] is not None:
        source["thing_id"] = row["source_thing_id"]
    if row["reliability"] is not None:
        source["reliability"] = row["reliability"]
    return source


def _subject_from_row(row: Mapping[str, Any]) -> dict[str, Any]:
    subject: dict[str, Any] = {"anonymous": bool(row["anonymous"])}
    if row["claimed_number"] is not None:
        subject["claimed_number"] = row["claimed_number"]
    if row["check_digit_valid"] is not None:
        subject["check_digit_valid"] = row["check_digit_valid"]
    if row["identity_confidence"] is not None:
        subject["identity_confidence"] = row["identity_confidence"]
    if row["candidates"]:
        subject["candidates"] = [dict(item) for item in row["candidates"]]
    return subject


def _kinematics_from_row(row: Mapping[str, Any]) -> dict[str, Any]:
    kinematics: dict[str, Any] = {}
    for column, key in (
        ("speed_kmh", "speed_kmh"),
        ("direction", "direction"),
        ("axle_count", "axle_count"),
        ("weight_t", "weight_t"),
        ("axle_loads", "axle_loads_t"),
    ):
        if row[column] is not None:
            kinematics[key] = row[column]
    return kinematics


def _location_from_row(row: Mapping[str, Any]) -> dict[str, Any]:
    extra = _location_extra(row["attributes"])
    location: dict[str, Any] = {
        "accuracy_m": row["accuracy_m"],
        "zone": row["zone"],
    }
    if row["point_lat"] is not None and row["point_lon"] is not None:
        location["point"] = {"lat": row["point_lat"], "lon": row["point_lon"]}
    if row["track_id"] is not None:
        location["track_id"] = row["track_id"]
    if row["chainage_m"] is not None:
        location["chainage_m"] = row["chainage_m"]
    if extra.get("station_code") is not None:
        location["station_code"] = extra["station_code"]
    if extra.get("heading_deg") is not None:
        location["heading_deg"] = extra["heading_deg"]
    return location


def _evidence_from_row(row: Mapping[str, Any]) -> dict[str, Any]:
    evidence: dict[str, Any] = {}
    if row["media"]:
        evidence["media"] = row["media"]
    if row["raw_ref"] is not None:
        evidence["raw_ref"] = row["raw_ref"]
    if row["fingerprint"]:
        evidence["fingerprint"] = row["fingerprint"]
    attributes = row["attributes"]
    if isinstance(attributes, Mapping):
        attributes = {
            key: value
            for key, value in attributes.items()
            if key != LOCATION_EXTRA_KEY
        }
    if attributes:
        evidence["attributes"] = attributes
    return evidence


def _payload_from_row(row: Mapping[str, Any]) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "event_id": str(row["event_id"]),
        "schema_version": SCHEMA_VERSION,
        "observed_at": _iso(row["observed_at"]),
        "clock_quality": row["clock_quality"],
        "source": _source_from_row(row),
        "subject": _subject_from_row(row),
        "kinematics": _kinematics_from_row(row),
        "location": _location_from_row(row),
        "provenance": {
            "received_at": _iso(row["received_at"]),
            "connector_version": row["connector_version"],
        },
    }
    if row["correlation_id"] is not None:
        payload["provenance"]["correlation_id"] = str(row["correlation_id"])
    evidence = _evidence_from_row(row)
    if evidence:
        payload["evidence"] = evidence
    return payload
