"""OSJD wagon number check digit and OCR claim normalisation.

A wagon number is seven digits plus a control digit computed with the
alternating weights 2,1,2,1,2,1,2: each product is reduced to its decimal
digits, the digits are summed, and the control digit is
``(10 - sum % 10) % 10``. Example: ``1234567`` gives ``4``.

Only strings are accepted. A seven-digit value has no control digit and is
treated as a stem; an eight-digit value is valid only when the last digit
matches the computed control digit. Resolution to the stable identity stem
therefore requires a valid control digit whenever one is present, per ADR-0015.
"""

from __future__ import annotations

import re
from typing import Final, Iterable

WEIGHTS: Final = (2, 1, 2, 1, 2, 1, 2)
_DIGITS_RE: Final = re.compile(r"^[0-9]+$")
_SEPARATORS_RE: Final = re.compile(r"[\s\-\u2010-\u2015.]")


def check_digit(seven: str) -> int:
    """Return the OSJD control digit for a seven-digit stem.

    Raises:
        ValueError: when ``seven`` is not exactly seven ASCII digits.
    """
    if not isinstance(seven, str) or len(seven) != 7 or _DIGITS_RE.match(seven) is None:
        raise ValueError(f"expected 7 ASCII digits, got {seven!r}")
    total = 0
    for digit, weight in zip(seven, WEIGHTS):
        product = int(digit) * weight
        total += sum(int(character) for character in str(product))
    return (10 - total % 10) % 10


def is_valid(number: str) -> bool:
    """Return True when an eight-digit wagon number carries a valid control digit."""
    if not isinstance(number, str):
        return False
    if len(number) != 8 or _DIGITS_RE.match(number) is None:
        return False
    return check_digit(number[:7]) == int(number[7])


def normalize_claim(text: str) -> str | None:
    """Strip OCR separators and return a 7- or 8-digit candidate, else None.

    Spaces, hyphens (including the Unicode variants), dots and line breaks are
    removed. Anything that is not a digit makes the claim unusable, because
    silently dropping a corrupted character would invent a number.
    """
    if not isinstance(text, str):
        return None
    compact = _SEPARATORS_RE.sub("", text.strip())
    if len(compact) not in (7, 8) or _DIGITS_RE.match(compact) is None:
        return None
    return compact


def normalize_claims(texts: Iterable[str]) -> tuple[str, ...]:
    """Normalise a sequence of OCR claims, keeping order and dropping repeats."""
    seen: set[str] = set()
    result: list[str] = []
    for text in texts:
        claim = normalize_claim(text)
        if claim is None or claim in seen:
            continue
        seen.add(claim)
        result.append(claim)
    return tuple(result)


def resolved_number(claim: str | None) -> str | None:
    """Return the seven-digit identity stem for a claim, or None.

    An eight-digit claim must pass the control digit check. A seven-digit claim
    has no control digit to check, so it is accepted as an already normalised
    stem. This is the only place where a claim becomes an identity.
    """
    if claim is None:
        return None
    normalized = normalize_claim(claim)
    if normalized is None:
        return None
    if len(normalized) == 7:
        return normalized
    if is_valid(normalized):
        return normalized[:7]
    return None


def claim_is_valid(claim: str | None) -> bool:
    """Return True when the claim is a valid eight-digit OSJD number."""
    if claim is None:
        return False
    normalized = normalize_claim(claim)
    return normalized is not None and len(normalized) == 8 and is_valid(normalized)
