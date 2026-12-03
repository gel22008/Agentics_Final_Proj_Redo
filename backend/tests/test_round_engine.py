"""Week 3/4: Jiya's round engine (copied UNCHANGED from the team's main) running on OUR database.

The engine has no background timer: every GET /game first applies every phase change whose
deadline has passed. So the tests move a fake clock forward and read /game, exactly like a tab
polling. Both the engine and the challenge service use the same fake clock.

Phase lengths are the team defaults: SABOTAGE 15, CHALLENGE 120, DISCUSSION 60, VOTING 30,
ROUND_RESULTS 10 seconds.
"""

from datetime import timedelta
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from backend.app.challenges.service import ChallengeService
from backend.app.db.challenge_adapter import PostgresChallengeRepository
from backend.app.db.game_adapter import PostgresGameRepository
from backend.app.game.rules import PhaseTimings
from backend.app.game.service import GameService
from backend.app.main import create_app
from backend.tests.test_challenge_api import RIGHT, WRONG, FakeClock, auth, error_code, new_game

TIMINGS = PhaseTimings()  # 15, 120, 60, 30, 10


@pytest.fixture
def eng(engine):
    clock = FakeClock()
    challenges = ChallengeService(PostgresChallengeRepository(engine), clock=clock,
                                  challenge_seconds=TIMINGS.challenge)
    game = GameService(PostgresGameRepository(engine), timings=TIMINGS, clock=clock)
    with TestClient(create_app(engine, challenge_service=challenges, game_service=game)) as client:
        yield SimpleNamespace(client=client, clock=clock, engine=engine, challenges=challenges, game=game)
    with engine.begin() as c:
        c.execute(text("TRUNCATE results, sessions CASCADE"))


# ---------- helpers ----------

def snap(eng, code, player):
    r = eng.client.get(f"/api/sessions/{code}/game", headers=auth(player))
    assert r.status_code == 200, r.text
    return r.json()


def go_to(eng, code, player, phase, rnd):
    """Let the fake clock run until the game reaches (phase, round)."""
    for _ in range(60):
        s = snap(eng, code, player)
        if (s["phase"], s["round"]) == (phase, rnd):
            return s
        assert s["phase"] != "GAME_OVER", s
        eng.clock.advance(max(1, s["seconds_remaining"] or 1))
    raise AssertionError(f"never reached {phase} round {rnd}")


def board(eng, code, player):
    r = eng.client.get(f"/api/sessions/{code}/challenges", headers=auth(player))
    assert r.status_code == 200, r.text
    return r.json()


def answer(eng, code, player, challenge_id, value, **extra):
    return eng.client.post(f"/api/sessions/{code}/answers", headers=auth(player),
                           json={"challenge_id": challenge_id, "answer": value, **extra})


def vote(eng, code, player, rnd, target):
    return eng.client.post(f"/api/sessions/{code}/votes", headers=auth(player),
                           json={"round": rnd, "candidate_player_id": target["player_id"]})


def roles(eng, code):
    with eng.engine.connect() as c:
        rows = c.execute(text(
            "SELECT r.player_id::text, r.role FROM role_assignments r JOIN sessions s ON s.id = r.session_id "
            "WHERE s.room_code = :c"), {"c": code}).all()
    return dict(rows)


def mafia_and_others(eng, code, players):
    by_role = roles(eng, code)
    mafia = next(p for p in players if by_role[p["player_id"]] == "MAFIA")
    return mafia, [p for p in players if p is not mafia]


def solve_round(eng, code, solvers):
    cards = board(eng, code, solvers[0])["challenges"]
    for p, card in zip(solvers, cards):
        r = answer(eng, code, p, card["challenge_id"], RIGHT[card["label"]])
        assert r.status_code == 200 and r.json()["correct"], r.text


# ---------- the timeline ----------

def test_first_read_opens_the_sabotage_window(eng):
    code, players = new_game(eng)
    s = snap(eng, code, players[0])
    assert (s["phase"], s["round"], s["seconds_remaining"]) == ("SABOTAGE", 1, TIMINGS.sabotage)
    assert s["me"]["player_id"] == players[0]["player_id"] and s["me"]["role"] in roles(eng, code).values()
    assert s["solved_count"] == 0 and s["escape_target"] == 8 and s["result"] is None


def test_engine_opens_the_challenge_and_both_services_share_one_timer(eng):
    code, players = new_game(eng)
    s = go_to(eng, code, players[0], "CHALLENGE", 1)
    assert s["seconds_remaining"] == TIMINGS.challenge
    b = board(eng, code, players[1])
    assert b["phase"] == "CHALLENGE" and b["seconds_remaining"] == TIMINGS.challenge
    assert b["deadline"].replace("Z", "+00:00")[:19] == s["phase_deadline"][:19]  # same deadline
    assert [c["label"] for c in b["challenges"]] == ["C1", "E2"]


def test_a_wrong_answer_shortens_the_engines_challenge_window(eng):
    code, players = new_game(eng)
    go_to(eng, code, players[0], "CHALLENGE", 1)
    c1 = board(eng, code, players[0])["challenges"][0]["challenge_id"]
    assert answer(eng, code, players[0], c1, WRONG["C1"]).json()["penalty_seconds"] == 15
    assert snap(eng, code, players[1])["seconds_remaining"] == TIMINGS.challenge - 15


def test_solving_both_moves_the_engine_on_early(eng):
    code, players = new_game(eng)
    go_to(eng, code, players[0], "CHALLENGE", 1)
    eng.clock.advance(20)
    solve_round(eng, code, players[:2])
    s = snap(eng, code, players[2])
    assert (s["phase"], s["round"], s["solved_count"]) == ("DISCUSSION", 1, 2)


def test_every_answer_raises_the_state_version(eng):
    code, players = new_game(eng)
    before = go_to(eng, code, players[0], "CHALLENGE", 1)["state_version"]
    c1 = board(eng, code, players[0])["challenges"][0]["challenge_id"]
    answer(eng, code, players[0], c1, WRONG["C1"])
    assert snap(eng, code, players[0])["state_version"] > before


def test_an_answer_from_an_older_round_is_stale(eng):
    code, players = new_game(eng)
    go_to(eng, code, players[0], "CHALLENGE", 2)
    c3 = board(eng, code, players[0])["challenges"][0]["challenge_id"]
    r = answer(eng, code, players[0], c3, "C", round=1)
    assert r.status_code == 409 and error_code(r) == "STALE_STATE"
    assert answer(eng, code, players[0], c3, RIGHT["C3"], round=2).status_code == 200


def test_last_seen_marks_who_is_connected(eng):
    code, players = new_game(eng)
    s = snap(eng, code, players[0])
    connected = {p["player_id"]: p["connected"] for p in s["players"]}
    assert connected[players[0]["player_id"]] is True and connected[players[1]["player_id"]] is False
    snap(eng, code, players[1])
    s = snap(eng, code, players[0])
    assert {p["player_id"]: p["connected"] for p in s["players"]}[players[1]["player_id"]] is True
    eng.clock.advance(11)  # nobody checked in for > 10 s
    s = snap(eng, code, players[0])
    assert {p["player_id"]: p["connected"] for p in s["players"]}[players[1]["player_id"]] is False


# ---------- sabotage ----------

def test_reduce_time_cuts_the_next_challenge_window_by_30_seconds(eng):
    code, players = new_game(eng)
    mafia, others = mafia_and_others(eng, code, players)
    snap(eng, code, mafia)
    r = eng.client.post(f"/api/sessions/{code}/sabotage", headers=auth(mafia),
                        json={"round": 1, "action": "REDUCE_TIME"})
    assert r.status_code == 200, r.text
    s = go_to(eng, code, others[0], "CHALLENGE", 1)
    assert s["seconds_remaining"] == TIMINGS.challenge - 30 and s["effects"]["time_reduced"] is True
    assert board(eng, code, others[0])["seconds_remaining"] == TIMINGS.challenge - 30


def test_hide_clue_hides_the_escape_clue_for_30_seconds_only(eng):
    code, players = new_game(eng)
    mafia, others = mafia_and_others(eng, code, players)
    snap(eng, code, mafia)
    eng.client.post(f"/api/sessions/{code}/sabotage", headers=auth(mafia), json={"round": 1, "action": "HIDE_CLUE"})
    go_to(eng, code, others[0], "CHALLENGE", 1)
    b = board(eng, code, others[0])
    coding, escape = b["challenges"]
    assert b["clue_hidden_until"] is not None
    assert "hidden by a sabotage" in escape["prompt"] and escape["hint"] is None and escape["hint_hidden"]
    assert "hidden" not in coding["prompt"] and coding["hint"]  # only the escape puzzle is hidden
    eng.clock.advance(31)
    b = board(eng, code, others[0])
    assert b["clue_hidden_until"] is None and "hidden by a sabotage" not in b["challenges"][1]["prompt"]


def test_only_the_mafia_can_sabotage(eng):
    code, players = new_game(eng)
    _, others = mafia_and_others(eng, code, players)
    snap(eng, code, others[0])
    r = eng.client.post(f"/api/sessions/{code}/sabotage", headers=auth(others[0]),
                        json={"round": 1, "action": "HIDE_CLUE"})
    assert r.status_code == 403


# ---------- voting and the other ways a game ends ----------

def test_rounds_1_and_2_never_eliminate(eng):
    code, players = new_game(eng)
    go_to(eng, code, players[0], "VOTING", 1)
    for p in players[1:]:
        assert vote(eng, code, p, 1, players[0]).status_code == 200
    assert vote(eng, code, players[0], 1, players[1]).status_code == 200  # everyone voted: closes now
    s = snap(eng, code, players[0])
    assert s["last_round"]["eliminated_player_id"] is None and all(p["is_active"] for p in s["players"])


def test_round_3_majority_eliminates_and_the_eliminated_player_cannot_answer(eng):
    code, players = new_game(eng)
    mafia, others = mafia_and_others(eng, code, players)
    target = others[0]
    go_to(eng, code, players[0], "VOTING", 3)
    for p in [mafia, others[1], others[2]]:  # 3 of 4 = majority
        assert vote(eng, code, p, 3, target).status_code == 200
    assert vote(eng, code, target, 3, others[1]).status_code == 200  # everyone voted: closes now
    s = snap(eng, code, mafia)
    assert s["last_round"]["eliminated_player_id"] == target["player_id"]
    go_to(eng, code, mafia, "CHALLENGE", 4)
    c = board(eng, code, target)["challenges"][0]
    r = answer(eng, code, target, c["challenge_id"], RIGHT[c["label"]])
    assert r.status_code == 403 and error_code(r) == "PLAYER_ELIMINATED"
    with eng.engine.connect() as conn:
        assert conn.execute(text("SELECT eliminated_in_round FROM players WHERE id = :i"),
                            {"i": target["player_id"]}).scalar_one() == 3


def test_voting_out_the_mafia_ends_the_game_with_scores(eng):
    code, players = new_game(eng)
    mafia, others = mafia_and_others(eng, code, players)
    go_to(eng, code, players[0], "CHALLENGE", 1)
    solve_round(eng, code, [others[0], mafia])  # others[0] solves C1, mafia solves E2
    go_to(eng, code, players[0], "VOTING", 3)
    for p in others:
        assert vote(eng, code, p, 3, mafia).status_code == 200
    assert vote(eng, code, mafia, 3, others[0]).status_code == 200  # everyone voted: closes now
    s = snap(eng, code, others[1])
    assert s["phase"] == "GAME_OVER" and s["result"] == {"winner": "NON_MAFIA", "reason": "MAFIA_ELIMINATED"}
    r = eng.client.get(f"/api/sessions/{code}/results", headers=auth(others[2])).json()
    scores = {p["player_id"]: p["score"] for p in r["players"]}
    assert scores[others[0]["player_id"]] == 110  # won (+100) and solved one (+10)
    assert scores[others[1]["player_id"]] == 100
    assert scores[mafia["player_id"]] == 10     # lost, but solved one
    assert (r["winner"], r["reason"], r["final_round"], r["solved_count"]) == ("NON_MAFIA", "MAFIA_ELIMINATED", 3, 2)


def test_nobody_voted_out_and_no_escape_means_the_mafia_wins_after_round_5(eng):
    code, players = new_game(eng)
    snap(eng, code, players[0])
    eng.clock.advance(5 * 60 * 60)  # far past the end of round 5: one read catches up every phase
    s = snap(eng, code, players[0])
    assert s["phase"] == "GAME_OVER" and s["round"] == 5
    assert s["result"] == {"winner": "MAFIA", "reason": "ROUND_LIMIT"}
    with eng.engine.connect() as c:
        assert c.execute(text("SELECT count(*) FROM round_outcomes")).scalar_one() == 5


def test_escaping_while_the_engine_runs(eng):
    code, players = new_game(eng)
    mafia, others = mafia_and_others(eng, code, players)
    for rnd in range(1, 5):
        go_to(eng, code, players[0], "CHALLENGE", rnd)
        solve_round(eng, code, others[:2])
    s = snap(eng, code, players[3])
    assert s["phase"] == "GAME_OVER" and s["result"] == {"winner": "NON_MAFIA", "reason": "ESCAPED"}
    assert s["solved_count"] == 8
    r = eng.client.get(f"/api/sessions/{code}/results", headers=auth(mafia)).json()
    scores = {p["player_id"]: p["score"] for p in r["players"]}
    assert scores[others[0]["player_id"]] == 140 and scores[others[1]["player_id"]] == 140
    assert scores[others[2]["player_id"]] == 100 and scores[mafia["player_id"]] == 0
    with eng.engine.connect() as c:
        snapshot = c.execute(text("SELECT players_snapshot FROM results")).scalar_one()
    assert sorted(p["score"] for p in snapshot) == [0, 100, 140, 140]
