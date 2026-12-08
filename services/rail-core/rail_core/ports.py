"""Ports of the rail ingestion pipeline.

These are the only seams between the deterministic core and the outside world:
an append-only observation store, a projection publisher and a clock. The
definitions are structural (``typing.Protocol``), so an adapter does not have to
inherit from anything and this module never imports psycopg, paho or urllib.
"""

from __future__ import annotations

from contextlib import AbstractContextManager
from datetime import datetime
from typing import Any, Mapping, Protocol, Sequence

from .observation import Observation


class ObservationStore(Protocol):
    """Append-only storage of observations and their identity links.

    Implementations must be idempotent on ``dedup_key``: a repeated key is not
    an error, it is a duplicate delivery. ``record`` returns the stored event
    identifier, or ``None`` when the key already existed.

    ``record`` and ``link`` must be called inside ``transaction``: an
    observation without its links is invisible to every wagon window, and a
    redelivery would report it as a duplicate and never repair the links.
    """

    def transaction(self) -> AbstractContextManager[None]:
        """Open a transaction covering the following ``record`` and ``link`` calls."""

    def record(
        self,
        observation: Observation,
        dedup_key: str,
        payload: Mapping[str, Any],
    ) -> str | None:
        """Store one observation and return its event id, or ``None``."""

    def link(
        self,
        observation_id: str,
        wagon_number: str,
        link_kind: str,
        confidence: float | None,
    ) -> None:
        """Append one identity link between an observation and a wagon."""

    def recent_wagon_observations(
        self,
        wagon_number: str,
        since: datetime,
    ) -> Sequence[Mapping[str, Any]]:
        """Return raw observation payloads of one wagon observed at or after ``since``."""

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
        """Close the open interval of a wagon and append the new state."""


class ProjectionPublisher(Protocol):
    """Transport that writes a derived wagon projection to its Twin."""

    def publish(self, wagon_number: str, projection: Mapping[str, Any]) -> None:
        """Publish the projection for one eight-digit wagon number."""


class Clock(Protocol):
    """Source of the current instant for state assessment."""

    def now(self) -> datetime:
        """Return a timezone-aware instant."""
