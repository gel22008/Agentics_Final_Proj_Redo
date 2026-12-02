"""The ONLY way challenge data should leave the server.

Answer keys are private: players must never see accepted_answers.
These functions build what players are allowed to see, using an ALLOW-list
(fields are copied in on purpose). If someone adds a new private column later,
it stays hidden by default instead of leaking by accident.

  * public_view()  -> while a challenge can still be answered (no answers, no explanation)
                      hint_hidden=True blanks the hint (for a future Mafia "hide clue" sabotage)
  * review_view()  -> once the challenge can no longer be answered (adds the explanation)
"""

import math

# Draft rule from planning: the average student should use about 3/4 of the time.
# This only SUGGESTS a limit. Real limits stay unset until we playtest with people.
TARGET_FRACTION_OF_TIME_USED = 0.75

PUBLIC_FIELDS = (
    "label", "kind", "category", "round_number", "title",
    "prompt", "background", "code", "answer_type", "difficulty",
)
PRIVATE_FIELDS = ("accepted_answers", "explanation")


def _get(challenge, field):
    return challenge[field] if isinstance(challenge, dict) else getattr(challenge, field)


def suggested_time_limit(est_solve_seconds: int) -> int:
    """3/4 rule: limit = estimated solve time / 0.75, rounded up. Draft only."""
    return math.ceil(est_solve_seconds / TARGET_FRACTION_OF_TIME_USED)


def public_view(challenge, *, hint_hidden: bool = False) -> dict:
    view = {"id": str(_get(challenge, "id"))}
    for field in PUBLIC_FIELDS:
        view[field] = _get(challenge, field)
    options = _get(challenge, "options")
    # Copy only id + text, so an option can never carry extra (private) info.
    view["options"] = [{"id": o["id"], "text": o["text"]} for o in options] if options else None
    view["hint"] = None if hint_hidden else _get(challenge, "hint")
    view["hint_hidden"] = hint_hidden
    view["time_limit_seconds"] = _get(challenge, "time_limit_seconds")
    return view


def review_view(challenge) -> dict:
    """For after the question is closed: same as public, plus the explanation."""
    view = public_view(challenge)
    view["explanation"] = _get(challenge, "explanation")
    return view
