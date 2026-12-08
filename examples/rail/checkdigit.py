#!/usr/bin/env python3
"""OSJD 8-digit wagon number check digit.

A wagon number is seven digits plus a control digit. The control digit is
computed with alternating weights 2 and 1 from the left, summing the decimal
digits of every product, and taking (10 - sum % 10) % 10:

    1234567 -> 1*2=2, 2*1=2, 3*2=6, 4*1=4, 5*2=10 -> 1, 6*1=6, 7*2=14 -> 5
    sum = 26, control = (10 - 26 % 10) % 10 = 4, so 12345674 is valid.

Used by the rail example simulator and by the fixture checks in twins.json.
No dependencies.
"""

from typing import Final

WEIGHTS: Final = (2, 1, 2, 1, 2, 1, 2)


def make_check_digit(seven: str) -> int:
    """Return the OSJD control digit for a seven-digit wagon number.

    Raises ValueError when the input is not exactly seven ASCII digits.
    """
    if len(seven) != 7 or not seven.isascii() or not seven.isdigit():
        raise ValueError(f"expected 7 ASCII digits, got {seven!r}")
    total = 0
    for digit, weight in zip(seven, WEIGHTS):
        total += sum(int(character) for character in str(int(digit) * weight))
    return (10 - total % 10) % 10


def is_valid(number: str) -> bool:
    """Return True when an 8-digit wagon number has the correct control digit."""
    if not isinstance(number, str):
        return False
    if len(number) != 8 or not number.isascii() or not number.isdigit():
        return False
    return make_check_digit(number[:7]) == int(number[7])


def _self_test() -> None:
    assert make_check_digit("1234567") == 4
    assert is_valid("12345674") is True
    assert is_valid("12345670") is False
    assert is_valid("1234567") is False, "7 digits is not a full number"
    assert is_valid("123456741") is False, "9 digits is not a full number"
    assert is_valid("1234567x") is False
    assert is_valid(12345674) is False, "only strings are accepted"
    assert make_check_digit("0000001") == 8
    assert is_valid("00000018") is True

    # Every control digit must round-trip through validation.
    for stem in ("1000000", "4455667", "7788991", "9999999"):
        number = stem + str(make_check_digit(stem))
        assert is_valid(number), number

    for bad in ("1234567a", "123456", "", "123456789"):
        try:
            make_check_digit(bad)
        except ValueError:
            pass
        else:
            raise AssertionError(f"{bad!r} should have raised ValueError")


if __name__ == "__main__":
    _self_test()
    print("checkdigit self-test: ok")
