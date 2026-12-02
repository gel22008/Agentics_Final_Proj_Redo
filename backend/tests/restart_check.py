"""MANUAL check: a finished game survives a REAL PostgreSQL restart.

(Not run by pytest, because restarting PostgreSQL on Windows needs admin rights.)

Steps, from the repo's top folder with .venv activated:
  1. python -m backend.tests.restart_check write
  2. Restart PostgreSQL: open PowerShell AS ADMINISTRATOR and run
        Restart-Service postgresql-x64-18
     (or: Windows key -> "Services" -> postgresql-x64-18 -> Restart)
  3. python -m backend.tests.restart_check read
     -> should print "PASS" and then remove the test row.

Uses the TEST database, never your dev data.
"""

import sys

from sqlalchemy import delete, insert, select

from backend.app.config import test_database_url
from backend.app.db.base import make_engine
from backend.app.db.models import MatchResult

MARKER = "RST001"  # room code used to find our test row


def write() -> None:
    engine = make_engine(test_database_url())
    with engine.begin() as c:
        c.execute(delete(MatchResult).where(MatchResult.room_code == MARKER))
        c.execute(insert(MatchResult).values(
            room_code=MARKER, winner="MAFIA", win_reason="ROUND_LIMIT", rounds_played=5,
            challenges_solved=6, players_snapshot=[{"player_id": "22222222-2222-4222-8222-222222222222", "display_name": "P1", "role": "MAFIA"}]))
    engine.dispose()
    print("Saved a finished game. Now restart PostgreSQL, then run: python -m backend.tests.restart_check read")


def read() -> None:
    engine = make_engine(test_database_url())
    with engine.begin() as c:
        row = c.execute(select(MatchResult).where(MatchResult.room_code == MARKER)).mappings().first()
        if row and row["winner"] == "MAFIA" and row["challenges_solved"] == 6:
            print("PASS: the finished game was still there after the restart.")
            c.execute(delete(MatchResult).where(MatchResult.room_code == MARKER))
        else:
            print("FAIL: the finished game was NOT found. (Did you run 'write' first?)")
            sys.exit(1)
    engine.dispose()


if __name__ == "__main__":
    {"write": write, "read": read}.get(sys.argv[1] if len(sys.argv) > 1 else "", lambda: print(__doc__))()
