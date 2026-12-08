"""Tests for the OSJD check digit and OCR claim normalisation."""

from __future__ import annotations

import unittest

import support  # noqa: F401  (inserts the package root on sys.path)

from rail_core import wagon_number


class CheckDigitTests(unittest.TestCase):
    def test_matches_the_documented_example(self) -> None:
        self.assertEqual(wagon_number.check_digit("1234567"), 4)
        self.assertTrue(wagon_number.is_valid("12345674"))

    def test_rejects_a_wrong_check_digit(self) -> None:
        self.assertFalse(wagon_number.is_valid("12345670"))
        self.assertFalse(wagon_number.is_valid("1234567"))
        self.assertFalse(wagon_number.is_valid("123456741"))
        self.assertFalse(wagon_number.is_valid("1234567x"))
        self.assertFalse(wagon_number.is_valid(12345674))

    def test_every_control_digit_round_trips(self) -> None:
        for stem in ("1000000", "4455667", "7788991", "9999999", "0000001"):
            number = stem + str(wagon_number.check_digit(stem))
            self.assertTrue(wagon_number.is_valid(number), number)

    def test_stem_must_be_seven_digits(self) -> None:
        for bad in ("123456", "12345678", "", "12345a7", 1234567):
            with self.assertRaises(ValueError):
                wagon_number.check_digit(bad)


class NormalisationTests(unittest.TestCase):
    def test_strips_ocr_separators(self) -> None:
        self.assertEqual(wagon_number.normalize_claim("12345674"), "12345674")
        self.assertEqual(wagon_number.normalize_claim("12 34-567 4"), "12345674")
        self.assertEqual(wagon_number.normalize_claim(" 123.456-74 "), "12345674")
        self.assertEqual(wagon_number.normalize_claim("123\u2013456\u201474"), "12345674")

    def test_keeps_only_usable_candidates(self) -> None:
        claims = wagon_number.normalize_claims(
            ["12 34 567 4", "12345674", "12X45674", "123456", "20000022"]
        )
        self.assertEqual(claims, ("12345674", "20000022"))

    def test_resolution_requires_a_valid_control_digit(self) -> None:
        self.assertEqual(wagon_number.resolved_number("12345674"), "1234567")
        self.assertIsNone(wagon_number.resolved_number("12345670"))
        self.assertIsNone(wagon_number.resolved_number("12345"))
        self.assertEqual(wagon_number.resolved_number("1234567"), "1234567")
        self.assertIsNone(wagon_number.resolved_number("12 345 6"))

    def test_claim_validity_is_strict(self) -> None:
        self.assertTrue(wagon_number.claim_is_valid("12345674"))
        self.assertFalse(wagon_number.claim_is_valid("12345670"))
        self.assertFalse(wagon_number.claim_is_valid("1234567"))
        self.assertFalse(wagon_number.claim_is_valid(None))


if __name__ == "__main__":
    unittest.main()
