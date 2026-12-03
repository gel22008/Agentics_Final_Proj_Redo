"""Lets Michael's results route (backend/app/results.py, copied unchanged) read OUR results table.

His ResultsService only calls `read_result(session_id)` on the match repository it is given.
His own MatchRepository in matches.py is raw SQL for the team's tables (status, reason,
completed_at...), so in the redo we hand his service this small reader instead. It returns his
own StoredMatchResult type, so his code can't tell the difference.

Column mapping (our table -> his fields):
    win_reason -> reason, challenges_solved -> solved_count, ended_at -> completed_at,
    final_scores rows -> scores
"""

import uuid
from datetime import timezone

from sqlalchemy import select
from sqlalchemy.engine import Engine
from sqlalchemy.exc import SQLAlchemyError

from backend.app.db.models import MatchResult
from backend.app.db.scores import read_scores
from backend.app.matches import StoredMatchResult, Winner, WinReason
from backend.app.sessions.repository import RepositoryError

RESULTS = MatchResult.__table__


class PostgresMatchReader:
    def __init__(self, engine: Engine) -> None:
        self._engine = engine

    def read_result(self, session_id: str) -> StoredMatchResult | None:
        try:
            sid = uuid.UUID(session_id)
        except (ValueError, TypeError, AttributeError) as exc:
            raise RepositoryError("Invalid identifier.") from exc
        try:
            with self._engine.connect() as conn:
                row = conn.execute(select(RESULTS).where(RESULTS.c.session_id == sid)).mappings().first()
                scores = read_scores(conn, row["id"]) if row is not None else {}
        except SQLAlchemyError as exc:
            raise RepositoryError("Database operation failed.") from exc
        if row is None:
            return None
        ended = row["ended_at"]
        if ended is None or ended.utcoffset() is None:  # same safety check as Michael's reader
            raise RepositoryError("Result time is missing its time zone.")
        return StoredMatchResult(
            session_id=str(row["session_id"]),
            winner=Winner(row["winner"]),
            reason=WinReason(row["win_reason"]),
            solved_count=row["challenges_solved"],
            rounds_played=row["rounds_played"],
            completed_at=ended.astimezone(timezone.utc),
            scores=scores,  # Week 3/4: Michael's results now show each player's final score
        )
