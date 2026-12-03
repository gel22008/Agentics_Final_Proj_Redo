"""What goes in and out of the challenge API.

Paths and field names match the team's challenge API (so their screens could call it).
Fields marked NEW are additions; nothing the team had was renamed or removed.
Answer keys are not a field anywhere here, so they can't be sent even by mistake.
"""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from backend.app.sessions.repository import Phase

Status = Literal["OPEN", "SOLVED", "CLOSED"]


class AnswerInput(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    # Our challenge IDs are UUIDs (36 characters). The team's limit was 20 (their IDs were "CM01").
    challenge_id: str = Field(min_length=1, max_length=36)
    answer: str = Field(min_length=1, max_length=500)
    # Week 3/4 (team rule): the round the tab is answering in; an older round gets 409 STALE_STATE.
    round: int | None = Field(default=None, ge=1, le=5)


class OptionOut(BaseModel):
    id: str
    text: str


class BoardChallenge(BaseModel):
    challenge_id: str
    type: Literal["CODING", "ESCAPE"]
    prompt: str
    status: Status
    attempts_left: int          # what THIS player can still use on it (0 or 1)
    # ---- NEW ----
    tries_left: int             # the team's shared tries left
    you_tried: bool
    label: str
    title: str
    category: str
    background: str | None
    code: str | None
    answer_type: str
    options: list[OptionOut] | None
    hint: str | None
    hint_hidden: bool
    explanation: str | None     # only once the challenge is SOLVED or CLOSED
    correct_answer: str | None  # only once the challenge is SOLVED or CLOSED (e.g. "B" or "6")


class Board(BaseModel):
    room_code: str
    phase: Phase
    round: int
    solved_count: int
    escape_target: int
    total_challenges: int
    deadline: datetime | None
    seconds_remaining: int
    winner: str | None
    clue_hidden_until: datetime | None   # NEW (stays empty until sabotage exists)
    challenges: list[BoardChallenge]


class AnswerResult(BaseModel):
    challenge_id: str
    correct: bool
    solved_count: int
    escape_target: int
    attempts_left: int
    penalty_seconds: int
    deadline: datetime | None
    seconds_remaining: int
    phase: Phase
    winner: str | None
    # ---- NEW ----
    already_solved: bool
    tries_left: int
