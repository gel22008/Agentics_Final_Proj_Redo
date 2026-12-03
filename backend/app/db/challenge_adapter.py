"""PostgreSQL version of backend/app/challenges/repository.py, on our Week 1 tables.

Same rules as session_adapter.py (Jiya's contract): one transaction per operation,
commit on success / roll back on any error / always release the connection, lock the
room row first, and never let database error text reach players.
"""

import uuid
from collections.abc import Iterator, Mapping, Sequence
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from typing import Literal

from sqlalchemy import delete, insert, select, update
from sqlalchemy.engine import Connection, Engine
from sqlalchemy.exc import IntegrityError, SQLAlchemyError

from backend.app.challenges.repository import (
    AttemptRecord,
    ChallengeRecord,
    ChallengeRoom,
    EscapeResult,
    NewAttempt,
)
from backend.app.db.models import (
    Attempt, Challenge, GameSession, MatchResult, Player as PlayerRow, SabotageActionRow,
)
from backend.app.db.scores import insert_result
from backend.app.game.rules import HIDE_CLUE_SECONDS
from backend.app.db.session_adapter import PostgresSessionTransaction
from backend.app.sessions.repository import Phase, Player, RepositoryError, Role, StateConflict

SESSIONS = GameSession.__table__
PLAYERS = PlayerRow.__table__
CHALLENGES = Challenge.__table__
ATTEMPTS = Attempt.__table__
RESULTS = MatchResult.__table__
SABOTAGE = SabotageActionRow.__table__

# Database rules that mean "someone else got there first" -> StateConflict (409), not a crash.
CONFLICT_CONSTRAINTS = {"uq_attempts_one_counted_solve", "uq_results_session_id"}


def _uuid(value: str) -> uuid.UUID:
    try:
        return uuid.UUID(value)
    except (ValueError, TypeError, AttributeError) as exc:
        raise RepositoryError("Invalid identifier.") from exc


class PostgresChallengeTransaction:
    def __init__(self, conn: Connection) -> None:
        self._conn = conn
        # Player/role lookups are exactly the session adapter's, so reuse them.
        self._sessions = PostgresSessionTransaction(conn)

    def _run(self, statement, rows=None):
        try:
            return self._conn.execute(statement, rows) if rows is not None else self._conn.execute(statement)
        except IntegrityError as exc:
            name = getattr(getattr(exc.orig, "diag", None), "constraint_name", None)
            if name in CONFLICT_CONSTRAINTS:
                raise StateConflict("Someone else changed this first.") from exc
            raise RepositoryError("The database rejected the change.") from exc
        except SQLAlchemyError as exc:
            raise RepositoryError("Database operation failed.") from exc

    # ----- room -----

    def get_room(self, code: str, *, lock: Literal["shared", "exclusive"]) -> ChallengeRoom | None:
        if lock not in ("shared", "exclusive"):
            raise ValueError("lock must be 'shared' or 'exclusive'")
        row = self._run(
            select(SESSIONS.c.id, SESSIONS.c.room_code, SESSIONS.c.phase, SESSIONS.c.current_round,
                   SESSIONS.c.phase_started_at, SESSIONS.c.phase_deadline, SESSIONS.c.started_at)
            .where(SESSIONS.c.room_code == code)
            .with_for_update(read=(lock == "shared"))
        ).first()
        if row is None:
            return None
        return ChallengeRoom(
            session_id=str(row.id), room_code=row.room_code, phase=Phase(row.phase), round=row.current_round,
            phase_started_at=row.phase_started_at, phase_deadline=row.phase_deadline, started_at=row.started_at,
        )

    def set_deadline(self, session_id: str, deadline: datetime) -> None:
        self._run(update(SESSIONS).where(SESSIONS.c.id == _uuid(session_id)).values(phase_deadline=deadline))

    def open_challenge_phase(self, session_id: str, round_number: int,
                             started_at: datetime, deadline: datetime) -> None:
        self._run(update(SESSIONS).where(SESSIONS.c.id == _uuid(session_id)).values(
            phase=Phase.CHALLENGE.value, current_round=round_number,
            phase_started_at=started_at, phase_deadline=deadline,
        ))

    # ----- players (same as the session adapter) -----

    def find_player_by_token_hash(self, digest: str) -> Player | None:
        return self._sessions.find_player_by_token_hash(digest)

    def list_players(self, session_id: str) -> Sequence[Player]:
        return self._sessions.list_players(session_id)

    def get_roles(self, session_id: str) -> Mapping[str, Role]:
        return self._sessions.get_roles(session_id)

    def elimination_rounds(self, session_id: str) -> Mapping[str, int | None]:
        # Read separately so Jiya's Player record stays exactly as she wrote it.
        rows = self._run(select(PLAYERS.c.id, PLAYERS.c.eliminated_in_round)
                         .where(PLAYERS.c.session_id == _uuid(session_id))).all()
        return {str(r.id): r.eliminated_in_round for r in rows}

    # ----- challenges + attempts -----

    def challenges_for_round(self, round_number: int) -> Sequence[ChallengeRecord]:
        rows = self._run(
            select(CHALLENGES).where(CHALLENGES.c.round_number == round_number)
            .order_by(CHALLENGES.c.kind)  # 'CODING' sorts before 'ESCAPE'
        ).mappings().all()
        return [
            ChallengeRecord(
                challenge_id=str(r["id"]), label=r["label"], kind=r["kind"], category=r["category"],
                round_number=r["round_number"], title=r["title"], prompt=r["prompt"],
                background=r["background"], code=r["code"], answer_type=r["answer_type"],
                options=r["options"], accepted_answers=list(r["accepted_answers"]), hint=r["hint"],
                explanation=r["explanation"], difficulty=r["difficulty"],
                time_limit_seconds=r["time_limit_seconds"],
            )
            for r in rows
        ]

    def list_attempts(self, session_id: str) -> Sequence[AttemptRecord]:
        rows = self._run(
            select(ATTEMPTS.c.player_id, ATTEMPTS.c.challenge_id, ATTEMPTS.c.is_correct,
                   ATTEMPTS.c.counts_toward_progress)
            .where(ATTEMPTS.c.session_id == _uuid(session_id))
            .order_by(ATTEMPTS.c.submitted_at, ATTEMPTS.c.id)
        ).all()
        return [AttemptRecord(str(r.player_id), str(r.challenge_id), r.is_correct, r.counts_toward_progress)
                for r in rows]

    def add_attempt(self, attempt: NewAttempt) -> None:
        self._run(insert(ATTEMPTS).values(
            session_id=_uuid(attempt.session_id), player_id=_uuid(attempt.player_id),
            challenge_id=_uuid(attempt.challenge_id), round_number=attempt.round_number,
            submitted_answer=attempt.submitted_answer, is_correct=attempt.is_correct,
            counts_toward_progress=attempt.counts_toward_progress,
            penalty_seconds=attempt.penalty_seconds, seconds_into_phase=attempt.seconds_into_phase,
        ))

    def delete_attempts(self, session_id: str, round_number: int) -> int:
        result = self._run(delete(ATTEMPTS).where(ATTEMPTS.c.session_id == _uuid(session_id),
                                                  ATTEMPTS.c.round_number == round_number))
        return result.rowcount

    # ----- results -----

    def get_winner(self, session_id: str) -> str | None:
        return self._run(
            select(RESULTS.c.winner).where(RESULTS.c.session_id == _uuid(session_id))
        ).scalar_one_or_none()

    def record_escape(self, result: EscapeResult) -> None:
        """Result + final scores (backend/app/db/scores.py), then GAME_OVER, all in this transaction."""
        sid = _uuid(result.session_id)
        try:
            insert_result(self._conn, session_id=sid, room_code=result.room_code, winner="NON_MAFIA",
                          reason="ESCAPED", rounds_played=result.rounds_played,
                          challenges_solved=result.challenges_solved, players_snapshot=result.players_snapshot,
                          started_at=result.started_at, ended_at=result.ended_at)
        except IntegrityError as exc:
            name = getattr(getattr(exc.orig, "diag", None), "constraint_name", None)
            if name in CONFLICT_CONSTRAINTS:
                raise StateConflict("The game already has a result.") from exc
            raise RepositoryError("The database rejected the change.") from exc
        except SQLAlchemyError as exc:
            raise RepositoryError("Database operation failed.") from exc
        # Same end-of-game state the round engine uses: no deadline, phase start = end time,
        # and a new state version so every tab notices.
        self._run(update(SESSIONS).where(SESSIONS.c.id == sid).values(
            phase=Phase.GAME_OVER.value, phase_deadline=None, phase_started_at=result.ended_at,
            ended_at=result.ended_at, state_version=SESSIONS.c.state_version + 1,
        ))

    # ----- Week 3/4: what the team's round engine added to the challenge side -----

    def bump_version(self, session_id: str) -> None:
        """Every answer changes the shared state, so its version goes up (Jiya's engine contract)."""
        self._run(update(SESSIONS).where(SESSIONS.c.id == _uuid(session_id))
                  .values(state_version=SESSIONS.c.state_version + 1))

    def clue_hidden_until(self, session_id: str, round_number: int) -> datetime | None:
        """When this round's HIDE_CLUE sabotage stops hiding the escape puzzle (team rule:
        the first HIDE_CLUE_SECONDS of the CHALLENGE phase). None = nothing hidden."""
        row = self._run(
            select(SESSIONS.c.phase_started_at)
            .select_from(SESSIONS.join(SABOTAGE, (SABOTAGE.c.session_id == SESSIONS.c.id)
                                       & (SABOTAGE.c.round_number == SESSIONS.c.current_round)))
            .where(SESSIONS.c.id == _uuid(session_id), SESSIONS.c.current_round == round_number,
                   SESSIONS.c.phase == Phase.CHALLENGE.value, SABOTAGE.c.action == "HIDE_CLUE")
        ).first()
        if row is None or row.phase_started_at is None:
            return None
        return row.phase_started_at.astimezone(timezone.utc) + timedelta(seconds=HIDE_CLUE_SECONDS)


def _quiet_rollback(trans) -> None:
    try:
        if trans.is_active:
            trans.rollback()
    except SQLAlchemyError:
        pass


class PostgresChallengeRepository:
    """Give this to the challenge service: ChallengeService(PostgresChallengeRepository(engine))."""

    def __init__(self, engine: Engine) -> None:
        self._engine = engine

    @contextmanager
    def transaction(self) -> Iterator[PostgresChallengeTransaction]:
        try:
            conn = self._engine.connect()
        except SQLAlchemyError as exc:
            raise RepositoryError("Could not connect to the database.") from exc
        try:
            trans = conn.begin()
            try:
                yield PostgresChallengeTransaction(conn)
            except BaseException:
                _quiet_rollback(trans)
                raise
            try:
                trans.commit()
            except SQLAlchemyError as exc:
                _quiet_rollback(trans)
                raise RepositoryError("Could not save the change.") from exc
        finally:
            conn.close()
