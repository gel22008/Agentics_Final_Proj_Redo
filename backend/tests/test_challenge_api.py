"""Week 2 challenge engine, tested through the REAL HTTP routes on real PostgreSQL.

Every game here is created with Jiya's real session routes (create, join, start) running
on our adapter, then put into the CHALLENGE phase with the dev helper. A fake clock is used
so timer tests don't need to sleep. These tests really commit data, so the database is
emptied after each one.
"""

import threading
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text

from backend.app import dev
from backend.app.challenges.loader import challenge_uuid, load_raw
from backend.app.challenges.service import ChallengeService
from backend.app.db.challenge_adapter import PostgresChallengeRepository
from backend.app.main import create_app
from backend.app.sessions.service import SessionError

RAW = {c["label"]: c for c in load_raw()}
RIGHT = {label: c["accepted_answers"][0] for label, c in RAW.items()}
WRONG = {label: ("999" if c["answer_type"] == "NUMBER"
                 else next(o["id"] for o in c["options"] if o["id"] != c["accepted_answers"][0]))
         for label, c in RAW.items()}
ROUND_PAIRS = {r: [c["label"] for c in RAW.values() if c["round_number"] == r] for r in range(1, 6)}
SECONDS = 120


class FakeClock:
    def __init__(self):
        self.now = datetime.now(timezone.utc).replace(microsecond=0)

    def __call__(self):
        return self.now

    def advance(self, seconds: float):
        self.now += timedelta(seconds=seconds)


@pytest.fixture
def api(engine):
    clock = FakeClock()
    service = ChallengeService(PostgresChallengeRepository(engine), clock=clock, challenge_seconds=SECONDS)
    with TestClient(create_app(engine, challenge_service=service)) as client:
        yield SimpleNamespace(client=client, service=service, clock=clock, engine=engine)
    with engine.begin() as c:  # leave nothing behind for other tests
        c.execute(text("TRUNCATE results, sessions CASCADE"))


# ---------- helpers ----------

def auth(player) -> dict:
    return {"Authorization": f"Bearer {player['player_token']}"}


def new_game(api, *, start=True):
    """Create a room + 3 joins (+ start) through Jiya's real routes. Returns (code, 4 players)."""
    host = api.client.post("/api/sessions", json={"display_name": "Ana"})
    assert host.status_code == 201, host.text
    host = host.json()
    code = host["room_code"]
    players = [host]
    for name in ("Bea", "Cy", "Dee"):
        r = api.client.post(f"/api/sessions/{code}/join", json={"display_name": name})
        assert r.status_code == 201, r.text
        players.append(r.json())
    if start:
        r = api.client.post(f"/api/sessions/{code}/start", json={}, headers=auth(host))
        assert r.status_code == 200, r.text
    return code, players


def open_round(api, code, round_number):
    api.service.open_challenge(code, round_number)
    return api.clock.now + timedelta(seconds=SECONDS)


def board(api, code, player):
    r = api.client.get(f"/api/sessions/{code}/challenges", headers=auth(player))
    assert r.status_code == 200, r.text
    return r.json()


def ids(api, code, player) -> dict:
    return {c["label"]: c["challenge_id"] for c in board(api, code, player)["challenges"]}


def answer(api, code, player, challenge_id, value):
    return api.client.post(f"/api/sessions/{code}/answers", headers=auth(player),
                           json={"challenge_id": challenge_id, "answer": value})


def error_code(response) -> str:
    return response.json()["error"]["code"]


def db_attempts(api, code):
    with api.engine.connect() as c:
        return c.execute(text(
            "SELECT a.* FROM attempts a JOIN sessions s ON s.id = a.session_id "
            "WHERE s.room_code = :code ORDER BY a.submitted_at, a.id"), {"code": code}).mappings().all()


def db_deadline(api, code) -> datetime:
    with api.engine.connect() as c:
        return c.execute(text("SELECT phase_deadline FROM sessions WHERE room_code = :c"),
                         {"c": code}).scalar_one()


def as_time(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


# ---------- the board ----------

def test_board_shows_this_rounds_pair_coding_first_without_answer_keys(api):
    code, players = new_game(api)
    deadline = open_round(api, code, 1)
    b = board(api, code, players[1])
    assert [c["label"] for c in b["challenges"]] == ["C1", "E2"]
    assert [c["type"] for c in b["challenges"]] == ["CODING", "ESCAPE"]
    assert (b["phase"], b["round"], b["solved_count"], b["escape_target"], b["total_challenges"]) == \
        ("CHALLENGE", 1, 0, 8, 10)
    assert b["seconds_remaining"] == SECONDS and as_time(b["deadline"]) == deadline
    assert b["winner"] is None and b["clue_hidden_until"] is None
    c1, e2 = b["challenges"]
    assert c1["status"] == "OPEN" and c1["explanation"] is None and c1["correct_answer"] is None
    assert e2["correct_answer"] is None
    assert (c1["tries_left"], c1["attempts_left"], c1["you_tried"]) == (3, 1, False)   # NUMBER: 3 team tries
    assert (e2["tries_left"], e2["attempts_left"]) == (2, 1)                           # CHOICE: 2 team tries
    assert c1["code"] and c1["answer_type"] == "NUMBER" and c1["options"] is None
    assert [o["id"] for o in e2["options"]] == ["A", "B", "C", "D"]
    assert c1["hint"] and c1["hint_hidden"] is False
    assert "accepted_answers" not in str(b)


def test_board_is_empty_before_the_challenge_phase_and_refused_before_the_game(api):
    code, players = new_game(api, start=False)
    r = api.client.get(f"/api/sessions/{code}/challenges", headers=auth(players[0]))
    assert r.status_code == 409 and error_code(r) == "GAME_NOT_STARTED"
    api.client.post(f"/api/sessions/{code}/start", json={}, headers=auth(players[0]))
    b = board(api, code, players[0])  # SABOTAGE: challenges not opened yet
    assert b["phase"] == "SABOTAGE" and b["challenges"] == [] and b["seconds_remaining"] == 0


# ---------- answering ----------

def test_correct_answer_counts_once_with_no_penalty_and_records_the_solve_time(api):
    code, players = new_game(api)
    deadline = open_round(api, code, 1)
    api.clock.advance(10)
    r = answer(api, code, players[0], ids(api, code, players[0])["C1"], "6")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["correct"] is True and body["already_solved"] is False
    assert (body["solved_count"], body["penalty_seconds"]) == (1, 0)
    assert as_time(body["deadline"]) == deadline and body["seconds_remaining"] == SECONDS - 10
    [row] = db_attempts(api, code)
    assert row["is_correct"] and row["counts_toward_progress"] and row["seconds_into_phase"] == 10
    c1 = board(api, code, players[2])["challenges"][0]
    assert c1["status"] == "SOLVED" and c1["explanation"]  # explanation once solved


def test_wrong_answer_costs_15_seconds_and_one_team_try(api):
    code, players = new_game(api)
    deadline = open_round(api, code, 1)
    r = answer(api, code, players[0], ids(api, code, players[0])["C1"], "7")
    body = r.json()
    assert r.status_code == 200 and body["correct"] is False
    assert body["penalty_seconds"] == 15 and as_time(body["deadline"]) == deadline - timedelta(seconds=15)
    assert (body["tries_left"], body["attempts_left"]) == (2, 0)
    assert db_deadline(api, code) == deadline - timedelta(seconds=15)
    c1 = board(api, code, players[1])["challenges"][0]
    assert (c1["status"], c1["tries_left"], c1["attempts_left"]) == ("OPEN", 2, 1)


def test_penalty_never_moves_the_deadline_before_now(api):
    code, players = new_game(api)
    open_round(api, code, 1)
    c1 = ids(api, code, players[0])["C1"]
    api.clock.advance(SECONDS - 5)  # 5 s left
    body = answer(api, code, players[0], c1, "7").json()
    assert as_time(body["deadline"]) == api.clock.now and body["seconds_remaining"] == 0
    r = answer(api, code, players[1], c1, "6")
    assert r.status_code == 409 and error_code(r) == "TIME_EXPIRED"


@pytest.mark.parametrize("label, bad", [("C1", "six"), ("C1", "1e3"), ("E2", "E"), ("E2", "B or C")])
def test_wrong_format_is_refused_and_saves_nothing(api, label, bad):
    code, players = new_game(api)
    deadline = open_round(api, code, 1)
    r = answer(api, code, players[0], ids(api, code, players[0])[label], bad)
    assert r.status_code == 422 and error_code(r) == "INVALID_ANSWER"
    assert db_attempts(api, code) == [] and db_deadline(api, code) == deadline
    card = next(c for c in board(api, code, players[0])["challenges"] if c["label"] == label)
    assert card["attempts_left"] == 1  # no try used


@pytest.mark.parametrize("value", ["6.0", " +6 ", "06"])
def test_number_answers_are_compared_by_value(api, value):
    code, players = new_game(api)
    open_round(api, code, 1)
    assert answer(api, code, players[0], ids(api, code, players[0])["C1"], value).json()["correct"] is True


def test_choice_answers_ignore_capitals_and_spaces(api):
    code, players = new_game(api)
    open_round(api, code, 1)
    assert answer(api, code, players[0], ids(api, code, players[0])["E2"], " b ").json()["correct"] is True


# ---------- tries ----------

def test_multiple_choice_closes_after_two_team_tries(api):
    code, players = new_game(api)
    open_round(api, code, 1)
    e2 = ids(api, code, players[0])["E2"]
    assert answer(api, code, players[0], e2, "A").status_code == 200
    assert answer(api, code, players[1], e2, "C").status_code == 200
    r = answer(api, code, players[2], e2, "B")  # even the right answer is too late
    assert r.status_code == 409 and error_code(r) == "ATTEMPT_LIMIT"
    card = board(api, code, players[2])["challenges"][1]
    assert (card["status"], card["tries_left"], card["attempts_left"]) == ("CLOSED", 0, 0)
    assert card["explanation"]  # shown once it's closed
    assert len(db_attempts(api, code)) == 2


def test_number_challenge_closes_after_three_team_tries(api):
    code, players = new_game(api)
    open_round(api, code, 1)
    c1 = ids(api, code, players[0])["C1"]
    for p, guess in zip(players[:3], ("5", "7", "8")):
        assert answer(api, code, p, c1, guess).status_code == 200
    r = answer(api, code, players[3], c1, "6")
    assert r.status_code == 409 and error_code(r) == "ATTEMPT_LIMIT"
    assert board(api, code, players[3])["challenges"][0]["status"] == "CLOSED"


def test_each_player_gets_only_one_try_per_challenge(api):
    code, players = new_game(api)
    open_round(api, code, 1)
    c1 = ids(api, code, players[0])["C1"]
    assert answer(api, code, players[0], c1, "5").status_code == 200
    r = answer(api, code, players[0], c1, "6")
    assert r.status_code == 409 and error_code(r) == "ALREADY_TRIED"
    card = board(api, code, players[0])["challenges"][0]
    assert (card["you_tried"], card["attempts_left"], card["tries_left"]) == (True, 0, 2)


# ---------- duplicate answers (already solved) ----------

def test_already_solved_correct_answer_is_confirmed_saved_but_never_counted(api):
    code, players = new_game(api)
    deadline = open_round(api, code, 1)
    c1 = ids(api, code, players[0])["C1"]
    assert answer(api, code, players[0], c1, "6").json()["already_solved"] is False
    for p in (players[1], players[0]):  # a teammate, and the solver again (doesn't need a try)
        r = answer(api, code, p, c1, "6")
        body = r.json()
        assert r.status_code == 200 and body["correct"] is True and body["already_solved"] is True
        assert body["solved_count"] == 1
    r = answer(api, code, players[2], c1, "7")  # wrong after solved: refused, no penalty
    assert r.status_code == 409 and error_code(r) == "CHALLENGE_RESOLVED"
    assert db_deadline(api, code) == deadline
    rows = db_attempts(api, code)
    assert [(r["is_correct"], r["counts_toward_progress"]) for r in rows] == [(True, True), (True, False), (True, False)]
    assert board(api, code, players[3])["solved_count"] == 1


# ---------- timeouts ----------

def test_answers_after_the_deadline_are_refused_and_challenges_close(api):
    code, players = new_game(api)
    open_round(api, code, 1)
    c1 = ids(api, code, players[0])["C1"]
    api.clock.advance(SECONDS)  # exactly at the deadline counts as too late
    r = answer(api, code, players[0], c1, "6")
    assert r.status_code == 409 and error_code(r) == "TIME_EXPIRED"
    b = board(api, code, players[0])
    assert b["seconds_remaining"] == 0
    assert [c["status"] for c in b["challenges"]] == ["CLOSED", "CLOSED"]
    assert all(c["explanation"] for c in b["challenges"])
    assert db_attempts(api, code) == []


# ---------- who may answer ----------

def test_requests_that_must_be_refused(api):
    code, players = new_game(api)
    other_code, others = new_game(api)
    # SABOTAGE (not CHALLENGE yet)
    r = answer(api, code, players[0], str(challenge_uuid("C1")), "6")
    assert r.status_code == 409 and error_code(r) == "WRONG_PHASE"
    open_round(api, code, 1)
    round1 = ids(api, code, players[0])
    c3_id = str(challenge_uuid("C3"))
    cases = [
        (answer(api, code, others[0], round1["C1"], "6"), 403, "NOT_ROOM_MEMBER"),
        (answer(api, code, players[0], c3_id, "C"), 404, "CHALLENGE_NOT_FOUND"),            # round 2's
        (answer(api, code, players[0], "not-a-uuid", "6"), 404, "CHALLENGE_NOT_FOUND"),
        (answer(api, "ZZZZZ2", players[0], round1["C1"], "6"), 404, "ROOM_NOT_FOUND"),
        (api.client.post(f"/api/sessions/{code}/answers", json={"challenge_id": round1["C1"], "answer": "6"}),
         401, "UNAUTHORIZED"),
        (api.client.post(f"/api/sessions/{code}/answers", headers=auth(players[0]),
                         json={"challenge_id": round1["C1"]}), 422, "INVALID_REQUEST"),
    ]
    for response, status, expected in cases:
        assert (response.status_code, error_code(response)) == (status, expected)
    with api.engine.begin() as c:  # eliminate Dee (eliminations happen from round 3 on)
        c.execute(text("UPDATE players SET is_active = false, eliminated_in_round = 3 WHERE id = :id"),
                  {"id": players[3]["player_id"]})
    r = answer(api, code, players[3], round1["C1"], "6")
    assert r.status_code == 403 and error_code(r) == "PLAYER_ELIMINATED"
    assert board(api, code, players[3])["challenges"][0]["attempts_left"] == 0
    assert db_attempts(api, code) == []


def test_errors_use_one_format_and_are_never_cached(api):
    code, players = new_game(api)
    r = api.client.get(f"/api/sessions/{code}/challenges")
    assert r.status_code == 401 and r.headers["cache-control"] == "no-store"
    assert set(r.json()["error"]) == {"code", "message", "details"}
    ok = api.client.get(f"/api/sessions/{code}/challenges", headers=auth(players[0]))
    assert ok.headers["cache-control"] == "no-store"


# ---------- after a challenge closes ----------

def test_the_correct_answer_is_revealed_only_once_a_challenge_is_closed_or_solved(api):
    code, players = new_game(api)
    open_round(api, code, 1)
    round1 = ids(api, code, players[0])
    answer(api, code, players[0], round1["E2"], "A")
    assert board(api, code, players[0])["challenges"][1]["correct_answer"] is None  # still open: hidden
    answer(api, code, players[1], round1["E2"], "C")                                 # 2nd wrong: closed
    answer(api, code, players[0], round1["C1"], "6")                                 # solved
    c1, e2 = board(api, code, players[2])["challenges"]
    assert (e2["status"], e2["correct_answer"]) == ("CLOSED", RIGHT["E2"])
    assert (c1["status"], c1["correct_answer"]) == ("SOLVED", "6")


def test_solving_both_challenges_ends_the_round_early(api):
    code, players = new_game(api)
    open_round(api, code, 1)
    round1 = ids(api, code, players[0])
    api.clock.advance(20)
    first = answer(api, code, players[0], round1["C1"], "6").json()
    assert first["seconds_remaining"] == SECONDS - 20  # one solved: the round keeps going
    second = answer(api, code, players[1], round1["E2"], RIGHT["E2"]).json()
    assert second["seconds_remaining"] == 0 and as_time(second["deadline"]) == api.clock.now
    assert db_deadline(api, code) == api.clock.now
    b = board(api, code, players[2])
    assert b["seconds_remaining"] == 0 and [c["status"] for c in b["challenges"]] == ["SOLVED", "SOLVED"]
    r = answer(api, code, players[2], round1["C1"], "6")
    assert r.status_code == 409 and error_code(r) == "TIME_EXPIRED"


# ---------- 8 of 10 = escape ----------

def test_eighth_unique_solve_escapes_and_saves_the_result(api):
    code, players = new_game(api)
    for rnd in range(1, 5):
        if rnd == 3:  # Dee is voted out after round 2 (eliminations start in round 3)
            with api.engine.begin() as c:
                c.execute(text("UPDATE players SET is_active = false, eliminated_in_round = 3 WHERE id = :id"),
                          {"id": players[3]["player_id"]})
        open_round(api, code, rnd)
        round_ids = ids(api, code, players[0])
        for i, label in enumerate(ROUND_PAIRS[rnd]):
            body = answer(api, code, players[i], round_ids[label], RIGHT[label]).json()
            solved = (rnd - 1) * 2 + i + 1
            assert body["solved_count"] == solved
            if solved < 8:
                assert body["phase"] == "CHALLENGE" and body["winner"] is None
        if rnd < 4:
            with api.engine.connect() as c:
                assert c.execute(text("SELECT count(*) FROM results")).scalar_one() == 0
    assert (body["phase"], body["winner"]) == ("GAME_OVER", "NON_MAFIA")
    b = board(api, code, players[0])
    assert (b["phase"], b["winner"], b["solved_count"]) == ("GAME_OVER", "NON_MAFIA", 8)
    with api.engine.connect() as c:
        result = c.execute(text("SELECT * FROM results")).mappings().one()
        phase, ended = c.execute(text("SELECT phase, ended_at FROM sessions WHERE room_code = :c"),
                                 {"c": code}).one()
    assert (result["winner"], result["win_reason"], result["challenges_solved"], result["rounds_played"]) == \
        ("NON_MAFIA", "ESCAPED", 8, 4)
    assert result["room_code"] == code and phase == "GAME_OVER" and ended is not None
    snapshot = result["players_snapshot"]
    assert sorted(p["player_id"] for p in snapshot) == sorted(p["player_id"] for p in players)
    assert sorted(p["role"] for p in snapshot) == ["CIVILIAN", "DETECTIVE", "HACKER", "MAFIA"]
    rounds_out = {p["player_id"]: p["eliminated_in_round"] for p in snapshot}
    assert rounds_out[players[3]["player_id"]] == 3                      # Dee: out in round 3
    assert [rounds_out[p["player_id"]] for p in players[:3]] == [None, None, None]
    r = answer(api, code, players[0], ids(api, code, players[0])["C10"], "A")
    assert r.status_code == 409 and error_code(r) == "WRONG_PHASE"


def test_seven_solves_do_not_escape(api):
    code, players = new_game(api)
    for rnd in range(1, 5):
        open_round(api, code, rnd)
        round_ids = ids(api, code, players[0])
        labels = ROUND_PAIRS[rnd] if rnd < 4 else ROUND_PAIRS[rnd][:1]
        for i, label in enumerate(labels):
            answer(api, code, players[i], round_ids[label], RIGHT[label])
    b = board(api, code, players[0])
    assert (b["solved_count"], b["phase"], b["winner"]) == (7, "CHALLENGE", None)


# ---------- answering at the same moment ----------

def run_together(calls):
    """Start all calls at the same instant (threads + a barrier). Returns results or exceptions."""
    barrier = threading.Barrier(len(calls))
    results = [None] * len(calls)

    def worker(i, call):
        barrier.wait()
        try:
            results[i] = call()
        except Exception as exc:  # noqa: BLE001 -- the test inspects it
            results[i] = exc

    threads = [threading.Thread(target=worker, args=(i, c)) for i, c in enumerate(calls)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=30)
    return results


def test_four_correct_answers_at_once_count_only_once(api):
    code, players = new_game(api)
    open_round(api, code, 1)
    c1 = ids(api, code, players[0])["C1"]
    results = run_together([
        (lambda p=p: api.service.answer(code, f"Bearer {p['player_token']}", c1, "6")) for p in players
    ])
    assert all(not isinstance(r, Exception) for r in results), results
    assert all(r.correct for r in results)
    assert sorted(r.already_solved for r in results) == [False, True, True, True]
    rows = db_attempts(api, code)
    assert len(rows) == 4 and sum(r["counts_toward_progress"] for r in rows) == 1
    assert board(api, code, players[0])["solved_count"] == 1


def test_wrong_answers_at_once_each_cost_15_seconds(api):
    code, players = new_game(api)
    deadline = open_round(api, code, 1)
    c1 = ids(api, code, players[0])["C1"]
    results = run_together([
        (lambda p=p: api.service.answer(code, f"Bearer {p['player_token']}", c1, "7")) for p in players[:3]
    ])
    assert all(not isinstance(r, Exception) and r.correct is False for r in results), results
    assert db_deadline(api, code) == deadline - timedelta(seconds=45)  # none of the penalties got lost


# ---------- time zones (the original Week 2 bug) ----------

def test_countdown_is_the_same_when_the_database_uses_another_time_zone(api, test_url):
    code, players = new_game(api)
    deadline = open_round(api, code, 1)
    new_york = create_engine(test_url, connect_args={"options": "-c timezone=America/New_York"})
    try:
        service = ChallengeService(PostgresChallengeRepository(new_york), clock=api.clock)
        b = service.board(code, f"Bearer {players[0]['player_token']}")
        assert b.deadline == deadline and b.deadline.utcoffset() == timedelta(0)
        assert b.seconds_remaining == SECONDS
        api.clock.advance(30)
        assert service.answer(code, f"Bearer {players[0]['player_token']}", b.challenges[0].challenge_id,
                              "6").seconds_remaining == SECONDS - 30
    finally:
        new_york.dispose()


# ---------- the dev command ----------

def test_dev_command_opens_the_challenge_phase(api, capsys):
    code, players = new_game(api)
    assert dev.main(["open-challenge", code.lower(), "--round", "2", "--seconds", "60"], engine=api.engine) == 0
    assert "round 2 CHALLENGE is open for 60 s" in capsys.readouterr().out
    with api.engine.connect() as c:
        phase, rnd, started, deadline = c.execute(text(
            "SELECT phase, current_round, phase_started_at, phase_deadline FROM sessions WHERE room_code = :c"),
            {"c": code}).one()
    assert (phase, rnd) == ("CHALLENGE", 2) and deadline - started == timedelta(seconds=60)
    assert dev.main(["open-challenge", "ZZZZZ2", "--round", "1"], engine=api.engine) == 1


def test_dev_reset_forgets_only_that_rounds_answers_in_that_room(api):
    code, players = new_game(api)
    other_code, others = new_game(api)
    open_round(api, code, 1)
    open_round(api, other_code, 1)
    answer(api, code, players[0], ids(api, code, players[0])["C1"], "7")
    answer(api, other_code, others[0], ids(api, other_code, others[0])["C1"], "7")
    assert dev.main(["open-challenge", code, "--round", "1", "--reset"], engine=api.engine) == 0
    assert db_attempts(api, code) == [] and len(db_attempts(api, other_code)) == 1
    c1 = board(api, code, players[0])["challenges"][0]
    assert (c1["attempts_left"], c1["tries_left"], c1["you_tried"]) == (1, 3, False)


def test_open_challenge_refuses_rooms_that_have_not_started(api):
    code, _ = new_game(api, start=False)
    with pytest.raises(SessionError) as err:
        api.service.open_challenge(code, 1)
    assert err.value.code == "GAME_NOT_STARTED"


# ---------- Jiya's real session routes on our adapter ----------

def test_real_session_routes_create_join_full_room_and_start(api):
    code, players = new_game(api, start=False)
    assert [p["player_count"] for p in players] == [1, 2, 3, 4]
    assert players[0]["is_host"] and not any(p["is_host"] for p in players[1:])
    full = api.client.post(f"/api/sessions/{code}/join", json={"display_name": "Eve"})
    assert full.status_code == 409 and error_code(full) == "ROOM_FULL"
    not_host = api.client.post(f"/api/sessions/{code}/start", json={}, headers=auth(players[1]))
    assert not_host.status_code == 403 and error_code(not_host) == "HOST_ONLY"
    lobby = api.client.get(f"/api/sessions/{code}", headers=auth(players[2])).json()
    assert lobby["player_count"] == 4 and lobby["host_player_id"] == players[0]["player_id"]
    started = api.client.post(f"/api/sessions/{code}/start", json={}, headers=auth(players[0]))
    assert started.status_code == 200
    assert started.json()["phase"] == "SABOTAGE" and started.json()["my_role"] in \
        {"MAFIA", "DETECTIVE", "HACKER", "CIVILIAN"}
    again = api.client.post(f"/api/sessions/{code}/start", json={}, headers=auth(players[0]))
    assert again.status_code == 409 and error_code(again) == "GAME_ALREADY_STARTED"
    with api.engine.connect() as c:
        assert c.execute(text("SELECT count(*) FROM role_assignments")).scalar_one() == 4


def test_health(api):
    assert api.client.get("/health").json() == {"status": "ok"}
