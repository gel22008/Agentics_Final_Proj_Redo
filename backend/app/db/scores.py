"""Saving a finished game's result + final scores (Week 3/4). Used by BOTH ways a game ends:

  * escape (8th solve)       -> challenge_adapter.record_escape
  * voting / parity / round 5 -> game_adapter.finish (Jiya's round engine)

Score rule (same as the team's 004_final_scores): the winning side gets +100 each,
plus 10 for every challenge that player solved (their counted solve).
The team does this with a database trigger; in the redo both writers are our own code,
so one Python helper does it (Gabriella's decision, Dec 2). Easier to read and to test.
"""

import uuid
from datetime import datetime

from sqlalchemy import func, insert, select
from sqlalchemy.engine import Connection

from backend.app.db.models import Attempt, FinalScore, GameSession, MatchResult, Player, RoleAssignment

WIN_BONUS = 100
POINTS_PER_SOLVE = 10

RESULTS = MatchResult.__table__
SCORES = FinalScore.__table__
PLAYERS = Player.__table__
ROLES = RoleAssignment.__table__
ATTEMPTS = Attempt.__table__
SESSIONS = GameSession.__table__


def calculate_scores(conn: Connection, session_id: uuid.UUID, winner: str) -> dict[str, int]:
    roles = dict(conn.execute(select(ROLES.c.player_id, ROLES.c.role)
                              .where(ROLES.c.session_id == session_id)).all())
    solves = dict(conn.execute(
        select(ATTEMPTS.c.player_id, func.count())
        .where(ATTEMPTS.c.session_id == session_id, ATTEMPTS.c.counts_toward_progress)
        .group_by(ATTEMPTS.c.player_id)).all())
    return {
        str(player_id): (WIN_BONUS if (role == "MAFIA") == (winner == "MAFIA") else 0)
        + POINTS_PER_SOLVE * solves.get(player_id, 0)
        for player_id, role in roles.items()
    }


def build_snapshot(conn: Connection, session_id: uuid.UUID) -> list[dict]:
    """Who played and as what, kept with the result so history survives deleting the room."""
    roles = dict(conn.execute(select(ROLES.c.player_id, ROLES.c.role)
                              .where(ROLES.c.session_id == session_id)).all())
    rows = conn.execute(select(PLAYERS).where(PLAYERS.c.session_id == session_id)
                        .order_by(PLAYERS.c.joined_at, PLAYERS.c.id)).all()
    return [{"player_id": str(r.id), "display_name": r.display_name, "role": roles.get(r.id),
             "is_active": r.is_active, "eliminated_in_round": r.eliminated_in_round} for r in rows]


def insert_result(conn: Connection, *, session_id: uuid.UUID, room_code: str, winner: str, reason: str,
                  rounds_played: int, challenges_solved: int, players_snapshot: list[dict],
                  started_at: datetime | None, ended_at: datetime) -> dict[str, int]:
    """Insert the result row and every player's final score (same transaction). Returns the scores."""
    scores = calculate_scores(conn, session_id, winner)
    snapshot = [{**p, "score": scores.get(p["player_id"], 0)} for p in players_snapshot]
    result_id = conn.execute(insert(RESULTS).values(
        session_id=session_id, room_code=room_code, winner=winner, win_reason=reason,
        rounds_played=rounds_played, challenges_solved=challenges_solved,
        players_snapshot=snapshot, started_at=started_at, ended_at=ended_at,
    ).returning(RESULTS.c.id)).scalar_one()
    if scores:
        conn.execute(insert(SCORES), [{"result_id": result_id, "player_id": uuid.UUID(pid), "score": s}
                                      for pid, s in scores.items()])
    return scores


def read_scores(conn: Connection, result_id: uuid.UUID) -> dict[str, int]:
    return {str(pid): score for pid, score in conn.execute(
        select(SCORES.c.player_id, SCORES.c.score).where(SCORES.c.result_id == result_id)).all()}
