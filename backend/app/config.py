"""Reads settings (like the database address) from the .env file.

.env is NOT committed to git (it has your password). .env.example shows what goes in it.
"""

import os
from pathlib import Path

from dotenv import load_dotenv

REPO_ROOT = Path(__file__).resolve().parents[2]
load_dotenv(REPO_ROOT / ".env")


def _require(name: str) -> str:
    value = os.environ.get(name)
    if not value:
        raise RuntimeError(
            f"{name} is not set. Copy .env.example to .env and fill in your PostgreSQL password."
        )
    return value


def database_url() -> str:
    """The everyday development database (codemafia_redo_dev)."""
    return _require("DATABASE_URL")


def test_database_url() -> str:
    """The database the tests are allowed to wipe (codemafia_redo_test)."""
    return _require("TEST_DATABASE_URL")
