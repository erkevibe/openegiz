"""Tests for the ingestion pipeline orchestration.

The pipeline is exercised with in-memory fakes of both ports and a fixed clock,
so every expectation is about orchestration, not about psycopg or paho.
"""

from __future__ import annotations

import unittest
from contextlib import nullcontext
from datetime import datetime
from typing import Any, Mapping, Sequence

import support

from rail_core.pipeline import ObservationPipeline

HOUR_SECONDS = 3600.0


class FakeClock:
    """Clock that always returns the instant the test chose."""

    def __init__(self, now: datetime) -> None:
        self._now = now

    def now(self) -> datetime:
        return self._now


def _observed_at(payload: Mapping[str, Any]) -> datetime:
    text = payload["observed_at"]
    return datetime.fromisoformat(text.replace("Z", "+00:00"))


class FakeObservationStore:
    """Append-only rows and links with the same idempotency as the real store."""

    def __init__(self) -> None:
        self.rows: dict[str, tuple[str, Mapping[str, Any]]] = {}
        self.links: list[tuple[str, str, str, float | None]] = []
        self.states: list[dict[str, Any]] = []

    def transaction(self) -> Any:
        return nullcontext()

    def record(
        self,
        observation: Any,
        dedup_key: str,
        payload: Mapping[str, Any],
    ) -> str | None:
        if dedup_key in self.rows:
            return None
        self.rows[dedup_key] = (observation.event_id, dict(payload))
        return observation.event_id

    def link(
        self,
        observation_id: str,
        wagon_number: str,
        link_kind: str,
        confidence: float | None,
    ) -> None:
        self.links.append((observation_id, wagon_number, link_kind, confidence))

    def recent_wagon_observations(
        self,
        wagon_number: str,
        since: datetime,
    ) -> Sequence[Mapping[str, Any]]:
        linked = {
            observation_id
            for observation_id, number, kind, _ in self.links
            if number == wagon_number and kind in ("identified", "anonymous")
        }
        payloads = [
            payload
            for observation_id, payload in self.rows.values()
            if observation_id in linked and _observed_at(payload) >= since
        ]
        return sorted(payloads, key=lambda item: (item["observed_at"], item["event_id"]))

    def append_state(self, **kwargs: Any) -> None:
        self.states.append(kwargs)

    def linked_wagons(self, observation_id: str) -> list[str]:
        return [
            number
            for observation_id_, number, _kind, _confidence in self.links
            if observation_id_ == observation_id
        ]


class FakePublisher:
    """Collects projections instead of publishing them."""

    def __init__(self) -> None:
        self.published: list[tuple[str, Mapping[str, Any]]] = []

    def publish(self, wagon_number: str, projection: Mapping[str, Any]) -> None:
        self.published.append((wagon_number, projection))


class PipelineTestCase(unittest.TestCase):
    def build(self) -> tuple[ObservationPipeline, FakeObservationStore, FakePublisher]:
        store = FakeObservationStore()
        publisher = FakePublisher()
        pipeline = ObservationPipeline(store, publisher, FakeClock(support.NOW))
        return pipeline, store, publisher

    def strong_observation(
        self,
        id_index: int,
        *,
        age_seconds: float,
        source_id: str = "rfid-test-01",
    ) -> dict[str, Any]:
        return support.raw_observation(
            id_index=id_index,
            source_id=source_id,
            source_type="rfid",
            age_seconds=age_seconds,
            claimed_number=support.VALID_NUMBER,
            check_digit_valid=True,
            candidates=[{"number": support.VALID_STEM, "confidence": 0.99}],
            identity_confidence=0.99,
        )


class CleanObservationTests(PipelineTestCase):
    def test_clean_observation_creates_a_projection(self) -> None:
        pipeline, store, publisher = self.build()
        raw = self.strong_observation(11, age_seconds=2.0)

        result = pipeline.handle_observation(raw, support.NOW)

        self.assertEqual(result.outcome, "accepted")
        self.assertTrue(result.stored)
        self.assertTrue(result.published)
        self.assertEqual(result.wagon_numbers, (support.VALID_NUMBER,))
        self.assertEqual(len(store.rows), 1)
        self.assertIn(support.VALID_NUMBER, store.linked_wagons(result.event_id))
        self.assertEqual(len(publisher.published), 1)
        wagon_number, projection = publisher.published[0]
        self.assertEqual(wagon_number, support.VALID_NUMBER)
        self.assertEqual(
            set(projection["features"]),
            {"status", "position", "identity", "last_seen", "confidence", "conflicts"},
        )
        self.assertEqual(
            projection["features"]["status"]["properties"]["value"], "OBSERVED"
        )

    def test_projection_carries_the_resolved_eight_digit_number(self) -> None:
        pipeline, _store, publisher = self.build()
        raw = self.strong_observation(12, age_seconds=1.0)

        pipeline.handle_observation(raw, support.NOW)

        _wagon_number, projection = publisher.published[0]
        self.assertEqual(projection["attributes"]["wagon_number"], support.VALID_NUMBER)
        self.assertEqual(projection["attributes"]["projection_version"], 1)


class DuplicateDeliveryTests(PipelineTestCase):
    def test_duplicate_dedup_key_is_reported_and_publishes_nothing(self) -> None:
        pipeline, store, publisher = self.build()
        raw = self.strong_observation(21, age_seconds=1.0)
        pipeline.handle_observation(raw, support.NOW)

        result = pipeline.handle_observation(raw, support.NOW)

        self.assertEqual(result.outcome, "duplicate")
        self.assertFalse(result.stored)
        self.assertFalse(result.published)
        self.assertEqual(result.wagon_numbers, ())
        self.assertEqual(len(store.rows), 1)
        self.assertEqual(len(publisher.published), 1)


class InvalidIdentityTests(PipelineTestCase):
    def test_invalid_control_digit_is_stored_without_a_projection(self) -> None:
        pipeline, store, publisher = self.build()
        raw = support.raw_observation(
            id_index=31,
            source_id="cv-test-01",
            claimed_number=support.INVALID_NUMBER,
            check_digit_valid=False,
            identity_confidence=0.7,
        )

        result = pipeline.handle_observation(raw, support.NOW)

        self.assertEqual(result.outcome, "accepted")
        self.assertTrue(result.stored)
        self.assertFalse(result.published)
        self.assertEqual(result.wagon_numbers, ())
        self.assertEqual(len(store.rows), 1)
        self.assertEqual(store.links, [])
        self.assertEqual(publisher.published, [])


class PublishThrottleTests(PipelineTestCase):
    def test_two_rapid_observations_publish_once_and_a_status_change_publishes(
        self,
    ) -> None:
        pipeline, store, publisher = self.build()
        first = self.strong_observation(41, age_seconds=1.0)
        second = self.strong_observation(42, age_seconds=0.5)
        third = self.strong_observation(43, age_seconds=0.2)

        results = [
            pipeline.handle_observation(raw, support.NOW)
            for raw in (first, second, third)
        ]

        self.assertEqual(
            [item.outcome for item in results], ["accepted"] * 3
        )
        self.assertTrue(all(item.stored for item in results))
        self.assertEqual(len(store.rows), 3)
        self.assertEqual([item.published for item in results], [True, False, True])
        self.assertEqual(len(publisher.published), 2)
        statuses = [
            projection["features"]["status"]["properties"]["value"]
            for _wagon_number, projection in publisher.published
        ]
        self.assertEqual(statuses, ["OBSERVED", "CONFIRMED"])


class StaleIngestTests(PipelineTestCase):
    def test_thirty_hour_old_observation_is_stored_and_not_projected(self) -> None:
        pipeline, store, publisher = self.build()
        raw = self.strong_observation(51, age_seconds=30.0 * HOUR_SECONDS)

        result = pipeline.handle_observation(raw, support.NOW)

        self.assertEqual(result.outcome, "stale_ingest")
        self.assertTrue(result.stored)
        self.assertFalse(result.published)
        self.assertEqual(result.wagon_numbers, ())
        self.assertEqual(len(store.rows), 1)
        self.assertEqual(store.linked_wagons(result.event_id), [support.VALID_NUMBER])
        self.assertEqual(publisher.published, [])


if __name__ == "__main__":
    unittest.main()
