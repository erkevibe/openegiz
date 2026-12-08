"""Explainability breakdown for rail-core confidence values.

The projection exposes the multipliers that produced the score inside
``features.confidence.properties.factors``. The contract keeps that object open,
so the breakdown can be detailed without inventing twin features.

The output is deterministic for a fixed ``now`` and a fixed observation set:
observations are emitted in chronological order and every mapping is built in
sorted order.
"""

from __future__ import annotations

import math
from datetime import datetime, timezone
from typing import Any, Sequence

from . import fusion

DIGITS: int = 6


def _round(value: float) -> float:
    number = float(value)
    if math.isnan(number) or math.isinf(number):
        return 0.0
    return round(number, DIGITS)


def _iso(moment: datetime) -> str:
    return (
        moment.astimezone(timezone.utc)
        .isoformat(timespec="milliseconds")
        .replace("+00:00", "Z")
    )


def _observation_factor(item: fusion.ScoredObservation) -> dict[str, Any]:
    observation = item.observation
    factors = item.factors
    return {
        "event_id": observation.event_id,
        "source_id": observation.source.id,
        "source_type": observation.source.type,
        "observed_at": _iso(observation.observed_at),
        "age_seconds": _round(item.age_seconds),
        "in_presence_window": item.in_presence_window,
        "reliability": _round(factors.reliability),
        "freshness": _round(factors.freshness),
        "consistency": _round(factors.consistency),
        "identity_confidence": _round(factors.identity_confidence),
        "presence_log_odds": _round(fusion.log_odds(factors.presence_weight)),
        "presence_weight": _round(factors.presence_weight),
        "identity_weight": _round(factors.identity_weight),
        "top_candidate": fusion.top_candidate(observation),
    }


def factor_breakdown(
    scored: Sequence[fusion.ScoredObservation],
    presence: fusion.PresenceResult,
    identity: fusion.IdentityResult,
    conflicts: Sequence[Any],
    status: str,
    now: datetime,
) -> dict[str, Any]:
    """Return the factor breakdown for one projected state.

    ``conflicts`` is a sequence of objects with ``source_id``, ``claim``,
    ``observed_at`` and ``reason`` attributes. It is intentionally duck typed so
    this module does not import :mod:`rail_core.state`.
    """
    observations = [
        _observation_factor(item)
        for item in sorted(
            scored,
            key=lambda entry: (entry.observation.observed_at, entry.observation.event_id),
        )
    ]
    conflict_records = [
        {
            "source_id": conflict.source_id,
            "claim": conflict.claim,
            "observed_at": _iso(conflict.observed_at),
            "reason": conflict.reason,
        }
        for conflict in conflicts
    ]
    combined = presence.probability * identity.confidence
    return {
        "model_version": fusion.MODEL_VERSION,
        "status": status,
        "now": _iso(now),
        "observations": observations,
        "presence": {
            "window_seconds": fusion.PRESENCE_WINDOW_SECONDS,
            "observation_count": presence.observation_count,
            "raw_log_odds": _round(presence.raw_log_odds),
            "log_odds": _round(presence.log_odds),
            "probability": _round(presence.probability),
        },
        "identity": {
            "prior_mass": identity.prior_mass,
            "votes": {
                number: _round(value)
                for number, value in sorted(identity.votes.items())
            },
            "top": identity.number,
            "second": identity.second_number,
            "confidence": _round(identity.confidence),
            "method": identity.method,
            "anonymous_support": _round(identity.anonymous_support),
        },
        "conflicts": {
            "count": len(conflict_records),
            "records": conflict_records,
        },
        "combined_confidence": _round(combined),
    }
