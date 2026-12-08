"""Twin status projection and conflict detection.

Given a set of validated observations and an explicit ``now``, this module
produces the live state that a wagon Twin may carry and the projection payload
that matches ``contracts/rail/wagon-twin-1.0.schema.json``.

Status precedence, highest first:

1. ``CONFLICT`` when a cross-source contradiction or an identity collapse is
   open inside the presence window;
2. ``UNKNOWN`` when no observation exists at all;
3. ``STALE`` when observations exist but all are older than 24 h;
4. ``CONFIRMED`` when identity confidence is at least 0.9, the best
   observation is younger than 900 s and is internally consistent;
5. ``OBSERVED`` when identity confidence is at least 0.4 and the last
   observation is younger than 24 h;
6. ``UNKNOWN`` otherwise (for example presence without a resolved identity).

Nothing here reads a clock; ``now`` is always supplied by the caller.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Final, Sequence

from . import explain, fusion
from . import wagon_number as wagon_number_module
from .dedup import unique_observations
from .observation import Observation

STATUS_UNKNOWN: Final = "UNKNOWN"
STATUS_OBSERVED: Final = "OBSERVED"
STATUS_CONFIRMED: Final = "CONFIRMED"
STATUS_STALE: Final = "STALE"
STATUS_CONFLICT: Final = "CONFLICT"

STATUSES: Final = frozenset(
    {STATUS_UNKNOWN, STATUS_OBSERVED, STATUS_CONFIRMED, STATUS_STALE, STATUS_CONFLICT}
)

SITE_RADIUS_M: Final = 250.0
CONFLICT_WINDOW_SECONDS: Final = 120.0
COLLAPSE_REFERENCE_SECONDS: Final = 3600.0
COLLAPSE_IDENTITY_THRESHOLD: Final = 0.4
CONFIRM_IDENTITY_THRESHOLD: Final = 0.9
CONFIRM_AGE_SECONDS: Final = 900.0
OBSERVED_IDENTITY_THRESHOLD: Final = 0.4
MAX_PAYLOAD_CONFLICTS: Final = 8


@dataclass(frozen=True)
class Conflict:
    """One open contradiction that a dispatcher must resolve."""

    source_id: str
    claim: str
    observed_at: datetime
    reason: str


@dataclass(frozen=True)
class Assessment:
    """Computed state for one wagon at ``now``."""

    status: str
    now: datetime
    presence: fusion.PresenceResult
    identity: fusion.IdentityResult
    conflicts: tuple[Conflict, ...]
    scored: tuple[fusion.ScoredObservation, ...]
    last_observation: Observation | None
    best_observation: Observation | None
    position_observation: Observation | None


def _require_aware(moment: datetime) -> None:
    if moment.tzinfo is None or moment.utcoffset() is None:
        raise ValueError("now must be timezone-aware")


def _iso(moment: datetime) -> str:
    return (
        moment.astimezone(timezone.utc)
        .isoformat(timespec="milliseconds")
        .replace("+00:00", "Z")
    )


def _same_site(first: Observation, second: Observation) -> bool:
    """Return True when two detections happened at the same place.

    A station code is the strongest evidence. Otherwise the same track within
    250 m, or two points within 250 m, count as one site.
    """
    first_location = first.location
    second_location = second.location
    if (
        first_location.station_code is not None
        and first_location.station_code == second_location.station_code
    ):
        return True
    if (
        first_location.track_id is not None
        and first_location.track_id == second_location.track_id
        and first_location.chainage_m is not None
        and second_location.chainage_m is not None
        and abs(first_location.chainage_m - second_location.chainage_m) <= SITE_RADIUS_M
    ):
        return True
    if first_location.point is not None and second_location.point is not None:
        distance = fusion.haversine_m(
            first_location.point.lat,
            first_location.point.lon,
            second_location.point.lat,
            second_location.point.lon,
        )
        return distance <= SITE_RADIUS_M
    return False


def _conflict_key(conflict: Conflict) -> tuple[str, str, str]:
    return (conflict.source_id, conflict.claim, _iso(conflict.observed_at))


def detect_sensor_conflicts(
    scored: Sequence[fusion.ScoredObservation],
) -> tuple[Conflict, ...]:
    """Find cross-source number contradictions inside 120 s at one site."""
    windowed = sorted(
        (item for item in scored if item.in_presence_window),
        key=lambda item: (item.observation.observed_at, item.observation.event_id),
    )
    found: dict[tuple[str, str, str], Conflict] = {}
    for index, first in enumerate(windowed):
        for second in windowed[index + 1:]:
            elapsed = (
                second.observation.observed_at - first.observation.observed_at
            ).total_seconds()
            if elapsed > CONFLICT_WINDOW_SECONDS:
                break
            if first.observation.source.id == second.observation.source.id:
                continue
            if not _same_site(first.observation, second.observation):
                continue
            first_claim = fusion.top_candidate(first.observation)
            second_claim = fusion.top_candidate(second.observation)
            if first_claim is None or second_claim is None:
                continue
            if first_claim == second_claim:
                continue
            for item in (first, second):
                claim = fusion.top_candidate(item.observation)
                if claim is None:
                    continue
                conflict = Conflict(
                    source_id=item.observation.source.id,
                    claim=claim,
                    observed_at=item.observation.observed_at,
                    reason="sensor_disagreement",
                )
                found[_conflict_key(conflict)] = conflict
    return tuple(
        sorted(
            found.values(),
            key=lambda entry: (entry.observed_at, entry.source_id, entry.claim),
        )
    )


def detect_identity_collapse(
    scored: Sequence[fusion.ScoredObservation],
    now: datetime,
) -> tuple[Conflict, ...]:
    """Detect identity confidence falling below 0.4 while reads keep arriving.

    Confidence is compared at two times: the hour before ``now - 3600`` and the
    recent hour. The recent window is intentional: evidence that is an hour old
    no longer describes what the sensors are currently saying. A collapse
    requires the older window to have been confident and the recent window to
    be ambiguous.
    """
    cutoff = now - timedelta(seconds=COLLAPSE_REFERENCE_SECONDS)
    earlier_horizon = cutoff - timedelta(seconds=fusion.PRESENCE_WINDOW_SECONDS)
    earlier_observations = [
        item.observation
        for item in scored
        if earlier_horizon <= item.observation.observed_at <= cutoff
    ]
    recent = [
        item
        for item in scored
        if item.in_presence_window and item.observation.observed_at > cutoff
    ]
    if not recent:
        return ()
    past = fusion.identity_votes(fusion.score_series(earlier_observations, cutoff))
    if past.confidence < COLLAPSE_IDENTITY_THRESHOLD:
        return ()
    # Anonymous reads do not contradict an identity, so a recent hour made only
    # of them must not look like a collapse.
    recent_identified = [
        item.observation
        for item in recent
        if not item.observation.subject.anonymous
        and item.observation.subject.identity_confidence > 0.0
    ]
    if not recent_identified:
        return ()
    current = fusion.identity_votes(
        fusion.score_series(recent_identified, now)
    )
    if current.confidence >= COLLAPSE_IDENTITY_THRESHOLD:
        return ()
    found: list[Conflict] = []
    ordered = sorted(
        recent,
        key=lambda item: (item.observation.observed_at, item.observation.event_id),
        reverse=True,
    )
    for item in ordered[:MAX_PAYLOAD_CONFLICTS]:
        claim = fusion.top_candidate(item.observation) or "anonymous"
        found.append(
            Conflict(
                source_id=item.observation.source.id,
                claim=claim,
                observed_at=item.observation.observed_at,
                reason="identity_collapse",
            )
        )
    return tuple(found)


def detect_conflicts(
    scored: Sequence[fusion.ScoredObservation],
    now: datetime,
) -> tuple[Conflict, ...]:
    """Collect sensor and identity contradictions, de-duplicated and ordered."""
    found: dict[tuple[str, str, str], Conflict] = {}
    for conflict in detect_sensor_conflicts(scored) + detect_identity_collapse(scored, now):
        found.setdefault(_conflict_key(conflict), conflict)
    return tuple(
        sorted(
            found.values(),
            key=lambda entry: (entry.observed_at, entry.source_id, entry.claim),
        )
    )


def _latest(scored: Sequence[fusion.ScoredObservation]) -> fusion.ScoredObservation | None:
    if not scored:
        return None
    return max(
        scored,
        key=lambda item: (item.observation.observed_at, item.observation.event_id),
    )


def _best(scored: Sequence[fusion.ScoredObservation]) -> fusion.ScoredObservation | None:
    windowed = [item for item in scored if item.in_presence_window]
    if not windowed:
        return None
    return sorted(
        windowed,
        key=lambda item: (-item.factors.presence_weight, item.observation.event_id),
    )[0]


def _newest_position(
    scored: Sequence[fusion.ScoredObservation],
) -> Observation | None:
    with_point = [
        item.observation for item in scored if item.observation.location.point is not None
    ]
    if not with_point:
        return None
    return max(with_point, key=lambda item: (item.observed_at, item.event_id))


def project_status(
    scored: Sequence[fusion.ScoredObservation],
    identity: fusion.IdentityResult,
    conflicts: Sequence[Conflict],
    now: datetime,
) -> str:
    """Return the twin status for one scored observation set."""
    if conflicts:
        return STATUS_CONFLICT
    if not scored:
        return STATUS_UNKNOWN
    latest = _latest(scored)
    assert latest is not None
    last_age = (now - latest.observation.observed_at).total_seconds()
    if last_age > fusion.PRESENCE_WINDOW_SECONDS:
        return STATUS_STALE
    best = _best(scored)
    if (
        best is not None
        and identity.confidence >= CONFIRM_IDENTITY_THRESHOLD
        and (now - best.observation.observed_at).total_seconds() < CONFIRM_AGE_SECONDS
        and best.factors.consistency > 0.0
    ):
        return STATUS_CONFIRMED
    if (
        identity.confidence >= OBSERVED_IDENTITY_THRESHOLD
        and last_age < fusion.PRESENCE_WINDOW_SECONDS
    ):
        return STATUS_OBSERVED
    return STATUS_UNKNOWN


def assess_state(observations: Sequence[Observation], now: datetime) -> Assessment:
    """Compute the full twin state at ``now`` from validated observations."""
    _require_aware(now)
    unique, _dropped = unique_observations(observations)
    scored = fusion.score_series(unique, now)
    windowed = tuple(item for item in scored if item.in_presence_window)
    presence = fusion.presence_score(scored)
    identity = fusion.identity_votes(windowed)
    conflicts = detect_conflicts(scored, now)
    status = project_status(scored, identity, conflicts, now)
    latest = _latest(scored)
    best = _best(scored)
    return Assessment(
        status=status,
        now=now,
        presence=presence,
        identity=identity,
        conflicts=conflicts,
        scored=scored,
        last_observation=latest.observation if latest is not None else None,
        best_observation=best.observation if best is not None else None,
        position_observation=_newest_position(scored),
    )


def _position_value(
    observation: Observation,
) -> dict[str, Any]:
    location = observation.location
    point = location.point
    assert point is not None
    value: dict[str, Any] = {"lat": point.lat, "lon": point.lon}
    if location.track_id is not None:
        value["track_id"] = location.track_id
    if location.chainage_m is not None:
        value["chainage_m"] = location.chainage_m
    value["accuracy_m"] = location.accuracy_m
    if observation.kinematics.direction is not None:
        value["direction"] = observation.kinematics.direction
    if observation.kinematics.speed_kmh is not None:
        value["speed_kmh"] = observation.kinematics.speed_kmh
    if location.station_code is not None:
        value["station_code"] = location.station_code
    return value


def _conflict_payload(conflicts: Sequence[Conflict]) -> dict[str, Any]:
    open_items = [
        {
            "source_id": conflict.source_id,
            "claim": conflict.claim,
            "observed_at": _iso(conflict.observed_at),
        }
        for conflict in conflicts[:MAX_PAYLOAD_CONFLICTS]
    ]
    return {"properties": {"value": len(conflicts), "open": open_items}}


def _features(
    assessment: Assessment,
    fallback_point: tuple[float, float] | None,
) -> dict[str, Any]:
    if assessment.position_observation is not None:
        position_value = _position_value(assessment.position_observation)
    elif fallback_point is not None:
        position_value = {"lat": float(fallback_point[0]), "lon": float(fallback_point[1])}
    else:
        raise ValueError("no observation carries a position and no fallback_point was given")

    identity_value: dict[str, Any] = {
        "confidence": round(assessment.identity.confidence, 6),
        "method": assessment.identity.method,
    }
    conflicting_sources = sorted({conflict.source_id for conflict in assessment.conflicts})
    if conflicting_sources:
        identity_value["conflicting_sources"] = conflicting_sources[:MAX_PAYLOAD_CONFLICTS]

    if assessment.last_observation is not None:
        last_seen: dict[str, Any] = {
            "value": _iso(assessment.last_observation.observed_at),
            "source_type": assessment.last_observation.source.type,
            "source_id": assessment.last_observation.source.id,
        }
    else:
        last_seen = {"value": _iso(assessment.now)}

    combined = assessment.presence.probability * assessment.identity.confidence
    factors = explain.factor_breakdown(
        assessment.scored,
        assessment.presence,
        assessment.identity,
        assessment.conflicts,
        assessment.status,
        assessment.now,
    )
    return {
        "status": {"properties": {"value": assessment.status}},
        "position": {"properties": {"value": position_value}},
        "identity": {"properties": {"value": identity_value}},
        "last_seen": {"properties": last_seen},
        "confidence": {
            "properties": {
                "value": round(min(max(combined, 0.0), 1.0), 6),
                "unit": "probability",
                "factors": factors,
            }
        },
        "conflicts": _conflict_payload(assessment.conflicts),
    }


def build_projection(
    assessment: Assessment,
    *,
    wagon_number: str,
    policy_id: str = "rail:basic_policy",
    name: str | None = None,
    projection_version: int = 0,
    projection_source: str = fusion.MODEL_VERSION,
    fallback_point: tuple[float, float] | None = None,
) -> dict[str, Any]:
    """Build a Twin payload matching the wagon-twin contract exactly.

    ``wagon_number`` is the stable eight-digit identity of the twin, including
    the OSJD control digit; it must be supplied because a stale projection
    carries no live identity confidence.
    ``fallback_point`` is required only when no observation ever had a point.
    """
    if not wagon_number_module.is_valid(wagon_number):
        raise ValueError(
            f"wagon_number must be 8 digits with a valid control digit, got {wagon_number!r}"
        )
    if projection_version < 0:
        raise ValueError("projection_version must be non-negative")
    display_name = name if name is not None else f"Wagon {wagon_number}"
    return {
        "policyId": policy_id,
        "attributes": {
            "_isType": False,
            "name": display_name,
            "wagon_number": wagon_number,
            "projection_version": projection_version,
            "projection_source": projection_source,
        },
        "features": _features(assessment, fallback_point),
    }
