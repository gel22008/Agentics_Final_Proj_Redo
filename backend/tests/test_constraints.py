"""EXTRA TEST: the database itself refuses bad data.

Why: the server code (Weeks 2-3) should block bad data too, but bugs happen. These
rules are the last line of defense, and they protect every teammate's section at once.
Each test tries something that SHOULD fail and checks WHICH rule stopped it.
"""

import pytest
from sqlalchemy import insert, update
from sqlalchemy.exc import DataError

from backend.app.db.models import Attempt, Challenge, GameSession, MatchResult, Player, RoleAssignment, Vote
from backend.tests.conftest import challenge_id, make_full_room, make_player, make_session, rejected, token_hash


# ---------- sessions (rooms) ----------

def test_room_code_must_be_6_uppercase_letters_or_digits(conn):
    for bad in ("ab7k9q", "AB7K9", "AB-K9Q"):
        with rejected(conn, "ck_sessions_room_code_format"):
            make_session(conn, room_code=bad)
    make_session(conn, room_code="AB7K9Q")  # the agreed example works


def test_room_codes_longer_than_6_are_refused_by_the_column_size(conn):
    """7 characters never reaches the CHECK rule: VARCHAR(6) can't even hold it.
    PostgreSQL reports that as a DataError ("value too long"), not an IntegrityError."""
    savepoint = conn.begin_nested()
    with pytest.raises(DataError, match="too long"):
        make_session(conn, room_code="AB7K9QX")
    savepoint.rollback()


def test_room_codes_are_unique(conn):
    make_session(conn, room_code="ZZZ111")
    with rejected(conn, "uq_sessions_room_code"):
        make_session(conn, room_code="ZZZ111")


def test_phase_must_be_one_of_the_seven_agreed_names(conn):
    with rejected(conn, "ck_sessions_phase_valid"):
        make_session(conn, phase="LOBBY", current_round=1)


def test_waiting_is_round_zero_and_other_phases_are_not(conn):
    with rejected(conn, "ck_sessions_waiting_means_round_zero"):
        make_session(conn, phase="WAITING", current_round=2)
    with rejected(conn, "ck_sessions_waiting_means_round_zero"):
        make_session(conn, phase="VOTING", current_round=0)
    with rejected(conn, "ck_sessions_round_range"):
        make_session(conn, phase="VOTING", current_round=6)


# ---------- players ----------

def test_only_a_64_character_hash_is_stored_never_a_raw_token(conn):
    sid = make_session(conn)
    with rejected(conn, "ck_players_token_hash_format"):
        conn.execute(insert(Player).values(session_id=sid, display_name="A", token_hash="my-secret-token"))


def test_only_one_host_per_room(conn):
    sid = make_session(conn)
    make_player(conn, sid, "Host", is_host=True)
    with rejected(conn, "uq_players_one_host_per_session"):
        make_player(conn, sid, "Second host", is_host=True)


def test_blank_display_names_are_refused(conn):
    sid = make_session(conn)
    with rejected(conn, "ck_players_display_name_length"):
        make_player(conn, sid, "   ")


def test_names_up_to_40_characters_fit_like_jiyas_backend_allows(conn):
    """Jiya's PlayerInput accepts 1-40 characters, so the database must too."""
    sid = make_session(conn)
    make_player(conn, sid, "N" * 40)
    savepoint = conn.begin_nested()
    with pytest.raises(DataError, match="too long"):
        make_player(conn, sid, "N" * 41)
    savepoint.rollback()


def test_eliminations_only_from_round_3_and_must_match_is_active(conn):
    sid, roles = make_full_room(conn)
    pid = roles["CIVILIAN"]
    with rejected(conn, "ck_players_elimination_round_range"):
        conn.execute(update(Player).where(Player.id == pid).values(is_active=False, eliminated_in_round=2))
    with rejected(conn, "ck_players_active_matches_elimination"):
        conn.execute(update(Player).where(Player.id == pid).values(is_active=False))
    conn.execute(update(Player).where(Player.id == pid).values(is_active=False, eliminated_in_round=3))


# ---------- roles ----------

def test_never_two_of_the_same_role_in_a_room(conn):
    sid = make_session(conn)
    a, b = make_player(conn, sid, "A"), make_player(conn, sid, "B")
    conn.execute(insert(RoleAssignment).values(session_id=sid, player_id=a, role="MAFIA"))
    with rejected(conn, "uq_role_assignments_session_id_role"):
        conn.execute(insert(RoleAssignment).values(session_id=sid, player_id=b, role="MAFIA"))


def test_a_player_gets_only_one_role(conn):
    sid = make_session(conn)
    a = make_player(conn, sid, "A")
    conn.execute(insert(RoleAssignment).values(session_id=sid, player_id=a, role="HACKER"))
    with rejected(conn, "uq_role_assignments_player_id"):
        conn.execute(insert(RoleAssignment).values(session_id=sid, player_id=a, role="DETECTIVE"))


def test_role_names_must_be_valid(conn):
    sid = make_session(conn)
    a = make_player(conn, sid, "A")
    with rejected(conn, "ck_role_assignments_role_valid"):
        conn.execute(insert(RoleAssignment).values(session_id=sid, player_id=a, role="VILLAGER"))


def test_cannot_give_a_role_in_room_X_to_a_player_from_room_Y(conn):
    room_x, room_y = make_session(conn), make_session(conn)
    stranger = make_player(conn, room_y, "Stranger")
    with rejected(conn, "fk_role_assignments_session_id_player_id_players"):
        conn.execute(insert(RoleAssignment).values(session_id=room_x, player_id=stranger, role="MAFIA"))


def test_a_full_room_has_exactly_one_of_each_role(conn):
    sid, roles = make_full_room(conn)
    assert sorted(roles) == ["CIVILIAN", "DETECTIVE", "HACKER", "MAFIA"]


# ---------- challenges ----------

def _challenge_values(**overrides):
    values = dict(label="C99", kind="CODING", category="TEST", round_number=1, title="t", prompt="p",
                  answer_type="NUMBER", options=None, accepted_answers=["1"], hint="h", explanation="e",
                  difficulty="EASY", est_solve_seconds=30)
    values.update(overrides)
    return values


def test_escape_puzzles_must_be_multiple_choice(conn):
    with rejected(conn, "ck_challenges_escape_is_choice"):
        conn.execute(insert(Challenge).values(**_challenge_values(label="E99", kind="ESCAPE")))


def test_multiple_choice_must_have_options(conn):
    with rejected(conn, "ck_challenges_options_only_for_choice"):
        conn.execute(insert(Challenge).values(**_challenge_values(answer_type="CHOICE", options=None)))


def test_only_one_coding_challenge_per_round(conn):
    with rejected(conn, "uq_challenges_kind_round_number"):
        conn.execute(insert(Challenge).values(**_challenge_values()))  # round 1 already has C1


def test_a_challenge_needs_at_least_one_accepted_answer(conn):
    with rejected(conn, "ck_challenges_has_accepted_answers"):
        conn.execute(insert(Challenge).values(**_challenge_values(accepted_answers=[])))


# ---------- attempts and progress ----------

def _attempt(conn, sid, pid, label, *, correct, counts=False, penalty=0, round_number=1):
    conn.execute(insert(Attempt).values(
        session_id=sid, player_id=pid, challenge_id=challenge_id(conn, label), round_number=round_number,
        submitted_answer="6" if correct else "5", is_correct=correct,
        counts_toward_progress=counts, penalty_seconds=penalty))


def test_two_players_both_correct_both_saved_but_only_one_counts(conn):
    """Your question: two people answer C1 correctly at the same moment."""
    sid, roles = make_full_room(conn)
    _attempt(conn, sid, roles["DETECTIVE"], "C1", correct=True, counts=True)   # processed first
    _attempt(conn, sid, roles["HACKER"], "C1", correct=True, counts=False)     # also right, kept
    rows = conn.exec_driver_sql(
        "SELECT is_correct, counts_toward_progress FROM attempts WHERE session_id = %(s)s",
        {"s": sid}).all()
    assert sorted(rows) == [(True, False), (True, True)]


def test_a_challenge_cannot_count_toward_progress_twice(conn):
    sid, roles = make_full_room(conn)
    _attempt(conn, sid, roles["DETECTIVE"], "C1", correct=True, counts=True)
    with rejected(conn, "uq_attempts_one_counted_solve"):
        _attempt(conn, sid, roles["HACKER"], "C1", correct=True, counts=True)


def test_the_same_challenge_can_count_once_in_EACH_game(conn):
    sid1, r1 = make_full_room(conn)
    sid2, r2 = make_full_room(conn)
    _attempt(conn, sid1, r1["DETECTIVE"], "C1", correct=True, counts=True)
    _attempt(conn, sid2, r2["DETECTIVE"], "C1", correct=True, counts=True)


def test_wrong_answers_cannot_count_and_right_answers_cannot_be_penalized(conn):
    sid, roles = make_full_room(conn)
    with rejected(conn, "ck_attempts_only_correct_counts"):
        _attempt(conn, sid, roles["MAFIA"], "C1", correct=False, counts=True)
    with rejected(conn, "ck_attempts_no_penalty_when_correct"):
        _attempt(conn, sid, roles["MAFIA"], "C1", correct=True, penalty=15)
    _attempt(conn, sid, roles["MAFIA"], "C1", correct=False, penalty=15)  # wrong + penalty is fine


def test_attempt_player_must_be_in_that_room(conn):
    sid, _ = make_full_room(conn)
    other_room, other = make_full_room(conn)
    with rejected(conn, "fk_attempts_session_id_player_id_players"):
        _attempt(conn, sid, other["MAFIA"], "C1", correct=False)


# ---------- votes ----------

def test_one_vote_per_player_per_round(conn):
    sid, r = make_full_room(conn, phase="VOTING", current_round=3)
    conn.execute(insert(Vote).values(session_id=sid, round_number=3, voter_player_id=r["HACKER"],
                                     target_player_id=r["MAFIA"]))
    with rejected(conn, "uq_votes_session_id_round_number_voter_player_id"):
        conn.execute(insert(Vote).values(session_id=sid, round_number=3, voter_player_id=r["HACKER"],
                                         target_player_id=r["CIVILIAN"]))
    # Next round is a new vote:
    conn.execute(insert(Vote).values(session_id=sid, round_number=4, voter_player_id=r["HACKER"],
                                     target_player_id=r["CIVILIAN"]))


def test_cannot_vote_for_someone_in_another_room(conn):
    sid, r = make_full_room(conn, phase="VOTING", current_round=1)
    _, other = make_full_room(conn)
    with rejected(conn, "fk_votes_session_id_target_player_id_players"):
        conn.execute(insert(Vote).values(session_id=sid, round_number=1, voter_player_id=r["HACKER"],
                                         target_player_id=other["MAFIA"]))


def test_self_votes_are_currently_ALLOWED_pending_priyanshi(conn):
    """Not decided yet, so the database does not block it. Update this test once she decides."""
    sid, r = make_full_room(conn, phase="VOTING", current_round=1)
    conn.execute(insert(Vote).values(session_id=sid, round_number=1, voter_player_id=r["HACKER"],
                                     target_player_id=r["HACKER"]))


# ---------- results ----------

def _result(**overrides):
    values = dict(room_code="AB7K9Q", winner="NON_MAFIA", win_reason="ESCAPED", rounds_played=5,
                  challenges_solved=8, players_snapshot=[])
    values.update(overrides)
    return values


def test_escape_win_needs_at_least_eight_solves(conn):
    with rejected(conn, "ck_results_escape_needs_eight"):
        conn.execute(insert(MatchResult).values(**_result(challenges_solved=7)))


def test_win_reason_must_match_the_winner(conn):
    with rejected(conn, "ck_results_reason_matches_winner"):
        conn.execute(insert(MatchResult).values(**_result(winner="MAFIA", win_reason="ESCAPED")))
    with rejected(conn, "ck_results_reason_matches_winner"):
        conn.execute(insert(MatchResult).values(**_result(winner="NON_MAFIA", win_reason="ROUND_LIMIT")))
