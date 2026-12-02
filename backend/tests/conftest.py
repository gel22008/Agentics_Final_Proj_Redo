"""Shared test setup.

SAFETY: tests wipe and rebuild the database they use, so they ONLY run against a
database whose name ends in "_test" (codemafia_redo_test). Your dev data is never touched.

How the database tests are organized:
  * Once per test run: wipe the test database, run the real Alembic migration, run the real seed.
  * Most tests then get `conn`: a connection inside a transaction that is UNDONE after the
    test, so tests can't affect each other.
  * Tests that must really save data (restart / reset tests) clean up after themselves.
"""

import hashlib
import secrets
import uuid
from contextlib import contextmanager

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import insert, text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import IntegrityError

from backend.app.config import REPO_ROOT, test_database_url
from backend.app.db.base import make_engine
from backend.app.db.models import GameSession, Player, RoleAssignment
from backend.app.db.seed import seed_challenges


# ---------- database connection ----------

@pytest.fixture(scope="session")
def test_url() -> str:
    url = test_database_url()
    db_name = make_url(url).database or ""
    if not db_name.endswith("_test"):
        pytest.exit(f"Refusing to run: TEST_DATABASE_URL points at '{db_name}', which doesn't end in _test.")
    return url


def alembic_config(url: str) -> Config:
    cfg = Config(str(REPO_ROOT / "alembic.ini"))
    cfg.set_main_option("script_location", str(REPO_ROOT / "backend" / "migrations"))
    cfg.set_main_option("sqlalchemy.url", url.replace("%", "%%"))
    cfg.attributes["configure_logger"] = False  # keep pytest's output tidy
    return cfg


def wipe_database(engine) -> None:
    """Remove EVERYTHING in the test database (tables, alembic history)."""
    with engine.begin() as conn:
        conn.execute(text("DROP SCHEMA public CASCADE"))
        conn.execute(text("CREATE SCHEMA public"))


@pytest.fixture(scope="session")
def alembic_cfg(test_url) -> Config:
    return alembic_config(test_url)


@pytest.fixture(scope="session")
def engine(test_url, alembic_cfg):
    """A fully built test database: wiped, migrated with Alembic, and seeded."""
    eng = make_engine(test_url)
    wipe_database(eng)
    command.upgrade(alembic_cfg, "head")
    with eng.begin() as conn:
        seed_challenges(conn)
    yield eng
    eng.dispose()


@pytest.fixture
def conn(engine):
    """A connection whose changes are all undone when the test ends."""
    with engine.connect() as c:
        trans = c.begin()
        yield c
        trans.rollback()


@contextmanager
def rejected(conn, constraint_name: str | None = None):
    """Expect the database to REFUSE what happens inside this block.

    Uses a savepoint, so after the refusal the test can keep using `conn`.
    If constraint_name is given, also checks WHICH rule refused it.
    """
    savepoint = conn.begin_nested()
    with pytest.raises(IntegrityError) as err:
        yield
    savepoint.rollback()
    if constraint_name is not None:
        assert constraint_name in str(err.value), f"expected {constraint_name}, got: {err.value}"


# ---------- helpers that create rows ----------

def random_room_code() -> str:
    alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
    return "".join(secrets.choice(alphabet) for _ in range(6))


def token_hash() -> str:
    """What Jiya's code would store: the SHA-256 of a random secret token."""
    return hashlib.sha256(secrets.token_urlsafe(32).encode()).hexdigest()


def make_session(conn, *, room_code=None, phase="WAITING", current_round=0) -> uuid.UUID:
    return conn.execute(
        insert(GameSession)
        .values(room_code=room_code or random_room_code(), phase=phase, current_round=current_round)
        .returning(GameSession.id)
    ).scalar_one()


def make_player(conn, session_id, name="Player", *, is_host=False) -> uuid.UUID:
    return conn.execute(
        insert(Player)
        .values(session_id=session_id, display_name=name, token_hash=token_hash(), is_host=is_host)
        .returning(Player.id)
    ).scalar_one()


def make_full_room(conn, phase="CHALLENGE", current_round=1):
    """A started room with 4 players and one of each role. Returns (session_id, {role: player_id})."""
    sid = make_session(conn, phase=phase, current_round=current_round)
    roles = {}
    for i, role in enumerate(("MAFIA", "DETECTIVE", "HACKER", "CIVILIAN")):
        pid = make_player(conn, sid, f"P{i + 1}", is_host=(i == 0))
        conn.execute(insert(RoleAssignment).values(session_id=sid, player_id=pid, role=role))
        roles[role] = pid
    return sid, roles


def challenge_id(conn, label: str) -> uuid.UUID:
    return conn.execute(text("SELECT id FROM challenges WHERE label = :l"), {"l": label}).scalar_one()
