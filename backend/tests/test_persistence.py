"""REQUIRED TEST 3: a finished game can be saved and read back after a restart.

Why: the proposal promises "match records remain available after server restarts".
"Restart" here = the app closes EVERY connection and starts over with a brand-new one,
exactly what happens when the server program restarts. (Restarting PostgreSQL itself
needs admin rights on Windows, so that one is a manual check: see backend/tests/restart_check.py.)

These tests really save data (no undo), so they clean up after themselves.
"""

from sqlalchemy import delete, insert, select

from backend.app.db.base import make_engine
from backend.app.db.models import Attempt, GameSession, MatchResult, Player, RoleAssignment, Vote
from backend.tests.conftest import challenge_id, make_full_room

# Shape matches API.md's results: players listed by player_id with their role and score.
SNAPSHOT = [
    {"player_id": "22222222-2222-4222-8222-222222222222", "display_name": "P1", "role": "MAFIA",
     "eliminated_in_round": 3, "score": None},
    {"player_id": "44444444-4444-4444-8444-444444444444", "display_name": "P2", "role": "DETECTIVE",
     "eliminated_in_round": None, "score": None},
    {"player_id": "55555555-5555-4555-8555-555555555555", "display_name": "P3", "role": "HACKER",
     "eliminated_in_round": None, "score": None},
    {"player_id": "66666666-6666-4666-8666-666666666666", "display_name": "P4", "role": "CIVILIAN",
     "eliminated_in_round": None, "score": None},
]


def test_finished_game_survives_an_app_restart(engine, test_url):
    # 1. Save a finished game and COMMIT it.
    with engine.begin() as c:
        sid, _ = make_full_room(c, phase="GAME_OVER", current_round=3)
        room = c.execute(select(GameSession.room_code).where(GameSession.id == sid)).scalar_one()
        result_id = c.execute(insert(MatchResult).values(
            session_id=sid, room_code=room, winner="NON_MAFIA", win_reason="MAFIA_ELIMINATED",
            rounds_played=3, challenges_solved=5, players_snapshot=SNAPSHOT,
        ).returning(MatchResult.id)).scalar_one()

    # 2. "Restart": throw away EVERY connection, then connect again from scratch.
    engine.dispose()
    fresh = make_engine(test_url)
    try:
        with fresh.connect() as c:
            row = c.execute(select(MatchResult).where(MatchResult.id == result_id)).mappings().one()
        assert row["winner"] == "NON_MAFIA"
        assert row["win_reason"] == "MAFIA_ELIMINATED"
        assert row["rounds_played"] == 3 and row["challenges_solved"] == 5
        assert row["players_snapshot"] == SNAPSHOT  # roles revealed at the end come back intact
    finally:
        with fresh.begin() as c:
            c.execute(delete(MatchResult).where(MatchResult.id == result_id))
            c.execute(delete(GameSession).where(GameSession.id == sid))
        fresh.dispose()


def test_deleting_a_finished_room_keeps_its_result_but_removes_everything_else(engine):
    """Proposal: "deleting completed sessions when appropriate" + match history must stay."""
    with engine.begin() as c:
        sid, r = make_full_room(c, phase="GAME_OVER", current_round=3)
        c.execute(insert(Vote).values(session_id=sid, round_number=3, voter_player_id=r["HACKER"],
                                      target_player_id=r["MAFIA"]))
        c.execute(insert(Attempt).values(session_id=sid, player_id=r["HACKER"],
                                         challenge_id=challenge_id(c, "C1"), round_number=1,
                                         submitted_answer="6", is_correct=True, counts_toward_progress=True))
        result_id = c.execute(insert(MatchResult).values(
            session_id=sid, room_code="DEL123", winner="NON_MAFIA", win_reason="MAFIA_ELIMINATED",
            rounds_played=3, challenges_solved=1, players_snapshot=SNAPSHOT,
        ).returning(MatchResult.id)).scalar_one()

    with engine.begin() as c:
        c.execute(delete(GameSession).where(GameSession.id == sid))

    try:
        with engine.connect() as c:
            for model in (Player, RoleAssignment, Vote, Attempt):
                left = c.execute(select(model).where(model.session_id == sid)).all()
                assert left == [], f"{model.__tablename__} rows were not removed"
            result = c.execute(select(MatchResult).where(MatchResult.id == result_id)).mappings().one()
            assert result["session_id"] is None      # link cleared...
            assert result["room_code"] == "DEL123"   # ...but the history is still there
    finally:
        with engine.begin() as c:
            c.execute(delete(MatchResult).where(MatchResult.id == result_id))


def test_challenges_that_have_been_answered_cannot_be_deleted(conn):
    """Keeps old attempts meaningful: you can't delete the question they answered."""
    import pytest
    from sqlalchemy.exc import IntegrityError

    from backend.app.db.models import Challenge
    sid, r = make_full_room(conn)
    conn.execute(insert(Attempt).values(session_id=sid, player_id=r["HACKER"],
                                        challenge_id=challenge_id(conn, "C1"), round_number=1,
                                        submitted_answer="5", is_correct=False, penalty_seconds=15))
    savepoint = conn.begin_nested()
    with pytest.raises(IntegrityError, match="fk_attempts_challenge_id_challenges"):
        conn.execute(delete(Challenge).where(Challenge.label == "C1"))
    savepoint.rollback()
