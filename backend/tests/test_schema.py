"""REQUIRED TEST 1: all tables are created correctly by the Alembic migrations.

Week 1 (0001): the 7 original tables. Week 3/4 (0002): round-engine support
(state_version, last_seen_at, sabotage_actions, round_outcomes, final_scores).

Why: a missing column or rule doesn't crash anything. It quietly lets bad data in,
and a teammate finds out weeks later. Checking the real database (not the Python
models) proves the migration itself built what we designed.
"""

from sqlalchemy import inspect

EXPECTED_COLUMNS = {
    "sessions": {"id", "room_code", "phase", "current_round", "phase_started_at", "phase_deadline",
                 "created_at", "started_at", "ended_at", "state_version"},
    "players": {"id", "session_id", "display_name", "token_hash", "is_host", "is_active",
                "eliminated_in_round", "joined_at", "last_seen_at"},
    "role_assignments": {"id", "session_id", "player_id", "role", "assigned_at"},
    "challenges": {"id", "label", "kind", "category", "round_number", "title", "prompt", "background",
                   "code", "answer_type", "options", "accepted_answers", "hint", "explanation",
                   "difficulty", "est_solve_seconds", "time_limit_seconds", "created_at", "updated_at"},
    "attempts": {"id", "session_id", "player_id", "challenge_id", "round_number", "submitted_answer",
                 "is_correct", "counts_toward_progress", "penalty_seconds", "seconds_into_phase",
                 "submitted_at"},
    "votes": {"id", "session_id", "round_number", "voter_player_id", "target_player_id", "cast_at"},
    "results": {"id", "session_id", "room_code", "winner", "win_reason", "rounds_played",
                "challenges_solved", "players_snapshot", "started_at", "ended_at"},
    # 0002
    "sabotage_actions": {"id", "session_id", "round_number", "action", "actor_player_id", "created_at"},
    "round_outcomes": {"id", "session_id", "round_number", "votes_cast", "eliminated_player_id", "resolved_at"},
    "final_scores": {"id", "result_id", "player_id", "score"},
}

EXPECTED_UNIQUE = {
    "sessions": {"uq_sessions_room_code"},
    "players": {"uq_players_token_hash", "uq_players_session_id_id"},
    "role_assignments": {"uq_role_assignments_player_id", "uq_role_assignments_session_id_role"},
    "challenges": {"uq_challenges_label", "uq_challenges_kind_round_number"},
    "votes": {"uq_votes_session_id_round_number_voter_player_id"},
    "results": {"uq_results_session_id"},
    "sabotage_actions": {"uq_sabotage_actions_session_id_round_number"},
    "round_outcomes": {"uq_round_outcomes_session_id_round_number"},
    "final_scores": {"uq_final_scores_result_id_player_id"},
}

EXPECTED_PARTIAL_UNIQUE_INDEXES = {
    "players": "uq_players_one_host_per_session",
    "attempts": "uq_attempts_one_counted_solve",
}

EXPECTED_FOREIGN_KEYS = {
    "players": {"fk_players_session_id_sessions"},
    "role_assignments": {"fk_role_assignments_session_id_sessions",
                         "fk_role_assignments_session_id_player_id_players"},
    "attempts": {"fk_attempts_session_id_sessions", "fk_attempts_session_id_player_id_players",
                 "fk_attempts_challenge_id_challenges"},
    "votes": {"fk_votes_session_id_sessions", "fk_votes_session_id_voter_player_id_players",
              "fk_votes_session_id_target_player_id_players"},
    "results": {"fk_results_session_id_sessions"},
    "sabotage_actions": {"fk_sabotage_actions_session_id_sessions",
                         "fk_sabotage_actions_session_id_actor_player_id_players"},
    "round_outcomes": {"fk_round_outcomes_session_id_sessions",
                       "fk_round_outcomes_session_id_eliminated_player_id_players"},
    "final_scores": {"fk_final_scores_result_id_results"},
}

EXPECTED_CHECKS = {
    "sessions": {"room_code_format", "phase_valid", "round_range", "waiting_means_round_zero",
                 "state_version_not_negative"},
    "players": {"display_name_length", "token_hash_format", "elimination_round_range",
                "active_matches_elimination"},
    "role_assignments": {"role_valid"},
    "challenges": {"label_format", "kind_valid", "answer_type_valid", "difficulty_valid", "round_range",
                   "est_positive", "limit_positive", "escape_is_choice", "coding_answer_type",
                   "options_only_for_choice", "options_is_list", "has_accepted_answers"},
    "attempts": {"round_range", "answer_length", "only_correct_counts", "penalty_not_negative",
                 "no_penalty_when_correct", "seconds_not_negative"},
    "votes": {"round_range"},
    "results": {"winner_valid", "win_reason_valid", "reason_matches_winner", "escape_needs_eight",
                "rounds_range", "solved_range", "snapshot_is_list"},
    "sabotage_actions": {"round_range", "action_valid"},
    "round_outcomes": {"round_range", "votes_range", "elimination_from_round_3"},
    "final_scores": {"score_not_negative"},
}


def test_exactly_the_expected_tables_exist(engine):
    """7 from 0001 + 3 from 0002."""
    tables = set(inspect(engine).get_table_names()) - {"alembic_version"}
    assert tables == set(EXPECTED_COLUMNS)


def test_database_is_at_the_latest_migration_0002(engine):
    with engine.connect() as c:
        assert c.exec_driver_sql("SELECT version_num FROM alembic_version").scalar_one() == "0002"


def test_every_table_has_the_expected_columns(engine):
    insp = inspect(engine)
    for table, expected in EXPECTED_COLUMNS.items():
        actual = {c["name"] for c in insp.get_columns(table)}
        assert actual == expected, f"{table}: missing {expected - actual}, extra {actual - expected}"


def test_every_table_uses_a_uuid_id(engine):
    insp = inspect(engine)
    for table in EXPECTED_COLUMNS:
        assert insp.get_pk_constraint(table)["constrained_columns"] == ["id"]
        id_col = next(c for c in insp.get_columns(table) if c["name"] == "id")
        assert str(id_col["type"]) == "UUID", table


def test_unique_rules_exist(engine):
    insp = inspect(engine)
    for table, names in EXPECTED_UNIQUE.items():
        actual = {u["name"] for u in insp.get_unique_constraints(table)}
        assert names <= actual, f"{table}: missing {names - actual}"
    for table, name in EXPECTED_PARTIAL_UNIQUE_INDEXES.items():
        idx = {i["name"]: i for i in insp.get_indexes(table)}
        assert name in idx and idx[name]["unique"], f"{table}: missing {name}"


def test_foreign_keys_exist(engine):
    insp = inspect(engine)
    for table, names in EXPECTED_FOREIGN_KEYS.items():
        actual = {fk["name"] for fk in insp.get_foreign_keys(table)}
        assert names <= actual, f"{table}: missing {names - actual}"


def test_check_rules_exist(engine):
    insp = inspect(engine)
    for table, short_names in EXPECTED_CHECKS.items():
        actual = {c["name"] for c in insp.get_check_constraints(table)}
        expected = {f"ck_{table}_{n}" for n in short_names}
        assert expected <= actual, f"{table}: missing {expected - actual}"


def test_timer_columns_exist_but_no_lengths_are_decided(engine):
    """Timer lengths are still undecided, so nothing fills these in yet."""
    with engine.connect() as c:
        assert c.exec_driver_sql("SELECT count(*) FROM challenges WHERE time_limit_seconds IS NOT NULL").scalar_one() == 0
