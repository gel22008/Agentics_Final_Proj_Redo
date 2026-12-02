"""REQUIRED TEST 2: all 10 questions load.   REQUIRED TEST 5: re-seeding never duplicates.

Why (2): the game needs one coding + one escape challenge EVERY round. A missing one
means the game breaks in that round.
Why (5): every teammate runs the seed when setting up, often more than once. If it
copied rows each time, there would be 20, 30... challenges and the IDs would drift.
"""

from sqlalchemy import select, update

from backend.app.challenges.loader import challenge_uuid
from backend.app.db.models import Challenge
from backend.app.db.seed import seed_challenges

PICKED = {"C1", "C3", "C5", "C8", "C10", "E2", "E3", "E6", "E7", "E10"}


def _all(conn):
    return conn.execute(select(Challenge.__table__)).mappings().all()


def test_all_ten_questions_are_in_the_database(conn):
    rows = _all(conn)
    assert len(rows) == 10
    assert {r["label"] for r in rows} == PICKED


def test_five_coding_and_five_escape_one_of_each_per_round(conn):
    rows = _all(conn)
    assert sum(r["kind"] == "CODING" for r in rows) == 5
    assert sum(r["kind"] == "ESCAPE" for r in rows) == 5
    for rnd in range(1, 6):
        assert sorted(r["kind"] for r in rows if r["round_number"] == rnd) == ["CODING", "ESCAPE"]


def test_ids_are_the_same_uuids_on_every_computer(conn):
    for r in _all(conn):
        assert r["id"] == challenge_uuid(r["label"])


def test_stored_answer_keys_are_already_cleaned_up(conn):
    for r in _all(conn):
        for a in r["accepted_answers"]:
            assert a == a.strip() and a == a.upper(), r["label"]


def test_number_questions_have_no_options_and_choice_questions_do(conn):
    for r in _all(conn):
        if r["answer_type"] == "NUMBER":
            assert r["options"] is None, r["label"]
        else:
            assert len(r["options"]) == 4, r["label"]


def test_running_the_seed_again_does_not_duplicate(conn):
    ids_before = {r["label"]: r["id"] for r in _all(conn)}
    seed_challenges(conn)
    seed_challenges(conn)
    rows = _all(conn)
    assert len(rows) == 10
    assert {r["label"]: r["id"] for r in rows} == ids_before


def test_running_the_seed_again_updates_changed_content(conn):
    """If someone edits a question in the database, re-seeding puts the file's version back."""
    conn.execute(update(Challenge).where(Challenge.label == "C1").values(title="WRONG"))
    seed_challenges(conn)
    title = conn.execute(select(Challenge.title).where(Challenge.label == "C1")).scalar_one()
    assert title == "The 80/20 Split That Isn't"


def test_seed_never_sets_time_limits(conn):
    conn.execute(update(Challenge).where(Challenge.label == "C1").values(time_limit_seconds=999))
    seed_challenges(conn)
    # A limit set by hand (e.g. after playtesting) is kept; the seed doesn't overwrite it.
    assert conn.execute(select(Challenge.time_limit_seconds).where(Challenge.label == "C1")).scalar_one() == 999
