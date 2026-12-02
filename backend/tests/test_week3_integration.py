"""Week 3: integration with the team's code as of the end of Week 3 (Nov 29), plus edge cases.

* Jiya's Week 2 session code (private role reveal + rejoin), copied unchanged, on our adapter.
* Michael's results route (results.py + matches.py), copied unchanged, reading our results table.
* Edge cases: 7th + 8th solve at the same moment, the phase changing while an answer waits
  for the room lock, no answer keys in any response, and the board after a server restart.
"""

import json
import threading
import time
from datetime import datetime

from sqlalchemy import create_engine, text

from backend.app.challenges.service import ChallengeService
from backend.app.db.challenge_adapter import PostgresChallengeRepository
from backend.app.db.session_adapter import PostgresSessionRepository
from backend.app.sessions.service import SessionError
from backend.tests.test_challenge_api import (  # shared helpers + the `api` fixture
    RAW,
    RIGHT,
    ROUND_PAIRS,
    answer,
    api,  # noqa: F401 -- pytest fixture
    auth,
    board,
    error_code,
    ids,
    new_game,
    open_round,
    run_together,
)


def solve_rounds(api, code, players, rounds):
    """Solve both challenges in each given round (players 0 and 1 answer)."""
    for rnd in rounds:
        open_round(api, code, rnd)
        round_ids = ids(api, code, players[0])
        for i, label in enumerate(ROUND_PAIRS[rnd]):
            r = answer(api, code, players[i], round_ids[label], RIGHT[label])
            assert r.status_code == 200 and r.json()["correct"], r.text


def result_rows(api):
    with api.engine.connect() as c:
        return c.execute(text("SELECT * FROM results")).mappings().all()


# ---------- Jiya's Week 2 session code on our adapter ----------

def test_private_state_shows_each_player_only_their_own_role(api):
    code, players = new_game(api, start=False)
    before = api.client.get(f"/api/sessions/{code}/state", headers=auth(players[1]))
    assert before.status_code == 200 and before.json()["my_role"] is None
    api.client.post(f"/api/sessions/{code}/start", json={}, headers=auth(players[0]))

    roles = {}
    for p in players:
        r = api.client.get(f"/api/sessions/{code}/state", headers=auth(p))
        body = r.json()
        assert r.status_code == 200 and r.headers["cache-control"] == "no-store"
        assert body["my_player_id"] == p["player_id"] and body["phase"] == "SABOTAGE"
        assert set(body) == {"room_code", "phase", "round", "my_player_id", "my_role"}  # nobody else's role
        roles[p["player_id"]] = body["my_role"]
    assert sorted(roles.values()) == ["CIVILIAN", "DETECTIVE", "HACKER", "MAFIA"]
    with api.engine.connect() as c:
        stored = dict(c.execute(text("SELECT player_id::text, role FROM role_assignments")).all())
    assert stored == roles

    _, strangers = new_game(api, start=False)
    r = api.client.get(f"/api/sessions/{code}/state", headers=auth(strangers[0]))
    assert r.status_code == 403 and error_code(r) == "NOT_ROOM_MEMBER"


def test_get_player_role_returns_none_for_someone_without_a_role(api):
    code, players = new_game(api, start=False)
    with PostgresSessionRepository(api.engine).transaction() as tx:
        room = tx.get_room(code, lock="shared")
        assert tx.get_player_role(room.session_id, players[0]["player_id"]) is None


def test_rejoining_with_an_existing_seat_is_refused(api):
    code, players = new_game(api, start=False)
    r = api.client.post(f"/api/sessions/{code}/join", json={"display_name": "Ana again"}, headers=auth(players[0]))
    assert r.status_code == 409 and error_code(r) == "ALREADY_JOINED"


# ---------- Michael's results route on our results table ----------

def test_results_are_not_available_before_the_game_is_over(api):
    code, players = new_game(api)
    r = api.client.get(f"/api/sessions/{code}/results", headers=auth(players[0]))
    assert r.status_code == 409 and error_code(r) == "GAME_NOT_OVER"


def test_results_after_an_escape_through_michaels_route(api):
    code, players = new_game(api)
    solve_rounds(api, code, players, range(1, 5))
    r = api.client.get(f"/api/sessions/{code}/results", headers=auth(players[2]))
    assert r.status_code == 200, r.text
    body = r.json()
    assert (body["winner"], body["reason"], body["solved_count"], body["final_round"]) == \
        ("NON_MAFIA", "ESCAPED", 8, 4)
    assert datetime.fromisoformat(body["completed_at"].replace("Z", "+00:00")).utcoffset().total_seconds() == 0
    assert sorted(p["player_id"] for p in body["players"]) == sorted(p["player_id"] for p in players)
    assert sorted(p["role"] for p in body["players"]) == ["CIVILIAN", "DETECTIVE", "HACKER", "MAFIA"]


# ---------- edge cases ----------

def test_seventh_and_eighth_solves_at_the_same_moment_make_exactly_one_result(api):
    code, players = new_game(api)
    solve_rounds(api, code, players, range(1, 4))  # 6 solved
    open_round(api, code, 4)
    round4 = ids(api, code, players[0])
    c, e = ROUND_PAIRS[4]
    results = run_together([
        lambda: api.service.answer(code, f"Bearer {players[0]['player_token']}", round4[c], RIGHT[c]),
        lambda: api.service.answer(code, f"Bearer {players[1]['player_token']}", round4[e], RIGHT[e]),
    ])
    assert all(not isinstance(r, Exception) and r.correct for r in results), results
    assert sorted(r.solved_count for r in results) == [7, 8]
    rows = result_rows(api)
    assert len(rows) == 1 and rows[0]["challenges_solved"] == 8
    assert board(api, code, players[3])["phase"] == "GAME_OVER"


def test_an_answer_waiting_for_the_lock_sees_the_phase_change(api):
    """The phase is checked AFTER getting the room lock, so a late answer can't sneak in."""
    code, players = new_game(api)
    open_round(api, code, 1)
    c1 = ids(api, code, players[0])["C1"]
    outcome = {}

    def late_answer():
        try:
            outcome["result"] = api.service.answer(code, f"Bearer {players[0]['player_token']}", c1, "6")
        except SessionError as exc:
            outcome["error"] = exc.code

    with api.engine.connect() as holder:
        with holder.begin():
            holder.execute(text("SELECT id FROM sessions WHERE room_code = :c FOR UPDATE"), {"c": code})
            worker = threading.Thread(target=late_answer)
            worker.start()
            time.sleep(0.5)  # the answer is now waiting for our lock
            assert worker.is_alive()
            holder.execute(text("UPDATE sessions SET phase = 'DISCUSSION' WHERE room_code = :c"), {"c": code})
        worker.join(timeout=10)
    assert outcome == {"error": "WRONG_PHASE"}
    assert board(api, code, players[0])["solved_count"] == 0


def test_no_response_ever_contains_an_answer_key_or_an_open_explanation(api):
    code, players = new_game(api)
    open_round(api, code, 1)
    round1 = ids(api, code, players[0])
    seen = [
        api.client.get(f"/api/sessions/{code}/challenges", headers=auth(players[0])).text,
        answer(api, code, players[0], round1["C1"], "7").text,          # wrong
        answer(api, code, players[1], round1["C1"], "six").text,        # wrong format
        answer(api, code, players[2], round1["E2"], "A").text,          # wrong
        api.client.get(f"/api/sessions/{code}/challenges", headers=auth(players[3])).text,
        api.client.get(f"/api/sessions/{code}/state", headers=auth(players[3])).text,
        api.client.get(f"/api/sessions/{code}", headers=auth(players[3])).text,
    ]
    for body in seen:
        assert "accepted_answers" not in body and "token_hash" not in body
        for label in ("C1", "E2"):  # both still open: no explanation, no correct answer yet
            assert RAW[label]["explanation"] not in body
        data = json.loads(body)
        for card in data.get("challenges", []):
            assert card["correct_answer"] is None
    # Other players' tokens never appear in anyone's responses.
    for p in players[1:]:
        assert all(p["player_token"] not in body for body in seen)


def test_the_board_is_the_same_after_a_server_restart(api, test_url):
    code, players = new_game(api)
    open_round(api, code, 1)
    round1 = ids(api, code, players[0])
    answer(api, code, players[0], round1["C1"], "6")
    answer(api, code, players[1], round1["E2"], "A")
    before = api.service.board(code, f"Bearer {players[2]['player_token']}")

    fresh = create_engine(test_url)  # brand-new connections = what a restarted server would have
    try:
        restarted = ChallengeService(PostgresChallengeRepository(fresh), clock=api.clock)
        after = restarted.board(code, f"Bearer {players[2]['player_token']}")
    finally:
        fresh.dispose()
    assert after == before
    assert after.solved_count == 1 and [c.status for c in after.challenges] == ["SOLVED", "OPEN"]


def test_a_full_game_reaches_exactly_eight_and_stops(api):
    code, players = new_game(api)
    solve_rounds(api, code, players, range(1, 5))
    b = board(api, code, players[0])
    assert (b["solved_count"], b["phase"], b["winner"]) == (8, "GAME_OVER", "NON_MAFIA")
    r = answer(api, code, players[2], ids(api, code, players[0])[ROUND_PAIRS[4][0]], "A")
    assert r.status_code == 409 and error_code(r) == "WRONG_PHASE"
    assert len(result_rows(api)) == 1
