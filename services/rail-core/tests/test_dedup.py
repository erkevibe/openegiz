"""Tests for observation deduplication."""

from __future__ import annotations

import unittest

import support

from rail_core.dedup import WindowedDeduplicator, dedup_key, unique_observations


class DedupKeyTests(unittest.TestCase):
    def test_sequence_key_includes_the_detection_instant(self) -> None:
        first = support.make_observation(id_index=1, sequence=7)
        second = support.make_observation(id_index=2, sequence=7)
        self.assertEqual(
            dedup_key(first), "source:cam-test-01:7:2026-12-09T12:00:00+00:00"
        )
        self.assertEqual(dedup_key(second), dedup_key(first))

    def test_restarted_sequence_is_not_a_duplicate(self) -> None:
        first = support.make_observation(id_index=5, sequence=1)
        later = support.make_observation(id_index=6, sequence=1, age_seconds=3600)
        self.assertNotEqual(dedup_key(first), dedup_key(later))

    def test_event_id_is_the_fallback(self) -> None:
        observation = support.make_observation(id_index=3)
        self.assertEqual(dedup_key(observation), f"event:{support.event_id(3)}")


class WindowedDeduplicatorTests(unittest.TestCase):
    def test_duplicate_is_dropped_once_and_only_once(self) -> None:
        observation = support.make_observation(id_index=4)
        deduplicator = WindowedDeduplicator(window_seconds=3600)
        self.assertTrue(deduplicator.accept_observation(observation, 1000.0))
        self.assertFalse(deduplicator.accept_observation(observation, 1001.0))
        self.assertFalse(deduplicator.accept_observation(observation, 1002.0))
        self.assertTrue(deduplicator.accept("event:other", 1003.0))

    def test_window_expiry_allows_a_late_redelivery(self) -> None:
        deduplicator = WindowedDeduplicator(window_seconds=60)
        self.assertTrue(deduplicator.accept("event:a", 100.0))
        self.assertFalse(deduplicator.accept("event:a", 159.0))
        self.assertTrue(deduplicator.accept("event:a", 161.0))

    def test_invalid_window_is_rejected(self) -> None:
        with self.assertRaises(ValueError):
            WindowedDeduplicator(window_seconds=0)


class UniqueObservationTests(unittest.TestCase):
    def test_duplicate_event_is_dropped_once(self) -> None:
        first = support.make_observation(id_index=5)
        duplicate = support.make_observation(id_index=5)
        distinct = support.make_observation(id_index=6)
        kept, dropped = unique_observations([first, duplicate, distinct])
        self.assertEqual(dropped, 1)
        self.assertEqual(len(kept), 2)
        self.assertEqual({item.event_id for item in kept},
                         {support.event_id(5), support.event_id(6)})

    def test_sequence_duplicate_with_a_new_event_id_is_dropped(self) -> None:
        first = support.make_observation(id_index=7, sequence=11)
        second = support.make_observation(id_index=8, sequence=11)
        kept, dropped = unique_observations([first, second])
        self.assertEqual(dropped, 1)
        self.assertEqual(len(kept), 1)
        self.assertEqual(kept[0].event_id, support.event_id(7))


if __name__ == "__main__":
    unittest.main()
