"""REQUIRED TEST 4: the database can be reset and rebuilt with no problems.

Why: teammates will reset their databases all the time (new migration, messed-up data).
If "tear down" or "build up" is broken, everyone gets stuck. This runs the REAL Alembic
downgrade and upgrade, twice, and checks we end up exactly where we started.
"""

from alembic import command
from sqlalchemy import inspect

from backend.app.db.models import ALL_TABLES
from backend.app.db.seed import seed_challenges

# Week 1: the 7 tables of migration 0001. Week 3/4: + 3 tables from 0002 (round engine).
ALL = set(ALL_TABLES)


def _tables(engine):
    return set(inspect(engine).get_table_names()) - {"alembic_version"}


def _challenge_ids(engine):
    with engine.connect() as c:
        return dict(c.exec_driver_sql("SELECT label, id FROM challenges").all())


def test_reset_and_rebuild_twice(engine, alembic_cfg):
    ids_before = _challenge_ids(engine)
    assert _tables(engine) == ALL

    for _ in range(2):
        command.downgrade(alembic_cfg, "base")   # remove every table
        assert _tables(engine) == set()
        command.upgrade(alembic_cfg, "head")     # build them again (0001, then 0002)
        assert _tables(engine) == ALL
        with engine.begin() as c:
            seed_challenges(c)

    # Same 10 challenges, same IDs as before the reset.
    assert _challenge_ids(engine) == ids_before
