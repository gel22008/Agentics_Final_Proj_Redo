"""REDO BRIDGE FILE, not Jiya's original.

Jiya's round engine (service.py, rules.py, schemas.py, router.py in this folder) is copied
UNCHANGED from the team repo. Her service.py does `from .postgres import GamePlayerRecord,
PostgresGameTransaction`, so a file with this name has to exist.

The team's postgres.py talks to the team's raw-SQL tables. The redo's database is Gabriella's
(tracker CM-11-GA-1), so the storage lives in backend/app/db/game_adapter.py and this file
only re-exports it under the names Jiya's code expects. Nothing about her engine changes.
"""

from backend.app.db.game_adapter import (  # noqa: F401 -- re-exported for Jiya's service.py
    GamePlayerRecord,
    PhaseClock,
    PostgresGameRepository,
    PostgresGameTransaction,
    RoundOutcomeRecord,
)
