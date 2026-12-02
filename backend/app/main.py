"""STAND-IN FastAPI app for the redo. Michael owns the team's real app; this one only
wires our pieces together so they can be tested and played locally.

Run it (from the repo folder, with the venv active):
    uvicorn backend.app.main:create_app --factory --reload

--factory means nothing happens just by importing this file (no database connection,
no settings read), which keeps tests and tools safe.
"""

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy.engine import Engine

from backend.app.challenges.router import create_challenge_router
from backend.app.challenges.service import ChallengeService
from backend.app.db.base import make_engine
from backend.app.db.challenge_adapter import PostgresChallengeRepository
from backend.app.db.results_adapter import PostgresMatchReader
from backend.app.db.session_adapter import PostgresSessionRepository
from backend.app.results import ResultsService, create_results_router
from backend.app.sessions import SessionService, create_session_router

# The Vite dev server (the frontend in Batch B).
FRONTEND_ORIGINS = ["http://localhost:5173", "http://127.0.0.1:5173"]


def create_app(engine: Engine | None = None, *, challenge_service: ChallengeService | None = None) -> FastAPI:
    if engine is None:
        from backend.app.config import database_url  # reads .env only when really starting the app
        engine = make_engine(database_url())
    session_repository = PostgresSessionRepository(engine)
    sessions = SessionService(session_repository)
    results = ResultsService(session_repository, PostgresMatchReader(engine))  # Michael's, unchanged
    challenges = challenge_service or ChallengeService(PostgresChallengeRepository(engine))

    app = FastAPI(title="CodeMafia redo (stand-in app)")
    app.add_middleware(
        CORSMiddleware,
        allow_origins=FRONTEND_ORIGINS,
        allow_methods=["GET", "POST"],
        allow_headers=["Authorization", "Content-Type"],
    )
    app.include_router(create_session_router(lambda: sessions))
    app.include_router(create_challenge_router(lambda: challenges))
    app.include_router(create_results_router(lambda: results))

    @app.get("/health")
    def health():
        return {"status": "ok"}

    return app
