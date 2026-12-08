"""Tests for the Twin projection payload and its determinism."""

from __future__ import annotations

import hashlib
import json
import unittest
from pathlib import Path

import support
import twin_validator

from rail_core import state

CONTRACT_PATH = (
    Path(__file__).resolve().parents[3]
    / "contracts"
    / "rail"
    / "wagon-twin-1.0.schema.json"
)


def confirmed_assessment() -> state.Assessment:
    observations = [
        support.strong_identity(id_index=90, source_id="rfid-a", age_seconds=60.0),
        support.strong_identity(id_index=91, source_id="rfid-b", age_seconds=40.0),
        support.strong_identity(id_index=92, source_id="rfid-c", age_seconds=20.0),
    ]
    return state.assess_state(observations, support.NOW)


def conflict_assessment() -> state.Assessment:
    first = support.strong_identity(
        id_index=93, source_id="cv-a", source_type="cv", age_seconds=60.0,
        stem=support.VALID_STEM, number=support.VALID_NUMBER, station_code="ST-1",
    )
    second = support.strong_identity(
        id_index=94, source_id="cv-b", source_type="cv", age_seconds=0.0,
        stem=support.SECOND_STEM, number=support.SECOND_NUMBER, station_code="ST-1",
    )
    return state.assess_state([first, second], support.NOW)


class ProjectionStructureTests(unittest.TestCase):
    def test_confirmed_projection_matches_the_contract(self) -> None:
        assessment = confirmed_assessment()
        payload = state.build_projection(
            assessment,
            wagon_number=support.VALID_NUMBER,
            projection_version=3,
        )
        twin_validator.validate_projection(payload)
        self.assertEqual(payload["features"]["status"]["properties"]["value"], "CONFIRMED")
        self.assertEqual(payload["attributes"]["wagon_number"], support.VALID_NUMBER)
        self.assertEqual(
            set(payload["features"]),
            {"status", "position", "identity", "last_seen", "confidence", "conflicts"},
        )
        factors = payload["features"]["confidence"]["properties"]["factors"]
        self.assertIn("presence", factors)
        self.assertIn("identity", factors)
        self.assertGreater(factors["presence"]["probability"], 0.0)

    def test_unknown_projection_matches_the_contract(self) -> None:
        assessment = state.assess_state([], support.NOW)
        payload = state.build_projection(
            assessment,
            wagon_number=support.VALID_NUMBER,
            fallback_point=(43.2, 76.9),
        )
        twin_validator.validate_projection(payload)
        self.assertEqual(payload["features"]["status"]["properties"]["value"], "UNKNOWN")
        self.assertEqual(payload["features"]["conflicts"]["properties"]["value"], 0)

    def test_conflict_projection_lists_both_sources(self) -> None:
        assessment = conflict_assessment()
        payload = state.build_projection(
            assessment, wagon_number=support.VALID_NUMBER
        )
        twin_validator.validate_projection(payload)
        conflicts = payload["features"]["conflicts"]["properties"]
        self.assertEqual(conflicts["value"], 2)
        sources = {entry["source_id"] for entry in conflicts["open"]}
        self.assertEqual(sources, {"cv-a", "cv-b"})

    def test_projection_without_position_needs_a_fallback(self) -> None:
        assessment = state.assess_state([], support.NOW)
        with self.assertRaises(ValueError):
            state.build_projection(assessment, wagon_number=support.VALID_NUMBER)

    def test_wagon_number_needs_a_valid_control_digit(self) -> None:
        assessment = confirmed_assessment()
        with self.assertRaises(ValueError):
            state.build_projection(assessment, wagon_number=support.INVALID_NUMBER)
        with self.assertRaises(ValueError):
            state.build_projection(assessment, wagon_number=support.VALID_STEM)

    def test_real_jsonschema_accepts_the_payload_when_installed(self) -> None:
        try:
            import jsonschema
        except ImportError:
            self.skipTest("jsonschema is not installed")
        if not CONTRACT_PATH.exists():
            self.skipTest(f"contract not found at {CONTRACT_PATH}")
        schema = json.loads(CONTRACT_PATH.read_text(encoding="utf-8"))
        payload = state.build_projection(
            confirmed_assessment(), wagon_number=support.VALID_NUMBER
        )
        jsonschema.Draft202012Validator(schema).validate(payload)


class DeterminismTests(unittest.TestCase):
    def test_recomputing_produces_byte_identical_output(self) -> None:
        observations = [
            support.strong_identity(id_index=95, source_id="rfid-a", age_seconds=60.0),
            support.strong_identity(id_index=96, source_id="rfid-b", age_seconds=40.0),
            support.strong_identity(id_index=97, source_id="rfid-c", age_seconds=20.0),
        ]
        first_assessment = state.assess_state(observations, support.NOW)
        second_assessment = state.assess_state(list(reversed(observations)), support.NOW)
        first = state.build_projection(
            first_assessment, wagon_number=support.VALID_NUMBER
        )
        second = state.build_projection(
            second_assessment, wagon_number=support.VALID_NUMBER
        )
        encoded_first = json.dumps(
            first, sort_keys=True, separators=(",", ":")
        ).encode("utf-8")
        encoded_second = json.dumps(
            second, sort_keys=True, separators=(",", ":")
        ).encode("utf-8")
        self.assertEqual(first, second)
        self.assertEqual(encoded_first, encoded_second)
        self.assertEqual(
            hashlib.sha256(encoded_first).hexdigest(),
            hashlib.sha256(encoded_second).hexdigest(),
        )


if __name__ == "__main__":
    unittest.main()
