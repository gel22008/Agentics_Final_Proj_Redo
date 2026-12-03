"""What the challenge service needs from storage (same pattern as Jiya's sessions/repository.py).

The service only talks to these methods, so it never contains SQL.
backend/app/db/challenge_adapter.py is the PostgreSQL version.

Rules every storage version must follow:
  * repository.transaction(): commit on success, roll back on ANY error, always release
    the connection. A commit failure is raised before the block counts as a success.
  * get_room(lock="exclusive") locks the room row until the transaction ends, and reads
    AFTER getting the lock. Every answer takes this lock first, so two answers in the
    same room are handled one at a time (this is what makes "counted once" and the
    timer penalties safe when players answer at the same moment).
  * Errors are Jiya's RepositoryError / StateConflict, never raw database errors.
"""

from collections.abc import Mapping, Sequence
from contextlib import AbstractContextManager
from dataclasses import dataclass
from datetime import datetime
from typing import Literal, Protocol

from backend.app.sessions.repository import Phase, Player, Role


@dataclass(frozen=True)
class ChallengeRoom:
    session_id: str
    room_code: str
    phase: Phase
    round: int
    phase_started_at: datetime | None
    phase_deadline: datetime | None
    started_at: datetime | None


@dataclass(frozen=True)
class ChallengeRecord:
    """A full challenge, INCLUDING the private answer key. Server-side only:
    only backend/app/challenges/public.py decides what players may see."""

    challenge_id: str
    label: str
    kind: str
    category: str
    round_number: int
    title: str
    prompt: str
    background: str | None
    code: str | None
    answer_type: str
    options: list | None
    accepted_answers: list
    hint: str
    explanation: str
    difficulty: str
    time_limit_seconds: int | None

    def as_dict(self) -> dict:
        return {"id": self.challenge_id, **{k: v for k, v in self.__dict__.items() if k != "challenge_id"}}


@dataclass(frozen=True)
class AttemptRecord:
    player_id: str
    challenge_id: str
    is_correct: bool
    counts_toward_progress: bool

    @property
    def used_a_try(self) -> bool:
        """Wrong answers and the counted solve use a try.
        An "already solved" confirmation (correct but not counted) does not."""
        return (not self.is_correct) or self.counts_toward_progress


@dataclass(frozen=True)
class NewAttempt:
    session_id: str
    player_id: str
    challenge_id: str
    round_number: int
    submitted_answer: str
    is_correct: bool
    counts_toward_progress: bool
    penalty_seconds: int
    seconds_into_phase: int | None


@dataclass(frozen=True)
class EscapeResult:
    session_id: str
    room_code: str
    rounds_played: int
    challenges_solved: int
    players_snapshot: list
    started_at: datetime | None
    ended_at: datetime


class ChallengeTransaction(Protocol):
    def get_room(self, code: str, *, lock: Literal["shared", "exclusive"]) -> ChallengeRoom | None: ...

    def find_player_by_token_hash(self, digest: str) -> Player | None: ...

    def list_players(self, session_id: str) -> Sequence[Player]: ...

    def get_roles(self, session_id: str) -> Mapping[str, Role]: ...

    def elimination_rounds(self, session_id: str) -> Mapping[str, int | None]:
        """player_id -> the round they were eliminated in (None = still playing)."""
        ...

    def challenges_for_round(self, round_number: int) -> Sequence[ChallengeRecord]:
        """The round's pair, coding first."""
        ...

    def list_attempts(self, session_id: str) -> Sequence[AttemptRecord]:
        """Every attempt in this game, oldest first."""
        ...

    def add_attempt(self, attempt: NewAttempt) -> None: ...

    def delete_attempts(self, session_id: str, round_number: int) -> int:
        """Dev command --reset only: forget one round's answers in one room. Returns how many."""
        ...

    def set_deadline(self, session_id: str, deadline: datetime) -> None: ...

    def open_challenge_phase(self, session_id: str, round_number: int,
                             started_at: datetime, deadline: datetime) -> None:
        """Dev command only: move the room into CHALLENGE for a round."""
        ...

    def get_winner(self, session_id: str) -> str | None: ...

    def bump_version(self, session_id: str) -> None:
        """Week 3/4: the room's state version goes up on every saved answer (engine contract)."""
        ...

    def clue_hidden_until(self, session_id: str, round_number: int) -> datetime | None:
        """Week 3/4: end of this round's HIDE_CLUE window during CHALLENGE, or None."""
        ...

    def record_escape(self, result: EscapeResult) -> None:
        """Save the NON_MAFIA / ESCAPED result and move the room to GAME_OVER."""
        ...


class ChallengeRepository(Protocol):
    def transaction(self) -> AbstractContextManager[ChallengeTransaction]: ...
