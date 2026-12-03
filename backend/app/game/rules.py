"""Pure round-engine rules: phase order, phase windows and vote resolution.

Everything here is deterministic and storage-free so it can be unit tested
directly. Persistence and locking live in ``service.py``/``postgres.py``.
"""

import os
from collections import Counter
from collections.abc import Mapping
from dataclasses import dataclass

from backend.app.sessions.repository import Phase

FINAL_ROUND = 5
FIRST_ELIMINATION_ROUND = 3
SABOTAGE_TIME_REDUCTION_SECONDS = 30
MIN_CHALLENGE_SECONDS = 15
HIDE_CLUE_SECONDS = 30

# The round loop. ROUND_RESULTS leads to the next round's SABOTAGE (or GAME_OVER).
NEXT_PHASE = {
    Phase.SABOTAGE: Phase.CHALLENGE,
    Phase.CHALLENGE: Phase.DISCUSSION,
    Phase.DISCUSSION: Phase.VOTING,
    Phase.VOTING: Phase.ROUND_RESULTS,
    Phase.ROUND_RESULTS: Phase.SABOTAGE,
}


@dataclass(frozen=True)
class PhaseTimings:
    """Server phase windows in seconds (candidate defaults, see DECISIONS.md)."""

    sabotage: int = 15
    challenge: int = 120
    discussion: int = 60
    voting: int = 30
    round_results: int = 10

    def __post_init__(self):
        for name in (
            "sabotage",
            "challenge",
            "discussion",
            "voting",
            "round_results",
        ):
            value = getattr(self, name)
            if isinstance(value, bool) or not isinstance(value, int) or value < 1:
                raise ValueError(f"Phase window '{name}' must be a positive integer.")

    def seconds(self, phase: Phase) -> int:
        return {
            Phase.SABOTAGE: self.sabotage,
            Phase.CHALLENGE: self.challenge,
            Phase.DISCUSSION: self.discussion,
            Phase.VOTING: self.voting,
            Phase.ROUND_RESULTS: self.round_results,
        }[phase]

    @classmethod
    def parse(cls, text: str | None) -> "PhaseTimings":
        """Parse "sabotage,challenge,discussion,voting,results", e.g. "15,120,60,30,10"."""
        if not text or not text.strip():
            return cls()
        try:
            values = [int(part.strip()) for part in text.split(",")]
        except ValueError:
            raise ValueError(
                "CODEMAFIA_PHASE_SECONDS must be five comma-separated integers."
            ) from None
        if len(values) != 5:
            raise ValueError(
                "CODEMAFIA_PHASE_SECONDS must be five comma-separated integers."
            )
        return cls(*values)

    @classmethod
    def from_env(cls) -> "PhaseTimings":
        return cls.parse(os.environ.get("CODEMAFIA_PHASE_SECONDS"))


def challenge_window(base_seconds: int, time_reduced: bool) -> int:
    """REDUCE_TIME removes 30s from the next challenge window, never below 15s."""
    if not time_reduced:
        return base_seconds
    return max(
        min(MIN_CHALLENGE_SECONDS, base_seconds),
        base_seconds - SABOTAGE_TIME_REDUCTION_SECONDS,
    )


def elimination_threshold(active_players: int) -> int:
    """Strict majority of all active players: 3 of 4, 2 of 3, 2 of 2."""
    return active_players // 2 + 1


@dataclass(frozen=True)
class VoteOutcome:
    votes_cast: int
    eliminated_player_id: str | None


def resolve_votes(
    round_number: int, votes: Mapping[str, str], active_player_ids: set[str]
) -> VoteOutcome:
    """Resolve one round's votes. Only active voters/candidates count.

    Rounds 1-2 never eliminate. Rounds 3-5 eliminate a single candidate only
    with floor(active/2)+1 votes; ties or too few votes eliminate nobody.
    """
    counted = {
        voter: target
        for voter, target in votes.items()
        if voter in active_player_ids
        and target in active_player_ids
        and voter != target
    }
    if round_number < FIRST_ELIMINATION_ROUND or not counted:
        return VoteOutcome(len(counted), None)
    ranking = Counter(counted.values()).most_common()
    leader, leader_votes = ranking[0]
    tied = len(ranking) > 1 and ranking[1][1] == leader_votes
    if tied or leader_votes < elimination_threshold(len(active_player_ids)):
        return VoteOutcome(len(counted), None)
    return VoteOutcome(len(counted), leader)
