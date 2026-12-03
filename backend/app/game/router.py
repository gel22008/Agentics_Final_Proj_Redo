"""Round-engine routes. Reuses the session error envelope and no-store caching."""

from collections.abc import Callable
from typing import Annotated

from fastapi import APIRouter, Depends, Header, Response

from backend.app.sessions.router import SessionRoute

from .schemas import (
    GameSnapshot,
    SabotageAccepted,
    SabotageInput,
    VoteAccepted,
    VoteInput,
)
from .service import GameService


def create_game_router(service_dependency: Callable[..., GameService]) -> APIRouter:
    router = APIRouter(prefix="/api/sessions", tags=["game"], route_class=SessionRoute)

    @router.get("/{code}/game", response_model=GameSnapshot)
    def get_game(
        code: str,
        response: Response,
        service: Annotated[GameService, Depends(service_dependency)],
        authorization: Annotated[str | None, Header()] = None,
    ):
        response.headers["Vary"] = "Authorization"
        response.headers["Pragma"] = "no-cache"
        return service.snapshot(code, authorization)

    @router.post("/{code}/votes", response_model=VoteAccepted)
    def cast_vote(
        code: str,
        body: VoteInput,
        service: Annotated[GameService, Depends(service_dependency)],
        authorization: Annotated[str | None, Header()] = None,
    ):
        return service.vote(code, authorization, body.round, body.candidate_player_id)

    @router.post("/{code}/sabotage", response_model=SabotageAccepted)
    def sabotage(
        code: str,
        body: SabotageInput,
        service: Annotated[GameService, Depends(service_dependency)],
        authorization: Annotated[str | None, Header()] = None,
    ):
        return service.sabotage(code, authorization, body.round, body.action)

    return router
