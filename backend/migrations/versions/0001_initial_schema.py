"""Initial schema: the 7 CodeMafia tables.

Revision ID: 0001
Revises: (none, this is the first migration)

upgrade()   builds all 7 tables with their rules (constraints).
downgrade() removes them again, in reverse order, so the database can be reset cleanly.

Every name is wrapped in op.f(...) which means "use this exact name". The names match
the naming pattern in backend/app/db/base.py, so the models and this file agree.
Sabotage is NOT here on purpose: it will be its own migration (0002) once Michael
confirms what he needs.
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0001"
down_revision = None
branch_labels = None
depends_on = None

UUID = postgresql.UUID(as_uuid=True)
JSONB = postgresql.JSONB()
TS = sa.DateTime(timezone=True)

PHASES = "('WAITING', 'SABOTAGE', 'CHALLENGE', 'DISCUSSION', 'VOTING', 'ROUND_RESULTS', 'GAME_OVER')"
ROLES = "('MAFIA', 'DETECTIVE', 'HACKER', 'CIVILIAN')"


def uuid_pk():
    return sa.Column("id", UUID, primary_key=True, server_default=sa.text("gen_random_uuid()"))


def now_column(name):
    return sa.Column(name, TS, nullable=False, server_default=sa.func.now())


def upgrade() -> None:
    # gen_random_uuid() is built into PostgreSQL 13+, so no extension is needed.

    op.create_table(
        "sessions",
        uuid_pk(),
        sa.Column("room_code", sa.String(6), nullable=False),
        sa.Column("phase", sa.String(20), nullable=False, server_default="WAITING"),
        sa.Column("current_round", sa.SmallInteger(), nullable=False, server_default="0"),
        sa.Column("phase_started_at", TS, nullable=True),
        sa.Column("phase_deadline", TS, nullable=True),
        now_column("created_at"),
        sa.Column("started_at", TS, nullable=True),
        sa.Column("ended_at", TS, nullable=True),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_sessions")),
        sa.UniqueConstraint("room_code", name=op.f("uq_sessions_room_code")),
        sa.CheckConstraint("room_code ~ '^[A-Z0-9]{6}$'", name=op.f("ck_sessions_room_code_format")),
        sa.CheckConstraint(f"phase IN {PHASES}", name=op.f("ck_sessions_phase_valid")),
        sa.CheckConstraint("current_round BETWEEN 0 AND 5", name=op.f("ck_sessions_round_range")),
        sa.CheckConstraint("(phase = 'WAITING') = (current_round = 0)",
                           name=op.f("ck_sessions_waiting_means_round_zero")),
    )

    op.create_table(
        "players",
        uuid_pk(),
        sa.Column("session_id", UUID, nullable=False),
        sa.Column("display_name", sa.String(40), nullable=False),
        sa.Column("token_hash", sa.CHAR(64), nullable=False),
        sa.Column("is_host", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("eliminated_in_round", sa.SmallInteger(), nullable=True),
        now_column("joined_at"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_players")),
        sa.ForeignKeyConstraint(["session_id"], ["sessions.id"], ondelete="CASCADE",
                                name=op.f("fk_players_session_id_sessions")),
        sa.UniqueConstraint("token_hash", name=op.f("uq_players_token_hash")),
        sa.UniqueConstraint("session_id", "id", name=op.f("uq_players_session_id_id")),
        sa.CheckConstraint("char_length(btrim(display_name)) BETWEEN 1 AND 40",
                           name=op.f("ck_players_display_name_length")),
        sa.CheckConstraint("token_hash ~ '^[0-9a-f]{64}$'", name=op.f("ck_players_token_hash_format")),
        sa.CheckConstraint("eliminated_in_round IS NULL OR eliminated_in_round BETWEEN 3 AND 5",
                           name=op.f("ck_players_elimination_round_range")),
        sa.CheckConstraint("is_active = (eliminated_in_round IS NULL)",
                           name=op.f("ck_players_active_matches_elimination")),
    )
    op.create_index(op.f("ix_players_session_id"), "players", ["session_id"])
    op.create_index(op.f("uq_players_one_host_per_session"), "players", ["session_id"],
                    unique=True, postgresql_where=sa.text("is_host"))

    op.create_table(
        "role_assignments",
        uuid_pk(),
        sa.Column("session_id", UUID, nullable=False),
        sa.Column("player_id", UUID, nullable=False),
        sa.Column("role", sa.String(10), nullable=False),
        now_column("assigned_at"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_role_assignments")),
        sa.ForeignKeyConstraint(["session_id"], ["sessions.id"], ondelete="CASCADE",
                                name=op.f("fk_role_assignments_session_id_sessions")),
        sa.ForeignKeyConstraint(["session_id", "player_id"], ["players.session_id", "players.id"],
                                ondelete="CASCADE",
                                name=op.f("fk_role_assignments_session_id_player_id_players")),
        sa.UniqueConstraint("player_id", name=op.f("uq_role_assignments_player_id")),
        sa.UniqueConstraint("session_id", "role", name=op.f("uq_role_assignments_session_id_role")),
        sa.CheckConstraint(f"role IN {ROLES}", name=op.f("ck_role_assignments_role_valid")),
    )

    op.create_table(
        "challenges",
        uuid_pk(),
        sa.Column("label", sa.String(10), nullable=False),
        sa.Column("kind", sa.String(10), nullable=False),
        sa.Column("category", sa.String(30), nullable=False),
        sa.Column("round_number", sa.SmallInteger(), nullable=False),
        sa.Column("title", sa.String(80), nullable=False),
        sa.Column("prompt", sa.Text(), nullable=False),
        sa.Column("background", sa.Text(), nullable=True),
        sa.Column("code", sa.Text(), nullable=True),
        sa.Column("answer_type", sa.String(10), nullable=False),
        sa.Column("options", JSONB, nullable=True),
        sa.Column("accepted_answers", JSONB, nullable=False),
        sa.Column("hint", sa.Text(), nullable=False),
        sa.Column("explanation", sa.Text(), nullable=False),
        sa.Column("difficulty", sa.String(10), nullable=False),
        sa.Column("est_solve_seconds", sa.Integer(), nullable=False),
        sa.Column("time_limit_seconds", sa.Integer(), nullable=True),
        now_column("created_at"),
        now_column("updated_at"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_challenges")),
        sa.UniqueConstraint("label", name=op.f("uq_challenges_label")),
        sa.UniqueConstraint("kind", "round_number", name=op.f("uq_challenges_kind_round_number")),
        sa.CheckConstraint("label ~ '^[CE][0-9]+$'", name=op.f("ck_challenges_label_format")),
        sa.CheckConstraint("kind IN ('CODING', 'ESCAPE')", name=op.f("ck_challenges_kind_valid")),
        sa.CheckConstraint("answer_type IN ('NUMBER', 'CHOICE', 'TEXT')",
                           name=op.f("ck_challenges_answer_type_valid")),
        sa.CheckConstraint("difficulty IN ('EASY', 'MEDIUM', 'HARD')",
                           name=op.f("ck_challenges_difficulty_valid")),
        sa.CheckConstraint("round_number BETWEEN 1 AND 5", name=op.f("ck_challenges_round_range")),
        sa.CheckConstraint("est_solve_seconds > 0", name=op.f("ck_challenges_est_positive")),
        sa.CheckConstraint("time_limit_seconds IS NULL OR time_limit_seconds > 0",
                           name=op.f("ck_challenges_limit_positive")),
        sa.CheckConstraint("kind <> 'ESCAPE' OR answer_type = 'CHOICE'",
                           name=op.f("ck_challenges_escape_is_choice")),
        sa.CheckConstraint("kind <> 'CODING' OR answer_type IN ('NUMBER', 'CHOICE')",
                           name=op.f("ck_challenges_coding_answer_type")),
        sa.CheckConstraint("(answer_type = 'CHOICE') = (options IS NOT NULL)",
                           name=op.f("ck_challenges_options_only_for_choice")),
        sa.CheckConstraint("options IS NULL OR jsonb_typeof(options) = 'array'",
                           name=op.f("ck_challenges_options_is_list")),
        sa.CheckConstraint(
            "jsonb_typeof(accepted_answers) = 'array' AND jsonb_array_length(accepted_answers) > 0",
            name=op.f("ck_challenges_has_accepted_answers")),
    )

    op.create_table(
        "attempts",
        uuid_pk(),
        sa.Column("session_id", UUID, nullable=False),
        sa.Column("player_id", UUID, nullable=False),
        sa.Column("challenge_id", UUID, nullable=False),
        sa.Column("round_number", sa.SmallInteger(), nullable=False),
        sa.Column("submitted_answer", sa.Text(), nullable=False),
        sa.Column("is_correct", sa.Boolean(), nullable=False),
        sa.Column("counts_toward_progress", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("penalty_seconds", sa.SmallInteger(), nullable=False, server_default="0"),
        sa.Column("seconds_into_phase", sa.Integer(), nullable=True),
        now_column("submitted_at"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_attempts")),
        sa.ForeignKeyConstraint(["session_id"], ["sessions.id"], ondelete="CASCADE",
                                name=op.f("fk_attempts_session_id_sessions")),
        sa.ForeignKeyConstraint(["session_id", "player_id"], ["players.session_id", "players.id"],
                                ondelete="CASCADE", name=op.f("fk_attempts_session_id_player_id_players")),
        sa.ForeignKeyConstraint(["challenge_id"], ["challenges.id"], ondelete="RESTRICT",
                                name=op.f("fk_attempts_challenge_id_challenges")),
        sa.CheckConstraint("round_number BETWEEN 1 AND 5", name=op.f("ck_attempts_round_range")),
        sa.CheckConstraint("char_length(submitted_answer) BETWEEN 1 AND 500",
                           name=op.f("ck_attempts_answer_length")),
        sa.CheckConstraint("NOT counts_toward_progress OR is_correct",
                           name=op.f("ck_attempts_only_correct_counts")),
        sa.CheckConstraint("penalty_seconds >= 0", name=op.f("ck_attempts_penalty_not_negative")),
        sa.CheckConstraint("NOT is_correct OR penalty_seconds = 0",
                           name=op.f("ck_attempts_no_penalty_when_correct")),
        sa.CheckConstraint("seconds_into_phase IS NULL OR seconds_into_phase >= 0",
                           name=op.f("ck_attempts_seconds_not_negative")),
    )
    op.create_index(op.f("uq_attempts_one_counted_solve"), "attempts", ["session_id", "challenge_id"],
                    unique=True, postgresql_where=sa.text("counts_toward_progress"))
    op.create_index(op.f("ix_attempts_player_challenge"), "attempts",
                    ["session_id", "player_id", "challenge_id"])

    op.create_table(
        "votes",
        uuid_pk(),
        sa.Column("session_id", UUID, nullable=False),
        sa.Column("round_number", sa.SmallInteger(), nullable=False),
        sa.Column("voter_player_id", UUID, nullable=False),
        sa.Column("target_player_id", UUID, nullable=False),
        now_column("cast_at"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_votes")),
        sa.ForeignKeyConstraint(["session_id"], ["sessions.id"], ondelete="CASCADE",
                                name=op.f("fk_votes_session_id_sessions")),
        sa.ForeignKeyConstraint(["session_id", "voter_player_id"], ["players.session_id", "players.id"],
                                ondelete="CASCADE", name=op.f("fk_votes_session_id_voter_player_id_players")),
        sa.ForeignKeyConstraint(["session_id", "target_player_id"], ["players.session_id", "players.id"],
                                ondelete="CASCADE", name=op.f("fk_votes_session_id_target_player_id_players")),
        sa.UniqueConstraint("session_id", "round_number", "voter_player_id",
                            name=op.f("uq_votes_session_id_round_number_voter_player_id")),
        sa.CheckConstraint("round_number BETWEEN 1 AND 5", name=op.f("ck_votes_round_range")),
    )

    op.create_table(
        "results",
        uuid_pk(),
        sa.Column("session_id", UUID, nullable=True),
        sa.Column("room_code", sa.String(6), nullable=False),
        sa.Column("winner", sa.String(10), nullable=False),
        sa.Column("win_reason", sa.String(30), nullable=False),
        sa.Column("rounds_played", sa.SmallInteger(), nullable=False),
        sa.Column("challenges_solved", sa.SmallInteger(), nullable=False),
        sa.Column("players_snapshot", JSONB, nullable=False),
        sa.Column("started_at", TS, nullable=True),
        now_column("ended_at"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_results")),
        sa.ForeignKeyConstraint(["session_id"], ["sessions.id"], ondelete="SET NULL",
                                name=op.f("fk_results_session_id_sessions")),
        sa.UniqueConstraint("session_id", name=op.f("uq_results_session_id")),
        sa.CheckConstraint("winner IN ('NON_MAFIA', 'MAFIA')", name=op.f("ck_results_winner_valid")),
        sa.CheckConstraint(
            "win_reason IN ('ESCAPED', 'MAFIA_ELIMINATED', 'ROUND_LIMIT', 'MAFIA_PARITY')",
            name=op.f("ck_results_win_reason_valid")),
        sa.CheckConstraint("(winner = 'NON_MAFIA') = (win_reason IN ('ESCAPED', 'MAFIA_ELIMINATED'))",
                           name=op.f("ck_results_reason_matches_winner")),
        sa.CheckConstraint("win_reason <> 'ESCAPED' OR challenges_solved >= 8",
                           name=op.f("ck_results_escape_needs_eight")),
        sa.CheckConstraint("rounds_played BETWEEN 1 AND 5", name=op.f("ck_results_rounds_range")),
        sa.CheckConstraint("challenges_solved BETWEEN 0 AND 10", name=op.f("ck_results_solved_range")),
        sa.CheckConstraint("jsonb_typeof(players_snapshot) = 'array'",
                           name=op.f("ck_results_snapshot_is_list")),
    )


def downgrade() -> None:
    # Reverse order: tables that point at others are removed first.
    op.drop_table("results")
    op.drop_table("votes")
    op.drop_table("attempts")
    op.drop_table("challenges")
    op.drop_table("role_assignments")
    op.drop_table("players")
    op.drop_table("sessions")
