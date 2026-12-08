"""Tests for loading and validating canonical observations."""

from __future__ import annotations

import unittest

import support

from rail_core.observation import ObservationError, load_observation


class ObservationLoadingTests(unittest.TestCase):
    def test_loads_a_complete_observation(self) -> None:
        observation = support.make_observation(
            claimed_number=support.VALID_NUMBER,
            check_digit_valid=True,
            candidates=[{"number": support.VALID_STEM, "confidence": 0.91}],
            identity_confidence=0.91,
            station_code="ST-1",
            speed_kmh=42.0,
            direction="forward",
        )
        self.assertEqual(observation.event_id, support.event_id(1))
        self.assertEqual(observation.source.id, "cam-test-01")
        self.assertEqual(observation.subject.claimed_number, support.VALID_NUMBER)
        self.assertEqual(observation.subject.candidates[0].number, support.VALID_STEM)
        self.assertEqual(observation.kinematics.speed_kmh, 42.0)
        self.assertEqual(observation.location.station_code, "ST-1")

    def test_unknown_evidence_attributes_are_kept(self) -> None:
        observation = support.make_observation(
            attributes={"custom_key": {"nested": [1, 2, 3]}, "score": 0.77}
        )
        self.assertEqual(observation.evidence_attributes["custom_key"], {"nested": [1, 2, 3]})
        self.assertEqual(observation.evidence_attributes["score"], 0.77)

    def test_missing_required_key_is_rejected(self) -> None:
        payload = support.raw_observation()
        del payload["provenance"]
        with self.assertRaises(ObservationError):
            load_observation(payload)

    def test_unknown_top_level_key_is_rejected(self) -> None:
        payload = support.raw_observation()
        payload["unexpected"] = True
        with self.assertRaises(ObservationError):
            load_observation(payload)

    def test_invalid_enum_is_rejected(self) -> None:
        payload = support.raw_observation()
        payload["source"]["type"] = "camera"
        with self.assertRaises(ObservationError):
            load_observation(payload)
        payload = support.raw_observation()
        payload["location"]["zone"] = "orbit"
        with self.assertRaises(ObservationError):
            load_observation(payload)

    def test_naive_timestamp_is_rejected(self) -> None:
        payload = support.raw_observation()
        payload["observed_at"] = "2026-12-09T12:00:00"
        with self.assertRaises(ObservationError):
            load_observation(payload)

    def test_out_of_range_values_are_rejected(self) -> None:
        payload = support.raw_observation()
        payload["source"]["reliability"] = 1.5
        with self.assertRaises(ObservationError):
            load_observation(payload)
        payload = support.raw_observation()
        payload["subject"]["candidates"] = [{"number": "123456", "confidence": 0.5}]
        with self.assertRaises(ObservationError):
            load_observation(payload)
        payload = support.raw_observation()
        payload["subject"]["identity_confidence"] = -0.1
        with self.assertRaises(ObservationError):
            load_observation(payload)


if __name__ == "__main__":
    unittest.main()
