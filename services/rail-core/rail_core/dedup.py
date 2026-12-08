"""Deduplication of rail observations.

The canonical deduplication key combines the source, its sequence number and the
observation instant. Sequence numbers alone are not enough: a reader that
reboots or a simulator that restarts begins again at zero, and keying on
``(source, sequence)`` would silently discard the first detections of the new
session. Including ``observed_at`` keeps a true redelivery (same detection, same
time) a duplicate while a reused counter does not collide.

The windowed deduplicator is in-memory only: the store keeps the permanent
record, this module protects one analysis run from redelivery and replay noise.

All time arguments are explicit floats in epoch seconds. Nothing here reads a
clock.
"""

from __future__ import annotations

from datetime import timezone
from typing import Final, Iterable, Sequence

from .observation import Observation

DEFAULT_WINDOW_SECONDS: Final = 86400.0


def dedup_key(observation: Observation) -> str:
    """Return the deduplication key for one observation.

    A source that provides a sequence gets a key over the source, the sequence
    and the detection instant. Without a sequence, the producer's event id is
    the only identity available.
    """
    sequence = observation.source.sequence
    if sequence is not None:
        stamp = observation.observed_at.astimezone(timezone.utc).isoformat()
        return f"source:{observation.source.id}:{sequence}:{stamp}"
    return f"event:{observation.event_id}"


def unique_observations(
    observations: Iterable[Observation],
) -> tuple[list[Observation], int]:
    """Drop repeated observations, keeping the earliest of each key.

    Ordering is by ``(observed_at, event_id)`` so the result does not depend on
    delivery order. Returns the kept observations and the number dropped.
    """
    ordered: Sequence[Observation] = sorted(
        observations, key=lambda item: (item.observed_at, item.event_id)
    )
    seen: set[str] = set()
    kept: list[Observation] = []
    dropped = 0
    for observation in ordered:
        key = dedup_key(observation)
        if key in seen:
            dropped += 1
            continue
        seen.add(key)
        kept.append(observation)
    return kept, dropped


class WindowedDeduplicator:
    """In-memory duplicate window for one ingest stream.

    ``accept`` returns True the first time a key is seen inside the window and
    False for every repeat. Entries expire after ``window_seconds`` so the
    structure stays bounded; a redelivery older than the window is accepted
    again, which is the documented semantics of a windowed filter.
    """

    def __init__(self, window_seconds: float = DEFAULT_WINDOW_SECONDS) -> None:
        if window_seconds <= 0:
            raise ValueError("window_seconds must be positive")
        self.window_seconds = float(window_seconds)
        self._seen: dict[str, float] = {}

    def accept(self, key: str, at: float) -> bool:
        """Record ``key`` at time ``at`` and report whether it is new."""
        self._purge(at)
        if key in self._seen:
            return False
        self._seen[key] = float(at)
        return True

    def accept_observation(self, observation: Observation, at: float) -> bool:
        """Convenience wrapper around :func:`dedup_key`."""
        return self.accept(dedup_key(observation), at)

    def _purge(self, at: float) -> None:
        expiry = float(at) - self.window_seconds
        expired = [key for key, seen_at in self._seen.items() if seen_at < expiry]
        for key in expired:
            del self._seen[key]

    def __len__(self) -> int:
        return len(self._seen)
