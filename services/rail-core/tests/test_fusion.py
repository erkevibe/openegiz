"""Tests for presence and identity scoring."""

from __future__ import annotations

import math
import unittest

import support

from rail_core import fusion


class FreshnessTests(unittest.TestCase):
    def test_clock_skew_reduces_weight_with_an_exact_numeric_order(self) -> None:
        fresh = support.make_observation(
            id_index=10,
            reliability=0.9,
            claimed_number=support.VALID_NUMBER,
            check_digit_valid=True,
            candidates=[{"number": support.VALID_STEM, "confidence": 0.9}],
            identity_confidence=0.9,
            age_seconds=0.0,
        )
        skewed = support.make_observation(
            id_index=11,
            reliability=0.9,
            claimed_number=support.VALID_NUMBER,
            check_digit_valid=True,
            candidates=[{"number": support.VALID_STEM, "confidence": 0.9}],
            identity_confidence=0.9,
            age_seconds=3600.0,
        )
        fresh_score = fusion.score_observation(fresh, support.NOW)
        skewed_score = fusion.score_observation(skewed, support.NOW)
        expected_skewed = 0.9 * math.exp(-3600.0 / 21600.0)
        self.assertAlmostEqual(fresh_score.factors.presence_weight, 0.9, places=12)
        self.assertAlmostEqual(
            skewed_score.factors.presence_weight, expected_skewed, places=12
        )
        self.assertGreater(fresh_score.factors.presence_weight, 0.89)
        self.assertLess(skewed_score.factors.presence_weight, 0.80)
        self.assertGreater(
            fresh_score.factors.presence_weight,
            skewed_score.factors.presence_weight,
        )

    def test_freshness_is_clamped(self) -> None:
        self.assertEqual(fusion.freshness(-120.0), 1.0)
        self.assertEqual(fusion.freshness(0.0), 1.0)
        self.assertAlmostEqual(
            fusion.freshness(21600.0), math.exp(-1.0), places=12
        )
        self.assertEqual(fusion.freshness(10 ** 9), 0.0)


class PresenceTests(unittest.TestCase):
    def test_presence_is_clamped_to_six(self) -> None:
        observation = support.make_observation(id_index=20, reliability=1.0)
        scored = fusion.score_series([observation], support.NOW)
        presence = fusion.presence_score(scored)
        self.assertEqual(presence.log_odds, fusion.LOG_ODDS_LIMIT)
        self.assertAlmostEqual(
            presence.probability, fusion.sigmoid(fusion.LOG_ODDS_LIMIT), places=12
        )

    def test_anonymous_observation_raises_presence_but_not_identity(self) -> None:
        observation = support.make_observation(
            id_index=21, anonymous=True, identity_confidence=0.0, reliability=0.9
        )
        scored = fusion.score_series([observation], support.NOW)
        presence = fusion.presence_score(scored)
        identity = fusion.identity_votes(scored)
        self.assertGreater(presence.probability, 0.8)
        self.assertLess(presence.probability, 0.95)
        self.assertEqual(identity.confidence, 0.0)
        self.assertIsNone(identity.number)

    def test_observation_outside_the_window_adds_nothing(self) -> None:
        observation = support.make_observation(
            id_index=22, reliability=0.9, age_seconds=90000.0
        )
        scored = fusion.score_series([observation], support.NOW)
        presence = fusion.presence_score(scored)
        self.assertEqual(presence.observation_count, 0)
        self.assertEqual(presence.raw_log_odds, 0.0)
        self.assertEqual(presence.probability, 0.5)


class IdentityTests(unittest.TestCase):
    def test_a_single_read_cannot_reach_certainty(self) -> None:
        observation = support.make_observation(
            id_index=30,
            source_type="rfid",
            reliability=0.99,
            claimed_number=support.VALID_NUMBER,
            check_digit_valid=True,
            candidates=[{"number": support.VALID_STEM, "confidence": 0.99}],
            identity_confidence=0.99,
        )
        identity = fusion.identity_votes(fusion.score_series([observation], support.NOW))
        self.assertEqual(identity.number, support.VALID_STEM)
        self.assertGreater(identity.confidence, 0.70)
        self.assertLess(identity.confidence, 0.90)
        expected = (0.99 * 0.99 * 0.99) / ((0.99 * 0.99 * 0.99) + 0.25)
        self.assertAlmostEqual(identity.confidence, expected, places=12)

    def test_invalid_claim_alone_produces_no_identity(self) -> None:
        observation = support.make_observation(
            id_index=31,
            claimed_number=support.INVALID_NUMBER,
            check_digit_valid=False,
            candidates=[{"number": support.VALID_STEM, "confidence": 0.6}],
            identity_confidence=0.6,
        )
        identity = fusion.identity_votes(fusion.score_series([observation], support.NOW))
        self.assertIsNone(identity.number)
        self.assertEqual(identity.confidence, 0.0)

    def test_one_candidate_plus_anonymous_gets_half_weight_support(self) -> None:
        candidate_observation = support.make_observation(
            id_index=32,
            reliability=0.9,
            claimed_number=support.VALID_NUMBER,
            check_digit_valid=True,
            candidates=[{"number": support.VALID_STEM, "confidence": 0.6}],
            identity_confidence=0.6,
        )
        anonymous = support.make_observation(
            id_index=33, reliability=0.8, anonymous=True
        )
        scored = fusion.score_series([candidate_observation, anonymous], support.NOW)
        identity = fusion.identity_votes(scored)
        expected = 0.9 * 0.6 * 0.6 + 0.5 * 0.8
        self.assertAlmostEqual(identity.votes[support.VALID_STEM], expected, places=12)
        self.assertGreater(identity.anonymous_support, 0.0)

    def test_two_candidates_compete_through_the_prior_mass(self) -> None:
        first = support.strong_identity(
            id_index=34, source_id="rfid-a", age_seconds=0.0,
            stem=support.VALID_STEM, number=support.VALID_NUMBER,
        )
        second = support.strong_identity(
            id_index=35, source_id="rfid-b", age_seconds=0.0,
            stem=support.SECOND_STEM, number=support.SECOND_NUMBER,
        )
        identity = fusion.identity_votes(
            fusion.score_series([first, second], support.NOW)
        )
        self.assertIsNotNone(identity.second_number)
        self.assertLess(identity.confidence, 0.5)


class ConsistencyTests(unittest.TestCase):
    def test_positive_speed_without_location_is_inconsistent(self) -> None:
        observation = support.make_observation(
            id_index=40,
            speed_kmh=40.0,
            with_point=False,
            track_id=None,
            chainage_m=None,
        )
        self.assertEqual(fusion.consistency(observation, None), 0.0)
        score = fusion.score_observation(observation, support.NOW)
        self.assertEqual(score.factors.presence_weight, 0.0)

    def test_impossible_track_change_is_penalised(self) -> None:
        prior = support.make_observation(
            id_index=41, age_seconds=120.0, track_id="T-1", chainage_m=0.0
        )
        current = support.make_observation(
            id_index=42, age_seconds=0.0, track_id="T-2", chainage_m=50000.0
        )
        self.assertEqual(
            fusion.consistency(current, prior),
            fusion.TRACK_CONTRADICTION_CONSISTENCY,
        )

    def test_plausible_track_change_is_not_penalised(self) -> None:
        prior = support.make_observation(
            id_index=43, age_seconds=3600.0, track_id="T-1", chainage_m=0.0
        )
        current = support.make_observation(
            id_index=44, age_seconds=0.0, track_id="T-2", chainage_m=100.0
        )
        self.assertEqual(fusion.consistency(current, prior), 1.0)

    def test_normal_movement_on_one_track_is_consistent(self) -> None:
        prior = support.make_observation(
            id_index=45, age_seconds=120.0, track_id="T-1", chainage_m=1000.0
        )
        current = support.make_observation(
            id_index=46, age_seconds=0.0, track_id="T-1", chainage_m=1060.0
        )
        self.assertEqual(fusion.consistency(current, prior), 1.0)


if __name__ == "__main__":
    unittest.main()
