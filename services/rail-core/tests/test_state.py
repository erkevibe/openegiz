"""Tests for twin status projection and conflict detection."""

from __future__ import annotations

import unittest

import support

from rail_core import state, wagon_number


class StatusProjectionTests(unittest.TestCase):
    def test_three_strong_reads_confirm_the_wagon(self) -> None:
        observations = [
            support.strong_identity(
                id_index=50, source_id="rfid-a", age_seconds=60.0
            ),
            support.strong_identity(
                id_index=51, source_id="rfid-b", age_seconds=40.0
            ),
            support.strong_identity(
                id_index=52, source_id="rfid-c", age_seconds=20.0
            ),
        ]
        assessment = state.assess_state(observations, support.NOW)
        self.assertEqual(assessment.status, state.STATUS_CONFIRMED)
        self.assertEqual(assessment.identity.number, support.VALID_STEM)
        self.assertGreaterEqual(assessment.identity.confidence, 0.9)

    def test_a_single_strong_read_is_only_observed(self) -> None:
        observation = support.strong_identity(
            id_index=53, source_id="rfid-a", age_seconds=10.0
        )
        assessment = state.assess_state([observation], support.NOW)
        self.assertEqual(assessment.status, state.STATUS_OBSERVED)
        self.assertLess(assessment.identity.confidence, 0.9)

    def test_single_weak_anonymous_observation_cannot_confirm(self) -> None:
        observation = support.make_observation(
            id_index=54, anonymous=True, identity_confidence=0.0, reliability=0.9
        )
        assessment = state.assess_state([observation], support.NOW)
        self.assertNotEqual(assessment.status, state.STATUS_CONFIRMED)
        self.assertEqual(assessment.status, state.STATUS_UNKNOWN)
        self.assertEqual(assessment.identity.confidence, 0.0)
        self.assertGreater(assessment.presence.probability, 0.8)

    def test_wagon_without_observation_for_25_hours_is_stale(self) -> None:
        observation = support.strong_identity(
            id_index=55, source_id="rfid-a", age_seconds=90000.0
        )
        assessment = state.assess_state([observation], support.NOW)
        self.assertEqual(assessment.status, state.STATUS_STALE)
        self.assertNotEqual(assessment.status, state.STATUS_OBSERVED)

    def test_empty_observation_set_is_unknown(self) -> None:
        assessment = state.assess_state([], support.NOW)
        self.assertEqual(assessment.status, state.STATUS_UNKNOWN)
        self.assertEqual(assessment.presence.observation_count, 0)


class ConflictTests(unittest.TestCase):
    def test_two_sources_at_one_site_with_different_numbers_conflict(self) -> None:
        first = support.strong_identity(
            id_index=60,
            source_id="cv-a",
            source_type="cv",
            age_seconds=60.0,
            stem=support.VALID_STEM,
            number=support.VALID_NUMBER,
            station_code="ST-1",
        )
        second = support.strong_identity(
            id_index=61,
            source_id="cv-b",
            source_type="cv",
            age_seconds=0.0,
            stem=support.SECOND_STEM,
            number=support.SECOND_NUMBER,
            station_code="ST-1",
        )
        assessment = state.assess_state([first, second], support.NOW)
        self.assertEqual(assessment.status, state.STATUS_CONFLICT)
        listed = {
            (conflict.source_id, conflict.claim) for conflict in assessment.conflicts
        }
        self.assertIn(("cv-a", support.VALID_STEM), listed)
        self.assertIn(("cv-b", support.SECOND_STEM), listed)
        self.assertEqual(len(assessment.conflicts), 2)

    def test_identity_collapse_is_a_conflict(self) -> None:
        strong = support.strong_identity(
            id_index=70, source_id="rfid-a", age_seconds=7200.0,
            stem=support.VALID_STEM, number=support.VALID_NUMBER,
        )
        weak = [
            support.make_observation(
                id_index=71 + index,
                source_id=f"cv-weak-{index}",
                source_type="cv",
                reliability=0.9,
                age_seconds=200.0 - index * 100.0,
                claimed_number=(
                    support.SECOND_NUMBER if index % 2 == 0 else support.THIRD_NUMBER
                ),
                check_digit_valid=True,
                candidates=[
                    {
                        "number": (
                            support.SECOND_STEM if index % 2 == 0 else support.THIRD_STEM
                        ),
                        "confidence": 0.5,
                    }
                ],
                identity_confidence=0.9,
                lat=43.2 + 0.2 * (index + 1),
                lon=76.9,
                track_id=None,
                chainage_m=None,
            )
            for index in range(2)
        ]
        assessment = state.assess_state([strong] + weak, support.NOW)
        self.assertEqual(assessment.status, state.STATUS_CONFLICT)
        self.assertTrue(assessment.conflicts)
        self.assertTrue(
            all(conflict.reason == "identity_collapse" for conflict in assessment.conflicts)
        )

    def test_anonymous_reads_do_not_trigger_an_identity_collapse(self) -> None:
        strong = support.strong_identity(
            id_index=72, source_id="rfid-a", age_seconds=7200.0
        )
        anonymous = support.make_observation(
            id_index=73,
            source_id="scale-a",
            source_type="weight",
            reliability=0.9,
            age_seconds=100.0,
            anonymous=True,
            lat=43.6,
            lon=76.9,
            track_id=None,
            chainage_m=None,
        )
        assessment = state.assess_state([strong, anonymous], support.NOW)
        self.assertFalse(
            any(conflict.reason == "identity_collapse"
                for conflict in assessment.conflicts)
        )

    def test_invalid_check_digit_never_becomes_the_resolved_number(self) -> None:
        observation = support.make_observation(
            id_index=80,
            claimed_number=support.INVALID_NUMBER,
            check_digit_valid=False,
            candidates=[{"number": support.VALID_STEM, "confidence": 0.6}],
            identity_confidence=0.6,
        )
        self.assertIsNone(wagon_number.resolved_number(support.INVALID_NUMBER))
        assessment = state.assess_state([observation], support.NOW)
        self.assertIsNone(assessment.identity.number)
        self.assertNotEqual(assessment.status, state.STATUS_CONFIRMED)

    def test_naive_now_is_rejected(self) -> None:
        with self.assertRaises(ValueError):
            state.assess_state([], support.NOW.replace(tzinfo=None))


if __name__ == "__main__":
    unittest.main()
