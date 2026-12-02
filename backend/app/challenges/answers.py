"""How answers are cleaned up before they are compared.

The same rules are used in two places:
  * the seed script, so the answer keys stored in the database are already clean
  * (Week 2) the answer checker, so a player's answer is cleaned the same way

Rules (agreed with the team):
  * extra spaces at the start/end never matter
  * capital letters never matter
  * NUMBER answers are compared BY VALUE (Dec 2, matches the team's PR #25):
    "6", " 6 ", "06", "+6", "6.0", "6." all mean 6. "six", "1e3", "6,0" are the wrong format.
  * CHOICE answers must be one of the option letters (A, B, C, D)

An answer in the wrong format raises InvalidAnswerFormat. In Week 2 the server
will turn that into a "must be a number" style message, and (as agreed)
it will NOT count as an attempt and will NOT cost any time.
"""

import re
from decimal import Decimal

ANSWER_TYPES = ("NUMBER", "CHOICE", "TEXT")

# Plain 0-9 digits, an optional + or - in front, and an optional decimal point.
# No exponents ("1e3"), no commas, no non-English digits. [0-9] only matches ASCII digits.
_NUMBER = re.compile(r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)")


class InvalidAnswerFormat(ValueError):
    """The answer is the wrong kind of thing (e.g. letters for a NUMBER question)."""


def normalize_answer(answer_type: str, raw: str, option_ids: list[str] | None = None) -> str:
    """Return the cleaned-up version of an answer, or raise InvalidAnswerFormat."""
    if not isinstance(raw, str):
        raise InvalidAnswerFormat("Answer must be text.")
    value = raw.strip()
    if value == "":
        raise InvalidAnswerFormat("Answer cannot be empty.")

    if answer_type == "NUMBER":
        if not _NUMBER.fullmatch(value):
            raise InvalidAnswerFormat("Answer must be a number, like 6.")
        number = Decimal(value)
        if number == number.to_integral_value():
            return str(int(number))  # "06", "+6", "6.0" -> "6"; "-0" -> "0"
        return format(number.normalize(), "f")  # "2.50" -> "2.5"

    if answer_type == "CHOICE":
        value = value.upper()
        if option_ids is not None and value not in option_ids:
            raise InvalidAnswerFormat("Answer must be one of: " + ", ".join(option_ids) + ".")
        return value

    if answer_type == "TEXT":
        # Reserved for later. Ignore capitals and squash repeated inner spaces.
        return " ".join(value.split()).casefold()

    raise ValueError(f"Unknown answer type: {answer_type!r}")
