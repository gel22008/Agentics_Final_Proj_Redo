"""PostgreSQL adapter for Jiya's session feature.

Jiya's code (backend/app/sessions/repository.py) describes WHAT the session feature
needs from storage: create a room, join, look up a player by token hash, start the
game, and so on. This file is HOW it's done with our tables. Her service only ever
talks to these methods, so it never needs to know about SQL.

Rules from her docs/SESSION_INTEGRATION.md that this file follows:
  * Every operation happens inside repository.transaction(): commit on success,
    roll back on ANY error, and always give the connection back.
  * get_room(lock="exclusive") uses SELECT ... FOR UPDATE and lock="shared" uses
    FOR SHARE, so two joins (or a join and a start) can't both squeeze in at once.
  * Only the room-code unique rule becomes RoomCodeCollision; generated ID/token-hash
    rules become IdentityCollision; a failed "is it still WAITING?" check becomes
    StateConflict; any other database problem becomes RepositoryError.
    Our named constraints (uq_sessions_room_code, ...) make this exact.
  * No raw tokens, no answer keys, and no database error text reach the caller.

Mapping between her records and our tables:
  Room.host_player_id  <-> the player in that room with players.is_host = true
  Room.round           <-> sessions.current_round
  lifecycle status     <-> worked out from sessions.phase (WAITING = lobby,
                           GAME_OVER = finished, anything else = in progress)
"""

import uuid
from collections.abc import Iterator, Mapping, Sequence
from contextlib import contextmanager
from typing import Literal

from sqlalchemy import func, insert, select, update
from sqlalchemy.engine import Connection, Engine
from sqlalchemy.exc import IntegrityError, SQLAlchemyError

from backend.app.db.models import GameSession, Player as PlayerRow, RoleAssignment
from backend.app.sessions.repository import (
    IdentityCollision,
    Phase,
    Player,
    RepositoryError,
    Role,
    Room,
    RoomCodeCollision,
    StateConflict,
)

SESSIONS = GameSession.__table__
PLAYERS = PlayerRow.__table__
ROLES = RoleAssignment.__table__

ROOM_CODE_CONSTRAINTS = {"uq_sessions_room_code"}
IDENTITY_CONSTRAINTS = {"pk_sessions", "pk_players", "uq_players_token_hash", "pk_role_assignments"}


def _translate(exc: IntegrityError) -> RepositoryError:
    """Turn a database rule violation into one of Jiya's error types (no details leak)."""
    diag = getattr(exc.orig, "diag", None)
    name = getattr(diag, "constraint_name", None)
    if name in ROOM_CODE_CONSTRAINTS:
        return RoomCodeCollision("Room code already in use.")
    if name in IDENTITY_CONSTRAINTS:
        return IdentityCollision("Generated identity already in use.")
    return RepositoryError("The database rejected the change.")


def _uuid(value: str) -> uuid.UUID:
    try:
        return uuid.UUID(value)
    except (ValueError, TypeError, AttributeError) as exc:
        raise RepositoryError("Invalid identifier.") from exc


def _player(row) -> Player:
    return Player(
        player_id=str(row.id),
        session_id=str(row.session_id),
        display_name=row.display_name,
        token_hash=row.token_hash,
        is_active=row.is_active,
    )


class PostgresSessionTransaction:
    """One unit of work. Created only by PostgresSessionRepository.transaction()."""

    def __init__(self, conn: Connection) -> None:
        self._conn = conn

    def _run(self, statement, rows=None):
        try:
            return self._conn.execute(statement, rows) if rows is not None else self._conn.execute(statement)
        except IntegrityError as exc:
            raise _translate(exc) from exc
        except SQLAlchemyError as exc:
            raise RepositoryError("Database operation failed.") from exc

    # ----- rooms -----

    def create_room(self, room: Room, host: Player) -> None:
        if host.session_id != room.session_id or host.player_id != room.host_player_id:
            raise RepositoryError("The host must belong to the room being created.")
        self._run(insert(SESSIONS).values(
            id=_uuid(room.session_id), room_code=room.room_code,
            phase=Phase(room.phase).value, current_round=room.round,
        ))
        self._insert_player(host, is_host=True)

    def get_room(self, code: str, *, lock: Literal["shared", "exclusive"]) -> Room | None:
        if lock not in ("shared", "exclusive"):
            raise ValueError("lock must be 'shared' or 'exclusive'")
        # The lock is held until the transaction ends; we read AFTER getting it, so the data is fresh.
        stmt = (select(SESSIONS.c.id, SESSIONS.c.room_code, SESSIONS.c.phase, SESSIONS.c.current_round)
                .where(SESSIONS.c.room_code == code)
                .with_for_update(read=(lock == "shared")))
        row = self._run(stmt).first()
        if row is None:
            return None
        host_id = self._run(
            select(PLAYERS.c.id).where(PLAYERS.c.session_id == row.id, PLAYERS.c.is_host)
        ).scalar_one_or_none()
        if host_id is None:
            raise RepositoryError("Room has no host.")
        return Room(session_id=str(row.id), room_code=row.room_code, host_player_id=str(host_id),
                    phase=Phase(row.phase), round=row.current_round)

    # ----- players -----

    def _insert_player(self, player: Player, *, is_host: bool) -> None:
        self._run(insert(PLAYERS).values(
            id=_uuid(player.player_id), session_id=_uuid(player.session_id),
            display_name=player.display_name, token_hash=player.token_hash,
            is_host=is_host, is_active=player.is_active,
        ))

    def find_player_by_token_hash(self, digest: str) -> Player | None:
        row = self._run(select(PLAYERS).where(PLAYERS.c.token_hash == digest)).first()
        return _player(row) if row is not None else None

    def list_players(self, session_id: str) -> Sequence[Player]:
        # Stable order: join time, then id as a tie-breaker. Includes eliminated players.
        rows = self._run(
            select(PLAYERS).where(PLAYERS.c.session_id == _uuid(session_id))
            .order_by(PLAYERS.c.joined_at, PLAYERS.c.id)
        ).all()
        return [_player(r) for r in rows]

    def add_player(self, player: Player) -> None:
        self._insert_player(player, is_host=False)

    # ----- roles / start -----

    def get_roles(self, session_id: str) -> Mapping[str, Role]:
        rows = self._run(select(ROLES.c.player_id, ROLES.c.role)
                         .where(ROLES.c.session_id == _uuid(session_id))).all()
        return {str(r.player_id): Role(r.role) for r in rows}

    def get_player_role(self, session_id: str, player_id: str) -> Role | None:
        """Week 3: Jiya's Week 2 contract (private role reveal) reads ONE player's role."""
        role = self._run(select(ROLES.c.role).where(ROLES.c.session_id == _uuid(session_id),
                                                    ROLES.c.player_id == _uuid(player_id))).scalar_one_or_none()
        return Role(role) if role is not None else None

    def start_game(self, session_id: str, assignments: Mapping[str, Role]) -> None:
        sid = _uuid(session_id)
        if len(assignments) != len(Role) or {Role(r) for r in assignments.values()} != set(Role):
            raise RepositoryError("Starting needs exactly one of each role for four players.")
        existing = self._run(select(func.count()).select_from(ROLES).where(ROLES.c.session_id == sid)).scalar_one()
        if existing:
            raise StateConflict("Roles were already assigned.")
        # Conditional change: only a room that is STILL waiting can start.
        started = self._run(
            update(SESSIONS)
            .where(SESSIONS.c.id == sid, SESSIONS.c.phase == Phase.WAITING.value)
            .values(phase=Phase.SABOTAGE.value, current_round=1, started_at=func.now())
            # phase_started_at / phase_deadline are left to Priyanshi's phase engine.
            .returning(SESSIONS.c.id)
        ).first()
        if started is None:
            raise StateConflict("The room is not waiting to start.")
        self._run(insert(ROLES), [
            {"session_id": sid, "player_id": _uuid(pid), "role": Role(role).value}
            for pid, role in assignments.items()
        ])


def _quiet_rollback(trans) -> None:
    try:
        if trans.is_active:
            trans.rollback()
    except SQLAlchemyError:
        pass  # the connection is closed next anyway


class PostgresSessionRepository:
    """Give this to Jiya's SessionService: SessionService(PostgresSessionRepository(engine))."""

    def __init__(self, engine: Engine) -> None:
        self._engine = engine

    @contextmanager
    def transaction(self) -> Iterator[PostgresSessionTransaction]:
        try:
            conn = self._engine.connect()
        except SQLAlchemyError as exc:
            raise RepositoryError("Could not connect to the database.") from exc
        try:
            trans = conn.begin()
            try:
                yield PostgresSessionTransaction(conn)
            except BaseException:
                _quiet_rollback(trans)  # any error inside the block undoes everything
                raise
            try:
                trans.commit()  # a commit failure is raised BEFORE the with-block counts as a success
            except SQLAlchemyError as exc:
                _quiet_rollback(trans)
                raise RepositoryError("Could not save the change.") from exc
        finally:
            conn.close()  # always give the connection (and its locks) back
