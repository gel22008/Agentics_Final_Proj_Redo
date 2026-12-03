"""Transport models for the synchronized game snapshot and player actions.

Response models are explicit allowlists: no tokens, answer keys, other players'
roles or individual votes are ever serialized here.
"""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from backend.app.matches import Winner, WinReason
from backend.app.sabotage import SabotageAction
from backend.app.sessions.repository import Phase, Role


class VoteInput(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    # The round the client believes it is voting in. A stale client is rejected.
    round: int = Field(ge=1, le=5)
    candidate_player_id: str = Field(min_length=1, max_length=64)


class SabotageInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    round: int = Field(ge=1, le=5, strict=True)
    action: SabotageAction


class GamePlayer(BaseModel):
    player_id: str
    display_name: str
    is_host: bool
    is_active: bool
    connected: bool


class MyPlayer(BaseModel):
    player_id: str
    display_name: str
    is_host: bool
    is_active: bool
    role: Role


class VotingStatus(BaseModel):
    """Aggregate only: who voted for whom stays private."""

    votes_cast: int
    eligible_voters: int
    has_voted: bool
    my_vote: str | None
    can_eliminate: bool
    threshold: int


class SabotageStatus(BaseModel):
    """Present only in the Mafia player's own snapshot."""

    remaining: int
    used_this_round: SabotageAction | None
    can_act: bool


class RoundEffects(BaseModel):
    """Public effects in the current round (everyone can observe them in play)."""

    time_reduced: bool
    clue_hidden_until: str | None


class RoundOutcome(BaseModel):
    round: int
    votes_cast: int
    eliminated_player_id: str | None
    elimination_round: bool


class GameResult(BaseModel):
    winner: Winner
    reason: WinReason


class GameSnapshot(BaseModel):
    room_code: str
    state_version: int
    phase: Phase
    round: int
    final_round: Literal[5]
    phase_started_at: str | None
    phase_deadline: str | None
    seconds_remaining: int | None
    server_time: str
    solved_count: int
    escape_target: int
    me: MyPlayer
    players: list[GamePlayer]
    voting: VotingStatus | None
    sabotage: SabotageStatus | None
    effects: RoundEffects
    last_round: RoundOutcome | None
    result: GameResult | None


class VoteAccepted(BaseModel):
    accepted: Literal[True]
    round: int
    phase: Phase
    state_version: int


class SabotageAccepted(BaseModel):
    accepted: Literal[True]
    round: int
    action: SabotageAction
    remaining_sabotages: int
    state_version: int
