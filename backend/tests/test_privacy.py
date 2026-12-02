"""EXTRA TEST: answer keys never reach players; hints can be hidden; explanations wait.

Why: if the answer key ever goes to the browser, any player can open the browser's
developer tools and read it. That breaks the whole game.
"""

import json

from sqlalchemy import select

from backend.app.challenges.public import PRIVATE_FIELDS, public_view, review_view
from backend.app.db.models import Challenge


def _all(conn):
    return conn.execute(select(Challenge.__table__)).mappings().all()


def test_public_view_never_contains_answer_keys_or_explanations(conn):
    for ch in _all(conn):
        view = public_view(ch)
        for field in PRIVATE_FIELDS:
            assert field not in view, f"{ch['label']} leaks {field}"
        # Belt and braces: the explanation text appears nowhere in what is sent.
        assert ch["explanation"] not in json.dumps(view), ch["label"]


def test_options_only_carry_id_and_text(conn):
    for ch in _all(conn):
        for option in public_view(ch)["options"] or []:
            assert set(option) == {"id", "text"}, ch["label"]


def test_hint_can_be_hidden_for_mafia_sabotage(conn):
    ch = _all(conn)[0]
    assert public_view(ch)["hint"] == ch["hint"]
    hidden = public_view(ch, hint_hidden=True)
    assert hidden["hint"] is None and hidden["hint_hidden"] is True


def test_review_view_adds_explanation_but_still_no_answer_key(conn):
    for ch in _all(conn):
        view = review_view(ch)
        assert view["explanation"] == ch["explanation"]
        assert "accepted_answers" not in view
