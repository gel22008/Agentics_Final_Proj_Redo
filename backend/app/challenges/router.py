"""Challenge routes. Same paths as the team's, and Jiya's SessionRoute, so errors look
identical everywhere: {"error": {"code", "message", "details"}} + Cache-Control: no-store."""

from collections.abc import Callable
from typing import Annotated

from fastapi import APIRouter, Depends, Header

from backend.app.challenges.schemas import AnswerInput, AnswerResult, Board
from backend.app.challenges.service import ChallengeService
from backend.app.sessions.router import SessionRoute


def create_challenge_router(service_dependency: Callable[..., ChallengeService]) -> APIRouter:
    router = APIRouter(prefix="/api/sessions", tags=["challenges"], route_class=SessionRoute)

    @router.get("/{code}/challenges", response_model=Board)
    def get_board(
        code: str,
        service: Annotated[ChallengeService, Depends(service_dependency)],
        authorization: Annotated[str | None, Header()] = None,
    ):
        return service.board(code, authorization)

    @router.post("/{code}/answers", response_model=AnswerResult)
    def submit_answer(
        code: str,
        body: AnswerInput,
        service: Annotated[ChallengeService, Depends(service_dependency)],
        authorization: Annotated[str | None, Header()] = None,
    ):
        return service.answer(code, authorization, body.challenge_id, body.answer, body.round)

    return router
