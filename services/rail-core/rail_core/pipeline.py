"""Deterministic ingestion pipeline: observation to derived Twin projection.

The pipeline is a fixed sequence of named steps and holds no I/O code of its
own. Every dependency (store, publisher, clock) is injected, ``received_at`` is
an argument and nothing here reads the wall clock, so the same inputs produce
the same projections.

Order of steps for one delivered message:

1. load and validate the raw payload with :func:`rail_core.observation.load_observation`;
2. derive the deduplication key with :func:`rail_core.dedup.dedup_key`;
3. store the observation (the store is idempotent on that key);
4. resolve claimed and candidate numbers into eight-digit wagon numbers;
5. append identity links for the resolved numbers;
6. take the claimed wagon as the affected wagon;
7. load that wagon's observations of the last 24 h from the store;
8. assess the state with :func:`rail_core.state.assess_state`;
9. build the Twin projection and publish it when the throttle allows.

A delivery older than 26 h relative to ``received_at`` is stored and linked like
any other, but its outcome is ``stale_ingest`` and it never triggers a
projection: the 24 h presence window would ignore it anyway.

Candidate numbers are recorded as ``identified`` links because a candidate is a
claim by the detection; only the number the source actually claimed may open a
projection. An observation whose claim fails the OSJD control digit therefore
resolves no wagon, even when it still carries candidate stems that help a later
observation.

The publish throttle is process-local memory (see :class:`ObservationPipeline`),
not part of the observation log, and is rebuilt empty on restart.
"""

from __future__ import annotations

from dataclasses import dataclass, replace
from datetime import datetime, timedelta
from typing import Any, Mapping

from . import dedup, state
from . import wagon_number as wagon_numbers
from .fusion import MODEL_VERSION, PRESENCE_WINDOW_SECONDS
from .observation import Observation, ObservationError, load_observation
from .ports import Clock, ObservationStore, ProjectionPublisher

OUTCOME_ACCEPTED = "accepted"
OUTCOME_DUPLICATE = "duplicate"
OUTCOME_INVALID = "invalid"
OUTCOME_STALE = "stale_ingest"

STALE_INGEST_AFTER = timedelta(hours=26)
PUBLISH_INTERVAL = timedelta(seconds=2)

LINK_IDENTIFIED = "identified"


@dataclass(frozen=True)
class HandleResult:
    """What the pipeline did with one delivered observation.

    ``wagon_numbers`` lists the wagons whose projection was attempted, which is
    the validated claim of the observation; it is empty for invalid, duplicate
    and stale deliveries, and for a claim that resolves no wagon.
    """

    outcome: str
    event_id: str | None
    wagon_numbers: tuple[str, ...]
    stored: bool
    published: bool
    detail: str | None = None


@dataclass(frozen=True)
class Link:
    """One identity link to append for an observation."""

    wagon_number: str
    kind: str
    confidence: float | None


@dataclass(frozen=True)
class Identity:
    """The eight-digit wagon number a single observation claims."""

    wagon_number: str
    confidence: float


def _full_number(stem: str) -> str:
    """Return the eight-digit wagon number for a seven-digit stem."""
    return stem + str(wagon_numbers.check_digit(stem))


def _identity(observation: Observation) -> Identity | None:
    """Resolve the claimed number of one observation, or ``None``."""
    stem = wagon_numbers.resolved_number(observation.subject.claimed_number)
    if stem is None:
        return None
    confidence = observation.subject.identity_confidence
    for candidate in observation.subject.candidates:
        if wagon_numbers.resolved_number(candidate.number) == stem:
            confidence = max(confidence, candidate.confidence)
    return Identity(_full_number(stem), min(max(confidence, 0.0), 1.0))


def _links(observation: Observation, identity: Identity | None) -> tuple[Link, ...]:
    """Return the identity links to append for one observation.

    The claimed number comes first with the observation's identity confidence.
    Candidate stems follow with their own confidence, so a misread still reaches
    the 24 h window of the wagon it points at instead of being discarded.
    """
    links: list[Link] = []
    seen: set[str] = set()
    if identity is not None:
        links.append(Link(identity.wagon_number, LINK_IDENTIFIED, identity.confidence))
        seen.add(identity.wagon_number)
    for candidate in observation.subject.candidates:
        stem = wagon_numbers.resolved_number(candidate.number)
        if stem is None:
            continue
        number = _full_number(stem)
        if number in seen:
            continue
        links.append(Link(number, LINK_IDENTIFIED, candidate.confidence))
        seen.add(number)
    return tuple(links)


class ObservationPipeline:
    """Ingestion orchestration with injected store, publisher and clock.

    ``_last_publish`` and ``_projection_version`` are process-local caches. They
    are not durable: a restart forgets which wagon was published when (so one
    extra publish may happen) and starts projection versions again from 1 (so a
    Twin written before the restart carries a higher version than a rebuilt
    one). The observation log stays the source of truth; only the throttle and
    the display version are lost.
    """

    def __init__(
        self,
        store: ObservationStore,
        publisher: ProjectionPublisher,
        clock: Clock,
        *,
        policy_id: str = "rail:basic_policy",
        projection_source: str = MODEL_VERSION,
    ) -> None:
        self._store = store
        self._publisher = publisher
        self._clock = clock
        self._policy_id = policy_id
        self._projection_source = projection_source
        self._last_publish: dict[str, tuple[str, datetime]] = {}
        self._projection_version: dict[str, int] = {}

    def handle_observation(
        self,
        raw: Mapping[str, Any],
        received_at: datetime,
    ) -> HandleResult:
        """Ingest one raw observation delivered at ``received_at``."""
        if received_at.utcoffset() is None:
            raise ValueError("received_at must be timezone-aware")
        try:
            parsed = load_observation(raw)
        except ObservationError as exc:
            return HandleResult(OUTCOME_INVALID, None, (), False, False, str(exc))
        observation = replace(
            parsed,
            provenance=replace(parsed.provenance, received_at=received_at),
        )
        event_id, identity = self._store_observation(observation, raw)
        if event_id is None:
            return HandleResult(OUTCOME_DUPLICATE, None, (), False, False)
        if received_at - observation.observed_at > STALE_INGEST_AFTER:
            return HandleResult(OUTCOME_STALE, event_id, (), True, False)
        if identity is None:
            return HandleResult(OUTCOME_ACCEPTED, event_id, (), True, False)
        published = self._project(identity.wagon_number, observation)
        return HandleResult(
            OUTCOME_ACCEPTED,
            event_id,
            (identity.wagon_number,),
            True,
            published,
        )

    def _store_observation(
        self,
        observation: Observation,
        raw: Mapping[str, Any],
    ) -> tuple[str | None, Identity | None]:
        """Store the observation and its links atomically.

        The links live in the same transaction as the row, so a crash cannot
        leave an observation that a redelivery reports as a duplicate while its
        wagon window stays empty.
        """
        identity = _identity(observation)
        with self._store.transaction():
            event_id = self._store.record(observation, dedup.dedup_key(observation), raw)
            if event_id is None:
                return None, None
            for link in _links(observation, identity):
                self._store.link(event_id, link.wagon_number, link.kind, link.confidence)
        return event_id, identity

    def _project(self, wagon_number: str, observation: Observation) -> bool:
        """Assess, build and publish one wagon projection when throttling allows."""
        now = self._clock.now()
        since = now - timedelta(seconds=PRESENCE_WINDOW_SECONDS)
        payloads = self._store.recent_wagon_observations(wagon_number, since)
        recent = [
            item
            for item in (load_observation(payload) for payload in payloads)
            if item.event_id != observation.event_id
        ]
        recent.append(observation)
        assessment = state.assess_state(recent, now)
        if assessment.position_observation is None:
            return False
        if not self._may_publish(
            wagon_number, assessment.status, observation.observed_at
        ):
            return False
        projection = state.build_projection(
            assessment,
            wagon_number=wagon_number,
            policy_id=self._policy_id,
            projection_version=self._next_version(wagon_number),
            projection_source=self._projection_source,
        )
        self._publisher.publish(wagon_number, projection)
        self._record_state(wagon_number, projection, observation.observed_at)
        self._last_publish[wagon_number] = (assessment.status, observation.observed_at)
        return True

    def _record_state(
        self,
        wagon_number: str,
        projection: Mapping[str, Any],
        at: datetime,
    ) -> None:
        """Append the projected state to the movement timeline.

        The timeline is what Grafana reads and what a rebuild compares against.
        It is written only when the projection is actually published, so it
        reflects real transitions instead of every suppressed update.
        """
        features = projection.get("features", {})
        position = features.get("position", {}).get("properties", {}).get("value", {}) or {}
        identity = features.get("identity", {}).get("properties", {}).get("value", {}) or {}
        status = features.get("status", {}).get("properties", {}).get("value")
        confidence = features.get("confidence", {}).get("properties", {}).get("value")
        self._store.append_state(
            wagon_number=wagon_number,
            valid_from=at,
            status=str(status),
            track_id=position.get("track_id"),
            chainage_m=position.get("chainage_m"),
            lat=position.get("lat"),
            lon=position.get("lon"),
            confidence=float(confidence) if confidence is not None else None,
            method=identity.get("method"),
        )

    def _may_publish(
        self,
        wagon_number: str,
        status: str,
        observed_at: datetime,
    ) -> bool:
        """Apply the per-wagon publish throttle of 2 s of observation time.

        A status change always publishes. Otherwise a wagon is published at most
        once per two seconds of observation time; out-of-order older
        observations of the same status are dropped from the projection path.
        """
        last = self._last_publish.get(wagon_number)
        if last is None:
            return True
        last_status, last_seen_at = last
        if status != last_status:
            return True
        return observed_at - last_seen_at >= PUBLISH_INTERVAL

    def _next_version(self, wagon_number: str) -> int:
        """Return the next process-local projection version for a wagon."""
        version = self._projection_version.get(wagon_number, 0) + 1
        self._projection_version[wagon_number] = version
        return version
