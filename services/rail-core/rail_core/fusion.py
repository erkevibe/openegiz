"""Presence and identity scoring for rail observations.

Model summary (see services/rail-core/README.md for the full derivation):

* evidence weight for an identified reading is
  ``reliability * identity_confidence * freshness * consistency``;
* presence weight drops the identity factor, so anonymous detections still
  raise presence, as required by the fusion model;
* freshness is ``exp(-age / 21600)`` clamped to ``[0, 1]``;
* presence accumulates ``log(w / (1 - w))`` over the 24 h window and is
  clamped to ``[-6, 6]`` before sigmoid;
* identity votes are ``w * candidate_confidence`` per candidate, and the twin
  identity confidence is ``V(top) / (V(top) + V(second) + 0.25)``.

Every function takes ``now`` explicitly. No wall clock is read here.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import datetime
from typing import Final, Iterable, Mapping, Sequence

from . import wagon_number
from .observation import Observation

TAU_SECONDS: Final = 21600.0
PRESENCE_WINDOW_SECONDS: Final = 86400.0
LOG_ODDS_LIMIT: Final = 6.0
DEFAULT_RELIABILITY: Final = 0.5
MAX_PLAUSIBLE_SPEED_KMH: Final = 160.0
TRACK_CONTRADICTION_CONSISTENCY: Final = 0.5
INTERNAL_INCONSISTENCY_CONSISTENCY: Final = 0.0
IDENTITY_PRIOR_MASS: Final = 0.25
ANONYMOUS_ELIMINATION_FACTOR: Final = 0.5
MODEL_VERSION: Final = "rail-core/1.0"

_METHOD_BY_SOURCE: Final = {
    "cv": "number_ocr",
    "rfid": "rfid",
    "manual": "manual",
    "legacy": "legacy",
}


@dataclass(frozen=True)
class WeightBreakdown:
    """The multipliers behind one observation's evidence weight."""

    reliability: float
    freshness: float
    consistency: float
    identity_confidence: float
    presence_weight: float
    identity_weight: float


@dataclass(frozen=True)
class ScoredObservation:
    """An observation with its computed evidence weight."""

    observation: Observation
    age_seconds: float
    factors: WeightBreakdown
    in_presence_window: bool


@dataclass(frozen=True)
class PresenceResult:
    """Aggregated presence estimate for one wagon."""

    log_odds: float
    probability: float
    raw_log_odds: float
    observation_count: int


@dataclass(frozen=True)
class IdentityResult:
    """Aggregated identity estimate for one wagon."""

    votes: Mapping[str, float]
    number: str | None
    second_number: str | None
    confidence: float
    method: str
    anonymous_support: float
    prior_mass: float


def freshness(age_seconds: float) -> float:
    """Return the freshness multiplier for an age in seconds.

    Negative ages (a source clock ahead of ``now``) are treated as fresh and
    clamped to 1.0. Ages beyond the horizon decay towards zero but never
    become negative.
    """
    if age_seconds <= 0.0:
        return 1.0
    return min(max(math.exp(-age_seconds / TAU_SECONDS), 0.0), 1.0)


def log_odds(weight: float) -> float:
    """Return ``log(w / (1 - w))`` with the endpoints kept finite."""
    if weight <= 0.0:
        return 0.0
    clamped = min(max(weight, 1e-9), 1.0 - 1e-9)
    return math.log(clamped / (1.0 - clamped))


def sigmoid(value: float) -> float:
    """Numerically stable logistic function."""
    if value >= 0.0:
        return 1.0 / (1.0 + math.exp(-value))
    scaled = math.exp(value)
    return scaled / (1.0 + scaled)


def has_location_fix(observation: Observation) -> bool:
    """Return True when the observation constrains position at all."""
    location = observation.location
    return (
        location.point is not None
        or location.track_id is not None
        or location.chainage_m is not None
        or location.station_code is not None
    )


def internal_inconsistency(observation: Observation) -> bool:
    """Detect a self-contradictory observation.

    The documented case is a positive speed with no location at all. Such a
    reading cannot be placed and must not contribute weight.
    """
    speed = observation.kinematics.speed_kmh
    return speed is not None and speed > 0.0 and not has_location_fix(observation)


def haversine_m(first_lat: float, first_lon: float, second_lat: float, second_lon: float) -> float:
    radius_m = 6371008.8
    lat1 = math.radians(first_lat)
    lat2 = math.radians(second_lat)
    delta_lat = lat2 - lat1
    delta_lon = math.radians(second_lon - first_lon)
    hav = (
        math.sin(delta_lat / 2.0) ** 2
        + math.cos(lat1) * math.cos(lat2) * math.sin(delta_lon / 2.0) ** 2
    )
    return 2.0 * radius_m * math.asin(math.sqrt(min(max(hav, 0.0), 1.0)))


def displacement_m(prior: Observation, current: Observation) -> float | None:
    """Estimate the distance between two fixes, or None when it is unknown.

    Chainage is used whenever both fixes carry it, including across a track
    change, because a chainage jump is the only cheap signal that the readings
    are far apart. Point distance is the fallback. Track calibration origins
    can differ, so the chainage comparison is a conservative approximation.
    """
    prior_location = prior.location
    current_location = current.location
    if (
        prior_location.chainage_m is not None
        and current_location.chainage_m is not None
    ):
        return abs(current_location.chainage_m - prior_location.chainage_m)
    if prior_location.point is not None and current_location.point is not None:
        return haversine_m(
            prior_location.point.lat,
            prior_location.point.lon,
            current_location.point.lat,
            current_location.point.lon,
        )
    return None


def implied_speed_kmh(prior: Observation, current: Observation) -> float | None:
    """Return the speed implied by two fixes, or None when not computable."""
    elapsed = (current.observed_at - prior.observed_at).total_seconds()
    if elapsed <= 0.0:
        return None
    distance = displacement_m(prior, current)
    if distance is None:
        return None
    return distance / elapsed * 3.6


def consistency(observation: Observation, prior: Observation | None) -> float:
    """Return the consistency multiplier for an observation.

    ``0.0`` when the reading contradicts itself, ``0.5`` when its track
    contradicts the last known track and the implied speed exceeds 160 km/h,
    ``1.0`` otherwise.
    """
    if internal_inconsistency(observation):
        return INTERNAL_INCONSISTENCY_CONSISTENCY
    if prior is None:
        return 1.0
    prior_track = prior.location.track_id
    current_track = observation.location.track_id
    if prior_track is not None and current_track is not None and prior_track != current_track:
        speed = implied_speed_kmh(prior, observation)
        if speed is not None and speed > MAX_PLAUSIBLE_SPEED_KMH:
            return TRACK_CONTRADICTION_CONSISTENCY
    return 1.0


def _effective_identity_confidence(observation: Observation) -> float:
    if observation.subject.anonymous:
        return 0.0
    return min(max(observation.subject.identity_confidence, 0.0), 1.0)


def score_observation(
    observation: Observation,
    now: datetime,
    prior: Observation | None = None,
) -> ScoredObservation:
    """Score a single observation relative to ``now`` and an optional prior fix."""
    age_seconds = (now - observation.observed_at).total_seconds()
    freshness_value = freshness(age_seconds)
    consistency_value = consistency(observation, prior)
    reliability = observation.source.reliability
    if reliability is None:
        reliability = DEFAULT_RELIABILITY
    reliability = min(max(reliability, 0.0), 1.0)
    identity_confidence = _effective_identity_confidence(observation)
    presence_weight = reliability * freshness_value * consistency_value
    identity_weight = presence_weight * identity_confidence
    return ScoredObservation(
        observation=observation,
        age_seconds=age_seconds,
        factors=WeightBreakdown(
            reliability=reliability,
            freshness=freshness_value,
            consistency=consistency_value,
            identity_confidence=identity_confidence,
            presence_weight=presence_weight,
            identity_weight=identity_weight,
        ),
        in_presence_window=age_seconds <= PRESENCE_WINDOW_SECONDS,
    )


def score_series(observations: Iterable[Observation], now: datetime) -> tuple[ScoredObservation, ...]:
    """Score a series in chronological order against the last known fix.

    Sorting by ``(observed_at, event_id)`` makes the result independent of
    delivery order. The previous fix used for the consistency check is the
    latest earlier observation that constrains position.
    """
    ordered: Sequence[Observation] = sorted(
        observations, key=lambda item: (item.observed_at, item.event_id)
    )
    scored: list[ScoredObservation] = []
    last_fix: Observation | None = None
    for observation in ordered:
        item = score_observation(observation, now, last_fix)
        scored.append(item)
        if has_location_fix(observation):
            last_fix = observation
    return tuple(scored)


def presence_score(scored: Iterable[ScoredObservation]) -> PresenceResult:
    """Aggregate presence log-odds over the 24 h window."""
    total = 0.0
    count = 0
    for item in scored:
        if not item.in_presence_window:
            continue
        total += log_odds(item.factors.presence_weight)
        count += 1
    clamped = min(max(total, -LOG_ODDS_LIMIT), LOG_ODDS_LIMIT)
    return PresenceResult(
        log_odds=clamped,
        probability=sigmoid(clamped),
        raw_log_odds=total,
        observation_count=count,
    )


def validated_stems(observations: Iterable[Observation]) -> frozenset[str]:
    """Return the stems backed by at least one check-digit-valid claim."""
    stems: set[str] = set()
    for observation in observations:
        stem = wagon_number.resolved_number(observation.subject.claimed_number)
        if stem is not None:
            stems.add(stem)
    return frozenset(stems)


def _candidate_contribution(
    item: ScoredObservation, number: str
) -> float:
    observation = item.observation
    weight = item.factors.identity_weight
    if weight <= 0.0:
        return 0.0
    total = 0.0
    for candidate in observation.subject.candidates:
        if candidate.number == number:
            total += weight * candidate.confidence
    if not observation.subject.candidates:
        stem = wagon_number.resolved_number(observation.subject.claimed_number)
        if stem == number:
            total += weight * observation.subject.identity_confidence
    return total


def _identity_method(top_number: str, scored: Sequence[ScoredObservation]) -> str:
    best_type: str | None = None
    best_contribution = 0.0
    for item in scored:
        contribution = _candidate_contribution(item, top_number)
        if contribution <= 0.0:
            continue
        if contribution > best_contribution:
            best_contribution = contribution
            best_type = item.observation.source.type
    if best_type is None:
        return "elimination"
    return _METHOD_BY_SOURCE.get(best_type, "unknown")


def identity_votes(scored: Sequence[ScoredObservation]) -> IdentityResult:
    """Aggregate candidate votes and compute the twin identity confidence.

    Only candidates backed by at least one check-digit-valid claim in the same
    window receive weight, so an unvalidated OCR claim cannot become an
    identity on its own (ADR-0015). The anonymous elimination rule is applied
    when the window contains exactly one candidate number and at least one
    anonymous observation.
    """
    validated = validated_stems(item.observation for item in scored)
    votes: dict[str, float] = {}
    for item in scored:
        observation = item.observation
        weight = item.factors.identity_weight
        if weight <= 0.0:
            continue
        if observation.subject.candidates:
            for candidate in observation.subject.candidates:
                if candidate.number not in validated:
                    continue
                votes[candidate.number] = (
                    votes.get(candidate.number, 0.0) + weight * candidate.confidence
                )
        else:
            stem = wagon_number.resolved_number(observation.subject.claimed_number)
            if stem is not None and stem in validated:
                votes[stem] = (
                    votes.get(stem, 0.0)
                    + weight * observation.subject.identity_confidence
                )

    distinct_candidates = sorted(
        {
            candidate.number
            for item in scored
            for candidate in item.observation.subject.candidates
        }
    )
    anonymous_support = 0.0
    if len(distinct_candidates) == 1:
        anonymous_support = sum(
            item.factors.presence_weight
            for item in scored
            if item.observation.subject.anonymous
        )
        if anonymous_support > 0.0:
            number = distinct_candidates[0]
            votes[number] = (
                votes.get(number, 0.0)
                + ANONYMOUS_ELIMINATION_FACTOR * anonymous_support
            )

    ordered = sorted(votes.items(), key=lambda pair: (-pair[1], pair[0]))
    ordered = [(number, value) for number, value in ordered if value > 0.0]
    if not ordered:
        return IdentityResult(
            votes={},
            number=None,
            second_number=None,
            confidence=0.0,
            method="unknown",
            anonymous_support=anonymous_support,
            prior_mass=IDENTITY_PRIOR_MASS,
        )
    top_number, top_value = ordered[0]
    second_number = ordered[1][0] if len(ordered) > 1 else None
    second_value = ordered[1][1] if len(ordered) > 1 else 0.0
    confidence = top_value / (top_value + second_value + IDENTITY_PRIOR_MASS)
    return IdentityResult(
        votes={number: value for number, value in ordered},
        number=top_number,
        second_number=second_number,
        confidence=confidence,
        method=_identity_method(top_number, scored),
        anonymous_support=anonymous_support,
        prior_mass=IDENTITY_PRIOR_MASS,
    )


def top_candidate(observation: Observation) -> str | None:
    """Return the most likely claimed number, ignoring check digit validity.

    Used for contradiction detection, where an invalid reading is still a
    competing claim worth reporting.
    """
    candidates = observation.subject.candidates
    if candidates:
        best = sorted(candidates, key=lambda item: (-item.confidence, item.number))[0]
        return best.number
    return wagon_number.resolved_number(observation.subject.claimed_number)
