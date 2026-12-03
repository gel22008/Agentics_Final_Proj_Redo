"""The tables, written as SQLAlchemy models (Python classes that match the tables).

Migration 0001 = the original 7 tables. Migration 0002 (Week 3/4) adds what Jiya's round
engine needs: sessions.state_version, players.last_seen_at, and the tables sabotage_actions,
round_outcomes and final_scores (marked "0002" below).

The real tables are created by the Alembic migration in backend/migrations/versions/.
These classes must describe the SAME tables; tests/test_models_match_migration.py checks that.

Every table uses a UUID "id" (agreed with Jiya).
Who mainly uses each table:
  sessions          -> everyone (Jiya: rooms; Priyanshi: phase/round engine)
  players           -> Jiya (join/host), Priyanshi (eliminations)
  role_assignments  -> Jiya (secret roles)
  challenges        -> Gabriella
  attempts          -> Gabriella (answers, progress, penalties)
  votes             -> Priyanshi
  results           -> Michael (match summary / history)
"""

import uuid
from datetime import datetime

from sqlalchemy import (
    CHAR, Boolean, CheckConstraint, DateTime, ForeignKey, ForeignKeyConstraint,
    Index, Integer, SmallInteger, String, Text, UniqueConstraint, func, text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from backend.app.db.base import Base
from backend.app.db.enums import (
    ANSWER_TYPES, CHALLENGE_KINDS, DIFFICULTIES, PHASES, ROLES, SABOTAGE_ACTIONS, WIN_REASONS, WINNERS,
    sql_in,
)


def uuid_pk() -> Mapped[uuid.UUID]:
    return mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4,
                         server_default=text("gen_random_uuid()"))


def timestamp_column() -> Mapped[datetime]:
    return mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class GameSession(Base):
    """One game room. ("Session" is already a SQLAlchemy word, so the class is GameSession.)"""

    __tablename__ = "sessions"

    id: Mapped[uuid.UUID] = uuid_pk()
    room_code: Mapped[str] = mapped_column(String(6), nullable=False, unique=True)
    phase: Mapped[str] = mapped_column(String(20), nullable=False, server_default="WAITING")
    current_round: Mapped[int] = mapped_column(SmallInteger, nullable=False, server_default="0")
    # When the current phase started / must end. Works for EVERY phase, not just challenges.
    # Lengths are not decided yet, so these stay empty until the phase engine sets them.
    phase_started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    phase_deadline: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = timestamp_column()
    # Set when the host starts the game (Jiya: creation/start/completion times).
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # 0002: goes up by 1 on every change, so a tab can tell an old snapshot from a new one.
    # (One timer column on purpose: during CHALLENGE, phase_deadline IS the shared challenge timer.)
    state_version: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")

    __table_args__ = (
        CheckConstraint("state_version >= 0", name="state_version_not_negative"),
        CheckConstraint("room_code ~ '^[A-Z0-9]{6}$'", name="room_code_format"),
        CheckConstraint(sql_in("phase", PHASES), name="phase_valid"),
        CheckConstraint("current_round BETWEEN 0 AND 5", name="round_range"),
        # WAITING is the only phase with round 0 (before the game starts).
        CheckConstraint("(phase = 'WAITING') = (current_round = 0)", name="waiting_means_round_zero"),
    )


class Player(Base):
    __tablename__ = "players"

    id: Mapped[uuid.UUID] = uuid_pk()
    session_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("sessions.id", ondelete="CASCADE"), nullable=False, index=True)
    display_name: Mapped[str] = mapped_column(String(40), nullable=False)
    # Only the HASH of the player's secret token is stored, never the token itself (agreed with Jiya).
    token_hash: Mapped[str] = mapped_column(CHAR(64), nullable=False, unique=True)
    is_host: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default=text("false"))
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default=text("true"))
    eliminated_in_round: Mapped[int | None] = mapped_column(SmallInteger)
    joined_at: Mapped[datetime] = timestamp_column()
    # 0002: the last time this player's tab checked in. Jiya's game screen shows a player as
    # "disconnected" when this is more than ~10 seconds old.
    last_seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    __table_args__ = (
        # Lets other tables point at "this player IN this room" (see role_assignments/attempts/votes).
        UniqueConstraint("session_id", "id"),
        CheckConstraint("char_length(btrim(display_name)) BETWEEN 1 AND 40", name="display_name_length"),
        CheckConstraint("token_hash ~ '^[0-9a-f]{64}$'", name="token_hash_format"),
        # Eliminations only happen from round 3 on (proposal).
        CheckConstraint("eliminated_in_round IS NULL OR eliminated_in_round BETWEEN 3 AND 5",
                        name="elimination_round_range"),
        CheckConstraint("is_active = (eliminated_in_round IS NULL)", name="active_matches_elimination"),
        # At most one host per room.
        Index("uq_players_one_host_per_session", "session_id", unique=True,
              postgresql_where=text("is_host")),
    )


class RoleAssignment(Base):
    __tablename__ = "role_assignments"

    id: Mapped[uuid.UUID] = uuid_pk()
    session_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("sessions.id", ondelete="CASCADE"), nullable=False)
    player_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False, unique=True)
    role: Mapped[str] = mapped_column(String(10), nullable=False)
    assigned_at: Mapped[datetime] = timestamp_column()

    __table_args__ = (
        CheckConstraint(sql_in("role", ROLES), name="role_valid"),
        # Each role at most once per room -> never two Mafia.
        # ("At least once" needs a trigger; on hold until we talk to Jiya.)
        UniqueConstraint("session_id", "role"),
        # The player must belong to THIS room.
        ForeignKeyConstraint(["session_id", "player_id"], ["players.session_id", "players.id"],
                             ondelete="CASCADE"),
    )


class Challenge(Base):
    __tablename__ = "challenges"

    # Set by the seed script from the label (same UUID on every computer).
    id: Mapped[uuid.UUID] = uuid_pk()
    label: Mapped[str] = mapped_column(String(10), nullable=False, unique=True)  # "C1", "E10"...
    kind: Mapped[str] = mapped_column(String(10), nullable=False)
    category: Mapped[str] = mapped_column(String(30), nullable=False)
    round_number: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    title: Mapped[str] = mapped_column(String(80), nullable=False)
    prompt: Mapped[str] = mapped_column(Text, nullable=False)
    background: Mapped[str | None] = mapped_column(Text)
    code: Mapped[str | None] = mapped_column(Text)
    answer_type: Mapped[str] = mapped_column(String(10), nullable=False)
    # none_as_null: Python None becomes a real SQL NULL (not the JSON value null).
    options: Mapped[list | None] = mapped_column(JSONB(none_as_null=True))
    # PRIVATE: never send to players. Use backend.app.challenges.public instead.
    accepted_answers: Mapped[list] = mapped_column(JSONB, nullable=False)
    hint: Mapped[str] = mapped_column(Text, nullable=False)              # can be hidden by sabotage
    explanation: Mapped[str] = mapped_column(Text, nullable=False)       # shown only after it closes
    difficulty: Mapped[str] = mapped_column(String(10), nullable=False)
    est_solve_seconds: Mapped[int] = mapped_column(Integer, nullable=False)
    time_limit_seconds: Mapped[int | None] = mapped_column(Integer)      # NOT decided yet -> empty
    created_at: Mapped[datetime] = timestamp_column()
    updated_at: Mapped[datetime] = timestamp_column()

    __table_args__ = (
        CheckConstraint("label ~ '^[CE][0-9]+$'", name="label_format"),
        CheckConstraint(sql_in("kind", CHALLENGE_KINDS), name="kind_valid"),
        CheckConstraint(sql_in("answer_type", ANSWER_TYPES), name="answer_type_valid"),
        CheckConstraint(sql_in("difficulty", DIFFICULTIES), name="difficulty_valid"),
        CheckConstraint("round_number BETWEEN 1 AND 5", name="round_range"),
        CheckConstraint("est_solve_seconds > 0", name="est_positive"),
        CheckConstraint("time_limit_seconds IS NULL OR time_limit_seconds > 0", name="limit_positive"),
        # Escape puzzles are always multiple choice; coding is a number or multiple choice.
        CheckConstraint("kind <> 'ESCAPE' OR answer_type = 'CHOICE'", name="escape_is_choice"),
        CheckConstraint("kind <> 'CODING' OR answer_type IN ('NUMBER', 'CHOICE')", name="coding_answer_type"),
        # Multiple choice must have options; other types must not.
        CheckConstraint("(answer_type = 'CHOICE') = (options IS NOT NULL)", name="options_only_for_choice"),
        CheckConstraint("options IS NULL OR jsonb_typeof(options) = 'array'", name="options_is_list"),
        CheckConstraint("jsonb_typeof(accepted_answers) = 'array' AND jsonb_array_length(accepted_answers) > 0",
                        name="has_accepted_answers"),
        # One coding + one escape per round.
        UniqueConstraint("kind", "round_number"),
    )


class Attempt(Base):
    """Every answer anyone submits. Nothing is ever thrown away."""

    __tablename__ = "attempts"

    id: Mapped[uuid.UUID] = uuid_pk()
    session_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("sessions.id", ondelete="CASCADE"), nullable=False)
    player_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    # RESTRICT: a challenge that has been answered can't be deleted (keeps history honest).
    challenge_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("challenges.id", ondelete="RESTRICT"), nullable=False)
    round_number: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    submitted_answer: Mapped[str] = mapped_column(Text, nullable=False)
    is_correct: Mapped[bool] = mapped_column(Boolean, nullable=False)
    # True for exactly ONE correct attempt per challenge per game: the one that moved progress.
    # If two players are both right, both rows say is_correct=True, only one says this is True.
    counts_toward_progress: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default=text("false"))
    penalty_seconds: Mapped[int] = mapped_column(SmallInteger, nullable=False, server_default="0")
    # How far into the phase this answer came in -> real solve times for playtesting.
    seconds_into_phase: Mapped[int | None] = mapped_column(Integer)
    submitted_at: Mapped[datetime] = timestamp_column()

    __table_args__ = (
        ForeignKeyConstraint(["session_id", "player_id"], ["players.session_id", "players.id"],
                             ondelete="CASCADE"),
        CheckConstraint("round_number BETWEEN 1 AND 5", name="round_range"),
        CheckConstraint("char_length(submitted_answer) BETWEEN 1 AND 500", name="answer_length"),
        CheckConstraint("NOT counts_toward_progress OR is_correct", name="only_correct_counts"),
        CheckConstraint("penalty_seconds >= 0", name="penalty_not_negative"),
        CheckConstraint("NOT is_correct OR penalty_seconds = 0", name="no_penalty_when_correct"),
        CheckConstraint("seconds_into_phase IS NULL OR seconds_into_phase >= 0", name="seconds_not_negative"),
        # A challenge can move progress only ONCE per game.
        Index("uq_attempts_one_counted_solve", "session_id", "challenge_id", unique=True,
              postgresql_where=text("counts_toward_progress")),
        # Fast lookups for "how many tries has this player used on this challenge?"
        Index("ix_attempts_player_challenge", "session_id", "player_id", "challenge_id"),
    )


class Vote(Base):
    __tablename__ = "votes"

    id: Mapped[uuid.UUID] = uuid_pk()
    session_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("sessions.id", ondelete="CASCADE"), nullable=False)
    round_number: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    voter_player_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    target_player_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    cast_at: Mapped[datetime] = timestamp_column()

    __table_args__ = (
        CheckConstraint("round_number BETWEEN 1 AND 5", name="round_range"),
        # One vote per player per round.
        UniqueConstraint("session_id", "round_number", "voter_player_id"),
        # Voter and target must both be in THIS room.
        ForeignKeyConstraint(["session_id", "voter_player_id"], ["players.session_id", "players.id"],
                             ondelete="CASCADE"),
        ForeignKeyConstraint(["session_id", "target_player_id"], ["players.session_id", "players.id"],
                             ondelete="CASCADE"),
        # NOTE: self-voting is NOT blocked: Priyanshi hasn't decided yet.
    )


class MatchResult(Base):
    """A finished game. Kept forever, even if the room (session) is deleted."""

    __tablename__ = "results"

    id: Mapped[uuid.UUID] = uuid_pk()
    # SET NULL: deleting a finished room keeps its result, just without the link.
    session_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("sessions.id", ondelete="SET NULL"), unique=True)
    room_code: Mapped[str] = mapped_column(String(6), nullable=False)  # copied so history still shows it
    winner: Mapped[str] = mapped_column(String(10), nullable=False)
    win_reason: Mapped[str] = mapped_column(String(30), nullable=False)
    rounds_played: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    challenges_solved: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    # [{"player_id": ..., "display_name": ..., "role": ..., "eliminated_in_round": ..., "score": ...}, ...]
    # player_id because API.md's results list players by player_id.
    players_snapshot: Mapped[list] = mapped_column(JSONB, nullable=False)
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    ended_at: Mapped[datetime] = timestamp_column()

    __table_args__ = (
        CheckConstraint(sql_in("winner", WINNERS), name="winner_valid"),
        CheckConstraint(sql_in("win_reason", WIN_REASONS), name="win_reason_valid"),
        # The reason has to match the winning side.
        CheckConstraint(
            "(winner = 'NON_MAFIA') = (win_reason IN ('ESCAPED', 'MAFIA_ELIMINATED'))",
            name="reason_matches_winner"),
        CheckConstraint("win_reason <> 'ESCAPED' OR challenges_solved >= 8", name="escape_needs_eight"),
        CheckConstraint("rounds_played BETWEEN 1 AND 5", name="rounds_range"),
        CheckConstraint("challenges_solved BETWEEN 0 AND 10", name="solved_range"),
        CheckConstraint("jsonb_typeof(players_snapshot) = 'array'", name="snapshot_is_list"),
    )


class SabotageActionRow(Base):
    """0002: one Mafia sabotage per round at most (Michael's rules: 3 per game, 1 per round)."""

    __tablename__ = "sabotage_actions"

    id: Mapped[uuid.UUID] = uuid_pk()
    session_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("sessions.id", ondelete="CASCADE"), nullable=False)
    round_number: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    action: Mapped[str] = mapped_column(String(20), nullable=False)
    actor_player_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    created_at: Mapped[datetime] = timestamp_column()

    __table_args__ = (
        UniqueConstraint("session_id", "round_number"),  # max 1 per round
        ForeignKeyConstraint(["session_id", "actor_player_id"], ["players.session_id", "players.id"],
                             ondelete="CASCADE"),
        CheckConstraint("round_number BETWEEN 1 AND 5", name="round_range"),
        CheckConstraint(sql_in("action", SABOTAGE_ACTIONS), name="action_valid"),
    )


class RoundOutcome(Base):
    """0002: how each round's vote ended (Jiya's engine writes one row per round)."""

    __tablename__ = "round_outcomes"

    id: Mapped[uuid.UUID] = uuid_pk()
    session_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("sessions.id", ondelete="CASCADE"), nullable=False)
    round_number: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    votes_cast: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    eliminated_player_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    resolved_at: Mapped[datetime] = timestamp_column()

    __table_args__ = (
        UniqueConstraint("session_id", "round_number"),
        ForeignKeyConstraint(["session_id", "eliminated_player_id"], ["players.session_id", "players.id"],
                             ondelete="CASCADE"),
        CheckConstraint("round_number BETWEEN 1 AND 5", name="round_range"),
        CheckConstraint("votes_cast BETWEEN 0 AND 4", name="votes_range"),
        CheckConstraint("eliminated_player_id IS NULL OR round_number >= 3", name="elimination_from_round_3"),
    )


class FinalScore(Base):
    """0002: each player's final score for a finished game (Michael's results show these).

    Rule (same as the team's): winning side +100, plus 10 per challenge that player solved
    (the counted solve). Calculated in Python in backend/app/db/scores.py.
    """

    __tablename__ = "final_scores"

    id: Mapped[uuid.UUID] = uuid_pk()
    result_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("results.id", ondelete="CASCADE"), nullable=False)
    # No link to players: results (and their scores) outlive the room, like players_snapshot.
    player_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    score: Mapped[int] = mapped_column(Integer, nullable=False)

    __table_args__ = (
        UniqueConstraint("result_id", "player_id"),
        CheckConstraint("score >= 0", name="score_not_negative"),
    )


ALL_TABLES = ("sessions", "players", "role_assignments", "challenges", "attempts", "votes", "results",
              "sabotage_actions", "round_outcomes", "final_scores")
