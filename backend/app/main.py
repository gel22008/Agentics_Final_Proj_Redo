"""STAND-IN FastAPI app for the redo. Michael owns the team's real app; this one only
wires our pieces together so they can be tested and played locally.

Run it (from the repo folder, with the venv active):
    uvicorn backend.app.main:create_app --factory --reload

--factory means nothing happens just by importing this file (no database connection,
no settings read), which keeps tests and tools safe.
"""

import os

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy.engine import Engine

from backend.app.challenges.router import create_challenge_router
from backend.app.challenges.service import ChallengeService
from backend.app.db.base import make_engine
from backend.app.db.challenge_adapter import PostgresChallengeRepository
from backend.app.db.results_adapter import PostgresMatchReader
from backend.app.db.session_adapter import PostgresSessionRepository
from backend.app.db.game_adapter import PostgresGameRepository
from backend.app.game.router import create_game_router
from backend.app.game.rules import PhaseTimings
from backend.app.game.service import GameService
from backend.app.results import ResultsService, create_results_router
from backend.app.middleware import RequestLimitsMiddleware  # the team's file, copied unchanged
from backend.app.sessions import SessionService, create_session_router

# Same setting names and defaults as the team's app (backend/app/config.py on main):
#   CODEMAFIA_CORS_ORIGINS    comma-separated frontend origins (never "*")
#   CODEMAFIA_MAX_BODY_BYTES  largest accepted request body, 1024..1048576 (default 16384)
# 4173 is `npm run preview` (the built app, security check S2).
DEFAULT_ORIGINS = "http://localhost:5173,http://127.0.0.1:5173,http://localhost:4173,http://127.0.0.1:4173"


def frontend_origins() -> list[str]:
    origins = [o.strip() for o in os.environ.get("CODEMAFIA_CORS_ORIGINS", DEFAULT_ORIGINS).split(",") if o.strip()]
    if "*" in origins:
        raise ValueError("Configure explicit frontend origins instead of '*'.")
    return origins


def max_body_bytes() -> int:
    value = int(os.environ.get("CODEMAFIA_MAX_BODY_BYTES", "16384"))
    if not 1024 <= value <= 1048576:
        raise ValueError("CODEMAFIA_MAX_BODY_BYTES must be between 1024 and 1048576.")
    return value


def create_app(engine: Engine | None = None, *, challenge_service: ChallengeService | None = None,
               game_service: GameService | None = None) -> FastAPI:
    if engine is None:
        from backend.app.config import database_url  # reads .env only when really starting the app
        engine = make_engine(database_url())
    session_repository = PostgresSessionRepository(engine)
    sessions = SessionService(session_repository)
    results = ResultsService(session_repository, PostgresMatchReader(engine))  # Michael's, unchanged
    # Jiya's round engine (unchanged) on our storage. Phase lengths: the team's setting
    # CODEMAFIA_PHASE_SECONDS, e.g. "8,60,20,20,6" for a fast test game.
    game = game_service or GameService(
        PostgresGameRepository(engine), timings=PhaseTimings.parse(os.environ.get("CODEMAFIA_PHASE_SECONDS")))
    challenges = challenge_service or ChallengeService(PostgresChallengeRepository(engine))

    app = FastAPI(title="CodeMafia redo (stand-in app)")
    # Same order as the team's app: request limits + protective headers, then CORS outside it.
    app.add_middleware(RequestLimitsMiddleware, max_body_bytes=max_body_bytes())
    app.add_middleware(
        CORSMiddleware,
        allow_origins=frontend_origins(),
        allow_methods=["GET", "POST"],
        allow_headers=["Authorization", "Content-Type"],
    )
    app.include_router(create_session_router(lambda: sessions))
    app.include_router(create_challenge_router(lambda: challenges))
    app.include_router(create_results_router(lambda: results))
    app.include_router(create_game_router(lambda: game))

    @app.get("/health")
    def health():
        return {"status": "ok"}

    return app
