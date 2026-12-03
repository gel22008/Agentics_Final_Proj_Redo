"""Round engine support (Week 3/4): what Jiya's round engine needs from the database.

Revision ID: 0002
Revises: 0001

The team added the same things in its raw-SQL migration 003_round_engine (+ 004_final_scores).
The database is Gabriella's task (tracker CM-11-GA-1), so the redo adds them here, in Alembic,
with the same meaning:

  sessions.state_version   goes up by 1 on every change (tabs can ignore older snapshots)
  players.last_seen_at     last time a player's tab checked in ("connected" dot)
  sabotage_actions         one Mafia sabotage per round at most
  round_outcomes           how each round's vote ended
  final_scores             each player's score for a finished game

Already in 0001 (the team added them in 003): sessions.phase_started_at,
sessions.phase_deadline, players.eliminated_in_round. One timer column on purpose: during
CHALLENGE, sessions.phase_deadline is the shared challenge timer (the team's original Week 2
kept it in a separate challenge_timers table).
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None

UUID = postgresql.UUID(as_uuid=True)
TS = sa.DateTime(timezone=True)


def uuid_pk():
    return sa.Column("id", UUID, primary_key=True, server_default=sa.text("gen_random_uuid()"))


def now_column(name):
    return sa.Column(name, TS, nullable=False, server_default=sa.func.now())


def upgrade() -> None:
    op.add_column("sessions", sa.Column("state_version", sa.Integer(), nullable=False, server_default="0"))
    op.create_check_constraint(op.f("ck_sessions_state_version_not_negative"), "sessions", "state_version >= 0")
    op.add_column("players", sa.Column("last_seen_at", TS, nullable=True))

    op.create_table(
        "sabotage_actions",
        uuid_pk(),
        sa.Column("session_id", UUID, nullable=False),
        sa.Column("round_number", sa.SmallInteger(), nullable=False),
        sa.Column("action", sa.String(20), nullable=False),
        sa.Column("actor_player_id", UUID, nullable=False),
        now_column("created_at"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_sabotage_actions")),
        sa.ForeignKeyConstraint(["session_id"], ["sessions.id"], ondelete="CASCADE",
                                name=op.f("fk_sabotage_actions_session_id_sessions")),
        sa.ForeignKeyConstraint(["session_id", "actor_player_id"], ["players.session_id", "players.id"],
                                ondelete="CASCADE",
                                name=op.f("fk_sabotage_actions_session_id_actor_player_id_players")),
        sa.UniqueConstraint("session_id", "round_number",
                            name=op.f("uq_sabotage_actions_session_id_round_number")),
        sa.CheckConstraint("round_number BETWEEN 1 AND 5", name=op.f("ck_sabotage_actions_round_range")),
        sa.CheckConstraint("action IN ('HIDE_CLUE', 'REDUCE_TIME')", name=op.f("ck_sabotage_actions_action_valid")),
    )

    op.create_table(
        "round_outcomes",
        uuid_pk(),
        sa.Column("session_id", UUID, nullable=False),
        sa.Column("round_number", sa.SmallInteger(), nullable=False),
        sa.Column("votes_cast", sa.SmallInteger(), nullable=False),
        sa.Column("eliminated_player_id", UUID, nullable=True),
        now_column("resolved_at"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_round_outcomes")),
        sa.ForeignKeyConstraint(["session_id"], ["sessions.id"], ondelete="CASCADE",
                                name=op.f("fk_round_outcomes_session_id_sessions")),
        sa.ForeignKeyConstraint(["session_id", "eliminated_player_id"], ["players.session_id", "players.id"],
                                ondelete="CASCADE",
                                name=op.f("fk_round_outcomes_session_id_eliminated_player_id_players")),
        sa.UniqueConstraint("session_id", "round_number", name=op.f("uq_round_outcomes_session_id_round_number")),
        sa.CheckConstraint("round_number BETWEEN 1 AND 5", name=op.f("ck_round_outcomes_round_range")),
        sa.CheckConstraint("votes_cast BETWEEN 0 AND 4", name=op.f("ck_round_outcomes_votes_range")),
        sa.CheckConstraint("eliminated_player_id IS NULL OR round_number >= 3",
                           name=op.f("ck_round_outcomes_elimination_from_round_3")),
    )

    op.create_table(
        "final_scores",
        uuid_pk(),
        sa.Column("result_id", UUID, nullable=False),
        sa.Column("player_id", UUID, nullable=False),
        sa.Column("score", sa.Integer(), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_final_scores")),
        sa.ForeignKeyConstraint(["result_id"], ["results.id"], ondelete="CASCADE",
                                name=op.f("fk_final_scores_result_id_results")),
        sa.UniqueConstraint("result_id", "player_id", name=op.f("uq_final_scores_result_id_player_id")),
        sa.CheckConstraint("score >= 0", name=op.f("ck_final_scores_score_not_negative")),
    )


def downgrade() -> None:
    op.drop_table("final_scores")
    op.drop_table("round_outcomes")
    op.drop_table("sabotage_actions")
    op.drop_column("players", "last_seen_at")
    op.drop_constraint(op.f("ck_sessions_state_version_not_negative"), "sessions", type_="check")
    op.drop_column("sessions", "state_version")
