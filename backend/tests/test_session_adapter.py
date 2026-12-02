"""Conformance tests: does our PostgreSQL adapter keep the promises in Jiya's contract?

Jiya's own tests (on her branch) only use a fake in-memory store. Her
SESSION_INTEGRATION.md says real-PostgreSQL tests must prove: creation and
collision rollback, at least eight simultaneous joins with only three accepted,
duplicate starts, lock behavior, partial failures, and data surviving a restart.
That's what this file checks. These tests really commit data, so the database is
emptied after each one.

The join/start tests SIMULATE Jiya's service steps. Running her real SessionService
against this adapter is planned for Week 3 (integration).
"""

import threading
import uuid

import pytest
from sqlalchemy import text

from backend.app.db.base import make_engine
from backend.app.db.session_adapter import PostgresSessionRepository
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
from backend.tests.conftest import random_room_code, token_hash

CAPACITY = 4


@pytest.fixture
def repo(engine):
    yield PostgresSessionRepository(engine)
    with engine.begin() as c:  # leave no rooms behind for other tests
        c.execute(text("TRUNCATE results, sessions CASCADE"))


def new_player(session_id: str, name: str = "Player") -> Player:
    return Player(str(uuid.uuid4()), session_id, name, token_hash())


def new_room(code: str | None = None) -> tuple[Room, Player]:
    sid = str(uuid.uuid4())
    host = new_player(sid, "Host")
    return Room(sid, code or random_room_code(), host.player_id), host


def make_full_room(repo) -> tuple[Room, list[Player]]:
    room, host = new_room()
    with repo.transaction() as tx:
        tx.create_room(room, host)
    guests = [new_player(room.session_id, f"Guest {i}") for i in range(3)]
    for g in guests:
        with repo.transaction() as tx:
            tx.add_player(g)
    return room, [host, *guests]


def four_roles(players: list[Player]) -> dict[str, Role]:
    return {p.player_id: role for p, role in zip(players, Role)}


# ---------- create / read ----------

def test_create_room_then_read_it_back(repo):
    room, host = new_room()
    with repo.transaction() as tx:
        tx.create_room(room, host)
    with repo.transaction() as tx:
        got = tx.get_room(room.room_code, lock="shared")
        players = tx.list_players(room.session_id)
    assert got == Room(room.session_id, room.room_code, host.player_id, Phase.WAITING, 0)
    assert players == [host]


def test_unknown_room_code_returns_none(repo):
    with repo.transaction() as tx:
        assert tx.get_room("ZZZZZZ", lock="exclusive") is None


def test_find_player_by_hash_and_never_by_raw_token(repo):
    room, host = new_room()
    with repo.transaction() as tx:
        tx.create_room(room, host)
    with repo.transaction() as tx:
        assert tx.find_player_by_token_hash(host.token_hash) == host
        assert tx.find_player_by_token_hash("raw-token-not-a-hash") is None


def test_list_players_is_stable_and_includes_everyone(repo):
    room, players = make_full_room(repo)
    with repo.transaction() as tx:
        first = tx.list_players(room.session_id)
    with repo.transaction() as tx:
        second = tx.list_players(room.session_id)
    assert first == second
    assert {p.player_id for p in first} == {p.player_id for p in players}


def test_names_up_to_40_characters_from_jiyas_validation_are_saved(repo):
    room, host = new_room()
    long_name = Player(host.player_id, host.session_id, "N" * 40, host.token_hash)
    with repo.transaction() as tx:
        tx.create_room(room, long_name)
    with repo.transaction() as tx:
        assert tx.list_players(room.session_id)[0].display_name == "N" * 40


# ---------- collisions roll back and map to Jiya's error types ----------

def test_room_code_collision_is_reported_and_leaves_nothing_behind(repo):
    room1, host1 = new_room("ABC234")
    with repo.transaction() as tx:
        tx.create_room(room1, host1)
    room2, host2 = new_room("ABC234")
    with pytest.raises(RoomCodeCollision):
        with repo.transaction() as tx:
            tx.create_room(room2, host2)
    with repo.transaction() as tx:
        assert tx.find_player_by_token_hash(host2.token_hash) is None  # rolled back


def test_token_hash_collision_is_an_identity_collision(repo):
    room, host = new_room()
    with repo.transaction() as tx:
        tx.create_room(room, host)
    clone = Player(str(uuid.uuid4()), room.session_id, "Clone", host.token_hash)
    with pytest.raises(IdentityCollision):
        with repo.transaction() as tx:
            tx.add_player(clone)


def test_session_id_collision_is_an_identity_collision(repo):
    room, host = new_room()
    with repo.transaction() as tx:
        tx.create_room(room, host)
    same_id = Room(room.session_id, random_room_code(), host.player_id)
    other_host = Player(host.player_id, room.session_id, "Other", token_hash())
    with pytest.raises(IdentityCollision):
        with repo.transaction() as tx:
            tx.create_room(same_id, other_host)


def test_other_database_errors_are_generic_and_leak_nothing(repo):
    room, host = new_room()
    bad = Player(host.player_id, host.session_id, "   ", host.token_hash)  # blank name breaks a rule
    with pytest.raises(RepositoryError) as err:
        with repo.transaction() as tx:
            tx.create_room(room, bad)
    assert type(err.value) is RepositoryError          # not a collision type
    message = str(err.value)
    assert "ck_" not in message and "INSERT" not in message and host.token_hash not in message


def test_any_error_inside_the_block_rolls_everything_back(repo):
    room, host = new_room()
    with pytest.raises(ValueError):
        with repo.transaction() as tx:
            tx.create_room(room, host)
            raise ValueError("the service changed its mind")
    with repo.transaction() as tx:
        assert tx.get_room(room.room_code, lock="shared") is None


# ---------- starting the game ----------

def test_start_game_saves_four_roles_and_moves_to_round_1(repo, engine):
    room, players = make_full_room(repo)
    with repo.transaction() as tx:
        locked = tx.get_room(room.room_code, lock="exclusive")
        tx.start_game(locked.session_id, four_roles(players))
    with repo.transaction() as tx:
        got = tx.get_room(room.room_code, lock="shared")
        roles = tx.get_roles(room.session_id)
    assert (got.phase, got.round) == (Phase.SABOTAGE, 1)
    assert roles == four_roles(players)
    with engine.connect() as c:
        assert c.execute(text("SELECT started_at IS NOT NULL FROM sessions WHERE room_code = :c"),
                         {"c": room.room_code}).scalar_one()


def test_starting_twice_is_a_state_conflict_and_roles_never_change(repo):
    room, players = make_full_room(repo)
    first = four_roles(players)
    with repo.transaction() as tx:
        tx.start_game(room.session_id, first)
    reshuffled = {p.player_id: role for p, role in zip(players, reversed(list(Role)))}
    with pytest.raises(StateConflict):
        with repo.transaction() as tx:
            tx.start_game(room.session_id, reshuffled)
    with repo.transaction() as tx:
        assert tx.get_roles(room.session_id) == first


def test_a_bad_role_set_starts_nothing(repo):
    room, players = make_full_room(repo)
    all_mafia = {p.player_id: Role.MAFIA for p in players}
    with pytest.raises(RepositoryError):
        with repo.transaction() as tx:
            tx.start_game(room.session_id, all_mafia)
    with repo.transaction() as tx:
        assert tx.get_room(room.room_code, lock="shared").phase == Phase.WAITING
        assert tx.get_roles(room.session_id) == {}


# ---------- locks and concurrency (the part a fake store can't prove) ----------

def _join_like_jiyas_service(repo, code: str, results: list, barrier: threading.Barrier) -> None:
    """The same steps as SessionService.join: lock the room, count, then add."""
    barrier.wait()
    try:
        with repo.transaction() as tx:
            room = tx.get_room(code, lock="exclusive")
            if room.phase != Phase.WAITING:
                results.append("started")
                return
            if len(tx.list_players(room.session_id)) >= CAPACITY:
                results.append("full")
                return
            tx.add_player(new_player(room.session_id, "Racer"))
        results.append("joined")
    except Exception as exc:  # pragma: no cover - shown in the assertion message
        results.append(f"error: {exc!r}")


def test_eight_simultaneous_joins_only_three_get_in(repo):
    room, host = new_room()
    with repo.transaction() as tx:
        tx.create_room(room, host)
    results: list[str] = []
    barrier = threading.Barrier(8)
    threads = [threading.Thread(target=_join_like_jiyas_service, args=(repo, room.room_code, results, barrier))
               for _ in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=30)
    assert sorted(results) == ["full"] * 5 + ["joined"] * 3, results
    with repo.transaction() as tx:
        assert len(tx.list_players(room.session_id)) == CAPACITY


def test_two_simultaneous_starts_only_one_wins(repo):
    room, players = make_full_room(repo)
    outcomes: list[str] = []
    barrier = threading.Barrier(2)

    def start():
        barrier.wait()
        try:
            with repo.transaction() as tx:
                locked = tx.get_room(room.room_code, lock="exclusive")
                tx.start_game(locked.session_id, four_roles(players))
            outcomes.append("started")
        except StateConflict:
            outcomes.append("conflict")

    threads = [threading.Thread(target=start) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=30)
    assert sorted(outcomes) == ["conflict", "started"]
    with repo.transaction() as tx:
        assert len(tx.get_roles(room.session_id)) == 4


def test_shared_locks_allow_readers_but_block_writers(repo):
    room, host = new_room()
    with repo.transaction() as tx:
        tx.create_room(room, host)
    with repo.transaction() as reader:
        reader.get_room(room.room_code, lock="shared")  # lobby read holds a SHARE lock
        # A second reader is fine:
        with repo.transaction() as other_reader:
            assert other_reader.get_room(room.room_code, lock="shared") is not None
        # A writer (join/start) must wait; give up after 300 ms to prove it was blocked:
        with pytest.raises(RepositoryError):
            with repo.transaction() as writer:
                writer._conn.execute(text("SET LOCAL lock_timeout = '300ms'"))
                writer.get_room(room.room_code, lock="exclusive")


# ---------- survives a restart ----------

def test_rooms_tokens_and_roles_survive_an_app_restart(repo, engine, test_url):
    room, players = make_full_room(repo)
    with repo.transaction() as tx:
        tx.start_game(room.session_id, four_roles(players))
    engine.dispose()  # "restart": drop every connection
    fresh = make_engine(test_url)
    try:
        with PostgresSessionRepository(fresh).transaction() as tx:
            assert tx.get_room(room.room_code, lock="shared").phase == Phase.SABOTAGE
            assert tx.find_player_by_token_hash(players[2].token_hash) == players[2]
            assert tx.get_roles(room.session_id) == four_roles(players)
    finally:
        fresh.dispose()
