"""PostgreSQL storage for Jiya's round engine (backend/app/game/service.py, copied UNCHANGED).

Same idea as session_adapter.py: Jiya's engine only calls these methods, so it never needs
to know our table layout. This replaces the team's raw-SQL backend/app/game/postgres.py, which
is written for the team's tables (status column, challenge_timers, challenge_completions...).
The database is Gabriella's task (tracker CM-11-GA-1), so the storage layer is ours.

Every method below has the same name, arguments and meaning as in the team's file.
Mapping to our tables:
  Room.round / round                 <-> sessions.current_round / *.round_number
  "status = 'active'"                <-> phase is neither WAITING nor GAME_OVER
  challenge timer (challenge_timers) <-> sessions.phase_deadline while the phase is CHALLENGE
                                         (ONE timer column, Gabriella's decision Dec 2)
  completed challenges               <-> attempts with counts_toward_progress = true
  players.eliminated_round           <-> players.eliminated_in_round
  results.reason / completed_at      <-> results.win_reason / ended_at
"""

import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from sqlalchemy import insert, select, update
from sqlalchemy.engine import Engine
from sqlalchemy.exc import IntegrityError, SQLAlchemyError

from backend.app.challenges.repository import ChallengeRecord
from backend.app.db.challenge_adapter import PostgresChallengeTransaction
from backend.app.db.models import GameSession, MatchResult, Player as PlayerRow, RoundOutcome, SabotageActionRow, Vote
from backend.app.db.scores import build_snapshot, insert_result
from backend.app.db.session_adapter import PostgresSessionTransaction, _quiet_rollback
from backend.app.matches import Winner, WinReason
from backend.app.sabotage import SabotageAction
from backend.app.sessions.repository import Phase, RepositoryError, StateConflict

SESSIONS = GameSession.__table__
PLAYERS = PlayerRow.__table__
VOTES = Vote.__table__
OUTCOMES = RoundOutcome.__table__
SABOTAGE = SabotageActionRow.__table__
RESULTS = MatchResult.__table__

ENDED = (Phase.WAITING.value, Phase.GAME_OVER.value)  # "not active"

# "Someone else did it first" rules -> StateConflict (the engine answers 409 STATE_CONFLICT).
CONFLICT_CONSTRAINTS = {
    "uq_votes_session_id_round_number_voter_player_id",
    "uq_sabotage_actions_session_id_round_number",
    "uq_round_outcomes_session_id_round_number",
    "uq_attempts_one_counted_solve",
    "uq_results_session_id",
}


def _uuid(value: str) -> uuid.UUID:
    try:
        return uuid.UUID(str(value))
    except (ValueError, TypeError, AttributeError) as exc:
        raise RepositoryError("Invalid identifier.") from exc


def _utc(value: datetime | None) -> datetime | None:
    return value.astimezone(timezone.utc) if value is not None else None


# ---- the record types, copied exactly from the team's game/postgres.py ----

@dataclass(frozen=True)
class PhaseClock:
    state_version: int
    phase_started_at: datetime | None
    phase_deadline: datetime | None


@dataclass(frozen=True)
class GamePlayerRecord:
    player_id: str
    display_name: str
    is_active: bool
    last_seen_at: datetime | None


@dataclass(frozen=True)
class RoundOutcomeRecord:
    round: int
    votes_cast: int
    eliminated_player_id: str | None


class PostgresGameTransaction(PostgresSessionTransaction):
    """Jiya's session methods (get_room, players, roles) + the challenge and engine methods."""

    def __init__(self, conn) -> None:
        super().__init__(conn)
        self._challenges = PostgresChallengeTransaction(conn)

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

    # ---- challenge side (what the team's challenge adapter gave the engine) ----

    def round_challenges(self, round_number: int) -> list[ChallengeRecord]:
        return list(self._challenges.challenges_for_round(round_number))

    def completed_challenges(self, session_id: str) -> set[str]:
        return {a.challenge_id for a in self._challenges.list_attempts(session_id) if a.counts_toward_progress}

    def get_deadline(self, session_id: str, round_number: int) -> datetime | None:
        """The round's shared challenge timer = phase_deadline while that round is in CHALLENGE."""
        row = self._run(select(SESSIONS.c.phase, SESSIONS.c.current_round, SESSIONS.c.phase_deadline)
                        .where(SESSIONS.c.id == _uuid(session_id))).first()
        if row is None or row.phase != Phase.CHALLENGE.value or row.current_round != round_number:
            return None
        return _utc(row.phase_deadline)

    def set_deadline(self, session_id: str, round_number: int, deadline: datetime) -> None:
        # The engine calls this right before set_phase(CHALLENGE, deadline=the same value), which
        # writes phase_deadline. With one timer column there is nothing extra to store here.
        return None

    def clue_hidden_until(self, session_id: str, round_number: int) -> datetime | None:
        return self._challenges.clue_hidden_until(session_id, round_number)

    def bump_version(self, session_id: str) -> None:
        self._challenges.bump_version(session_id)

    # ---- phase clock ----

    def phase_clock(self, session_id: str) -> PhaseClock:
        row = self._run(select(SESSIONS.c.state_version, SESSIONS.c.phase_started_at, SESSIONS.c.phase_deadline)
                        .where(SESSIONS.c.id == _uuid(session_id))).first()
        if row is None:
            raise RepositoryError("Room not found.")
        return PhaseClock(row.state_version, _utc(row.phase_started_at), _utc(row.phase_deadline))

    def set_phase(self, session_id: str, *, from_phase: Phase, from_round: int, phase: Phase,
                  round_number: int, started_at: datetime, deadline: datetime | None) -> None:
        """Compare-and-set: only moves on if the room is still where the engine thinks it is."""
        updated = self._run(
            update(SESSIONS)
            .where(SESSIONS.c.id == _uuid(session_id), SESSIONS.c.phase == Phase(from_phase).value,
                   SESSIONS.c.current_round == from_round, SESSIONS.c.phase.not_in(ENDED))
            .values(phase=Phase(phase).value, current_round=round_number, phase_started_at=started_at,
                    phase_deadline=deadline, state_version=SESSIONS.c.state_version + 1)
            .returning(SESSIONS.c.id)
        ).first()
        if updated is None:
            raise StateConflict("The room moved on.")

    def finish(self, session_id: str, *, winner: Winner, reason: WinReason, solved_count: int,
               rounds_played: int, at: datetime) -> None:
        """Result (+ scores) and GAME_OVER together. Used for vote / parity / round-5 endings."""
        sid = _uuid(session_id)
        row = self._run(
            update(SESSIONS)
            .where(SESSIONS.c.id == sid, SESSIONS.c.phase.not_in(ENDED), SESSIONS.c.current_round == rounds_played)
            .values(phase=Phase.GAME_OVER.value, ended_at=at, phase_started_at=at, phase_deadline=None,
                    state_version=SESSIONS.c.state_version + 1)
            .returning(SESSIONS.c.room_code, SESSIONS.c.started_at)
        ).first()
        if row is None:
            raise StateConflict("The room is not in play.")
        try:
            insert_result(self._conn, session_id=sid, room_code=row.room_code, winner=Winner(winner).value,
                          reason=WinReason(reason).value, rounds_played=rounds_played,
                          challenges_solved=solved_count, players_snapshot=build_snapshot(self._conn, sid),
                          started_at=row.started_at, ended_at=at)
        except IntegrityError as exc:
            name = getattr(getattr(exc.orig, "diag", None), "constraint_name", None)
            if name in CONFLICT_CONSTRAINTS:
                raise StateConflict("The game already has a result.") from exc
            raise RepositoryError("The database rejected the change.") from exc
        except SQLAlchemyError as exc:
            raise RepositoryError("Database operation failed.") from exc

    def get_result(self, session_id: str) -> tuple[Winner, WinReason] | None:
        row = self._run(select(RESULTS.c.winner, RESULTS.c.win_reason)
                        .where(RESULTS.c.session_id == _uuid(session_id))).first()
        return (Winner(row.winner), WinReason(row.win_reason)) if row else None

    # ---- players ----

    def game_players(self, session_id: str) -> list[GamePlayerRecord]:
        rows = self._run(select(PLAYERS.c.id, PLAYERS.c.display_name, PLAYERS.c.is_active, PLAYERS.c.last_seen_at)
                         .where(PLAYERS.c.session_id == _uuid(session_id))
                         .order_by(PLAYERS.c.joined_at, PLAYERS.c.id)).all()
        return [GamePlayerRecord(str(r.id), r.display_name, r.is_active, _utc(r.last_seen_at)) for r in rows]

    def touch_player(self, player_id: str, at: datetime) -> None:
        """'Last seen' heartbeat; skipped if written in the last 2 s so polling doesn't rewrite it constantly."""
        self._run(update(PLAYERS)
                  .where(PLAYERS.c.id == _uuid(player_id),
                         (PLAYERS.c.last_seen_at.is_(None)) | (PLAYERS.c.last_seen_at < at - timedelta(seconds=2)))
                  .values(last_seen_at=at))

    def eliminate(self, session_id: str, player_id: str, round_number: int) -> None:
        updated = self._run(
            update(PLAYERS)
            .where(PLAYERS.c.id == _uuid(player_id), PLAYERS.c.session_id == _uuid(session_id), PLAYERS.c.is_active)
            .values(is_active=False, eliminated_in_round=round_number)
            .returning(PLAYERS.c.id)
        ).first()
        if updated is None:
            raise StateConflict("That player is not active.")

    # ---- votes ----

    def round_votes(self, session_id: str, round_number: int) -> dict[str, str]:
        rows = self._run(select(VOTES.c.voter_player_id, VOTES.c.target_player_id)
                         .where(VOTES.c.session_id == _uuid(session_id), VOTES.c.round_number == round_number)).all()
        return {str(r.voter_player_id): str(r.target_player_id) for r in rows}

    def record_vote(self, session_id: str, round_number: int, voter_id: str, target_id: str) -> None:
        self._run(insert(VOTES).values(session_id=_uuid(session_id), round_number=round_number,
                                       voter_player_id=_uuid(voter_id), target_player_id=_uuid(target_id)))

    def record_round_outcome(self, session_id: str, round_number: int, votes_cast: int,
                             eliminated_player_id: str | None) -> None:
        self._run(insert(OUTCOMES).values(
            session_id=_uuid(session_id), round_number=round_number, votes_cast=votes_cast,
            eliminated_player_id=_uuid(eliminated_player_id) if eliminated_player_id else None))

    def latest_round_outcome(self, session_id: str) -> RoundOutcomeRecord | None:
        row = self._run(select(OUTCOMES.c.round_number, OUTCOMES.c.votes_cast, OUTCOMES.c.eliminated_player_id)
                        .where(OUTCOMES.c.session_id == _uuid(session_id))
                        .order_by(OUTCOMES.c.round_number.desc()).limit(1)).first()
        if row is None:
            return None
        eliminated = row.eliminated_player_id
        return RoundOutcomeRecord(row.round_number, row.votes_cast, str(eliminated) if eliminated else None)

    # ---- sabotage ----

    def sabotage_history(self, session_id: str) -> dict[int, SabotageAction]:
        rows = self._run(select(SABOTAGE.c.round_number, SABOTAGE.c.action)
                         .where(SABOTAGE.c.session_id == _uuid(session_id))).all()
        return {r.round_number: SabotageAction(r.action) for r in rows}

    def record_sabotage(self, session_id: str, round_number: int, action: SabotageAction, actor_id: str) -> None:
        self._run(insert(SABOTAGE).values(session_id=_uuid(session_id), round_number=round_number,
                                          action=SabotageAction(action).value, actor_player_id=_uuid(actor_id)))


class PostgresGameRepository:
    """Give this to Jiya's GameService: GameService(PostgresGameRepository(engine), timings=...)."""

    def __init__(self, engine: Engine) -> None:
        self._engine = engine

    @contextmanager
    def transaction(self) -> Iterator[PostgresGameTransaction]:
        try:
            conn = self._engine.connect()
        except SQLAlchemyError as exc:
            raise RepositoryError("Could not connect to the database.") from exc
        try:
            trans = conn.begin()
            try:
                yield PostgresGameTransaction(conn)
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
