"""Load the 10 challenges into the database.

Run it (from the repo's top folder, after `alembic upgrade head`):
    python -m backend.app.db.seed

Safe to run as many times as you like ("idempotent"):
  * a challenge that isn't there yet is added
  * a challenge that IS there (same label) is UPDATED in place, never copied
  * IDs never change, because each ID is made from the label (see challenges/loader.py)
"""

from sqlalchemy import func
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.engine import Connection

from backend.app.challenges.loader import load_challenge_rows
from backend.app.db.models import Challenge

# time_limit_seconds is deliberately NOT written: limits aren't decided yet.
UPDATABLE_COLUMNS = (
    "kind", "category", "round_number", "title", "prompt", "background", "code",
    "answer_type", "options", "accepted_answers", "hint", "explanation",
    "difficulty", "est_solve_seconds",
)


def seed_challenges(conn: Connection) -> int:
    """Insert-or-update every challenge. Returns how many challenges were written."""
    rows = load_challenge_rows()
    stmt = insert(Challenge).values(rows)
    stmt = stmt.on_conflict_do_update(
        index_elements=["label"],
        set_={**{c: stmt.excluded[c] for c in UPDATABLE_COLUMNS}, "updated_at": func.now()},
    )
    conn.execute(stmt)
    return len(rows)


def main() -> None:
    from backend.app.config import database_url
    from backend.app.db.base import make_engine

    engine = make_engine(database_url())
    with engine.begin() as conn:  # begin() = commit at the end, or undo everything on error
        count = seed_challenges(conn)
    engine.dispose()
    print(f"Seeded {count} challenges.")


if __name__ == "__main__":
    main()
