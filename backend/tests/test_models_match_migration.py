"""EXTRA TEST: the Python models and the Alembic migration describe the SAME database.

Why: they are written separately (models.py and 0001_initial_schema.py). If someone
changes one and forgets the other, the code would expect columns that don't exist.
Alembic's compare_metadata lists every difference; we expect none.
(Note: Alembic can't compare CHECK rules; test_schema.py checks those directly.)
"""

from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext

from backend.app.db.base import Base


def test_models_and_migration_agree(engine):
    with engine.connect() as c:
        ctx = MigrationContext.configure(c, opts={"compare_type": True})
        differences = compare_metadata(ctx, Base.metadata)
    assert differences == [], "\n".join(str(d) for d in differences)
