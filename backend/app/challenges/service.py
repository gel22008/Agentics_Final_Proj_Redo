"""Challenge rules: the board, answering, the timer penalty, and escaping. No SQL here.

Reuses Jiya's session helpers so the whole API behaves the same way:
  * bearer_hash()   -> reads "Authorization: Bearer <token>" (401 if missing/bad)
  * validate_code() -> 6-character room code check (422)
  * SessionError    -> one error format for every route (her SessionRoute turns it into JSON)

One answer = ONE transaction, and the room row is locked FIRST. So answers in the same
room are handled one at a time: two players can't both get the "counted" solve, and
penalties can't overwrite each other.
"""

import math
import uuid
from collections.abc import Callable, Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Literal

from backend.app.challenges import rules
from backend.app.challenges.answers import InvalidAnswerFormat, normalize_answer
from backend.app.challenges.public import public_view, review_view
from backend.app.challenges.repository import (
    AttemptRecord,
    ChallengeRecord,
    ChallengeRepository,
    ChallengeRoom,
    ChallengeTransaction,
    EscapeResult,
    NewAttempt,
)
from backend.app.challenges.schemas import AnswerResult, Board, BoardChallenge
from backend.app.sessions.repository import Phase, Player, RepositoryError, StateConflict
from backend.app.sessions.service import SessionError, bearer_hash, validate_code


# Same wording as the team's challenge service (shown while HIDE_CLUE is active).
HIDDEN_CLUE_PROMPT = (
    "This clue is hidden by a sabotage. It will be revealed shortly — "
    "work on the coding challenge meanwhile."
)


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _utc(value: datetime | None) -> datetime | None:
    """Always send times in UTC, whatever time zone the database session uses."""
    return value.astimezone(timezone.utc) if value is not None else None


def _seconds_left(room: ChallengeRoom, deadline: datetime | None, now: datetime) -> int:
    if room.phase != Phase.CHALLENGE or deadline is None:
        return 0
    return max(0, math.ceil((deadline - now).total_seconds()))


@dataclass(frozen=True)
class _State:
    """Where one challenge stands right now, for one player."""

    solved: bool
    status: Literal["OPEN", "SOLVED", "CLOSED"]
    tries_left: int      # the team's shared tries
    my_tries: int        # tries this player has used
    attempts_left: int   # what this player can still use (0 or 1)


class ChallengeService:
    def __init__(self, repository: ChallengeRepository, *,
                 clock: Callable[[], datetime] = utc_now,
                 challenge_seconds: int | None = None):
        self.repository = repository
        self.clock = clock  # tests swap this for a fake clock
        self.challenge_seconds = challenge_seconds or rules.CHALLENGE_SECONDS

    # ---------- shared steps ----------

    @contextmanager
    def _transaction(self) -> Iterator[ChallengeTransaction]:
        try:
            with self.repository.transaction() as tx:
                yield tx
        except StateConflict:
            raise SessionError(409, "STATE_CONFLICT", "The room state changed. Refresh and retry.") from None
        except RepositoryError:
            raise SessionError(500, "PERSISTENCE_ERROR", "Unable to save the answer.") from None

    @staticmethod
    def _enter(tx: ChallengeTransaction, code: str, digest: str,
               lock: Literal["shared", "exclusive"]) -> tuple[Player, ChallengeRoom]:
        player = tx.find_player_by_token_hash(digest)
        if player is None:
            raise SessionError(401, "UNAUTHORIZED", "A valid player token is required.")
        room = tx.get_room(code, lock=lock)  # lock first, THEN read everything else
        if room is None:
            raise SessionError(404, "ROOM_NOT_FOUND", "Room not found.")
        if player.session_id != room.session_id:
            raise SessionError(403, "NOT_ROOM_MEMBER", "This player does not belong to the room.")
        if room.phase == Phase.WAITING:
            raise SessionError(409, "GAME_NOT_STARTED", "The game has not started yet.")
        return player, room

    @staticmethod
    def _visible_challenges(tx: ChallengeTransaction, room: ChallengeRoom) -> Sequence[ChallengeRecord]:
        # Before this round's CHALLENGE phase (SABOTAGE) nothing is shown yet.
        if room.phase in (Phase.WAITING, Phase.SABOTAGE):
            return []
        return tx.challenges_for_round(room.round)

    def _state(self, challenge: ChallengeRecord, attempts: Sequence[AttemptRecord], room: ChallengeRoom,
               deadline: datetime | None, player: Player, now: datetime) -> _State:
        mine = [a for a in attempts if a.challenge_id == challenge.challenge_id]
        solved = any(a.counts_toward_progress for a in mine)
        wrong = sum(1 for a in mine if not a.is_correct)
        tries_left = 0 if solved else max(0, rules.TEAM_TRIES[challenge.answer_type] - wrong)
        my_tries = sum(1 for a in mine if a.player_id == player.player_id and a.used_a_try)
        still_running = room.phase == Phase.CHALLENGE and deadline is not None and now < deadline
        if solved:
            status = "SOLVED"
        elif still_running and tries_left > 0:
            status = "OPEN"
        else:
            status = "CLOSED"  # tries used up, time ran out, or the phase moved on
        attempts_left = 0
        if status == "OPEN" and player.is_active:
            attempts_left = min(tries_left, max(0, rules.TRIES_PER_PLAYER - my_tries))
        return _State(solved, status, tries_left, my_tries, attempts_left)

    @staticmethod
    def _card(challenge: ChallengeRecord, state: _State, clue_hidden: bool = False) -> BoardChallenge:
        # Only public.py decides what players see (allow-list). The explanation is added
        # only once the challenge can't be answered anymore.
        data = challenge.as_dict()
        # HIDE_CLUE sabotage (team rule, Michael/Jiya): the ESCAPE puzzle's clue is hidden for the
        # first 30 s of the challenge phase. On our richer cards the "clue" is the prompt,
        # background and hint; the answer options stay so the card keeps its shape.
        hide = clue_hidden and challenge.kind == "ESCAPE" and state.status == "OPEN"
        view = public_view(data, hint_hidden=hide) if state.status == "OPEN" else review_view(data)
        return BoardChallenge(
            challenge_id=view["id"], type=view["kind"],
            prompt=HIDDEN_CLUE_PROMPT if hide else view["prompt"], status=state.status,
            attempts_left=state.attempts_left, tries_left=state.tries_left, you_tried=state.my_tries > 0,
            label=view["label"], title=view["title"], category=view["category"],
            background=None if hide else view["background"], code=view["code"], answer_type=view["answer_type"],
            options=view["options"], hint=view["hint"], hint_hidden=view["hint_hidden"],
            explanation=view.get("explanation"),
            # The key is only revealed once nobody can answer anymore (like the explanation).
            correct_answer=challenge.accepted_answers[0] if state.status != "OPEN" else None,
        )

    # ---------- GET /challenges ----------

    def board(self, code: str, authorization: str | None) -> Board:
        digest = bearer_hash(authorization)
        validate_code(code)
        with self._transaction() as tx:
            player, room = self._enter(tx, code, digest, lock="shared")
            now = self.clock()
            attempts = tx.list_attempts(room.session_id)
            hidden_until = (tx.clue_hidden_until(room.session_id, room.round)
                            if room.phase == Phase.CHALLENGE else None)
            if hidden_until is not None and hidden_until <= now:
                hidden_until = None
            cards = [
                self._card(ch, self._state(ch, attempts, room, room.phase_deadline, player, now),
                           clue_hidden=hidden_until is not None)
                for ch in self._visible_challenges(tx, room)
            ]
            response = Board(
                room_code=room.room_code, phase=room.phase, round=room.round,
                solved_count=sum(1 for a in attempts if a.counts_toward_progress),
                escape_target=rules.ESCAPE_TARGET, total_challenges=rules.TOTAL_CHALLENGES,
                deadline=_utc(room.phase_deadline),
                seconds_remaining=_seconds_left(room, room.phase_deadline, now),
                winner=tx.get_winner(room.session_id),
                clue_hidden_until=_utc(hidden_until),  # set while HIDE_CLUE hides the escape clue
                challenges=cards,
            )
        return response

    # ---------- POST /answers ----------

    def answer(self, code: str, authorization: str | None, challenge_id: str, raw_answer: str,
               expected_round: int | None = None) -> AnswerResult:
        digest = bearer_hash(authorization)
        validate_code(code)
        with self._transaction() as tx:
            # 1. who + which room (room locked EXCLUSIVELY until this transaction ends)
            player, room = self._enter(tx, code, digest, lock="exclusive")
            now = self.clock()
            # Team rule (Jiya's engine): a tab still showing an older round can't answer the new one.
            if expected_round is not None and expected_round != room.round:
                raise SessionError(409, "STALE_STATE", "The game has moved on. Refresh to see the current round.")
            if not player.is_active:
                raise SessionError(403, "PLAYER_ELIMINATED", "Eliminated players can't answer.")
            # 2. is the challenge phase running?
            if room.phase != Phase.CHALLENGE:
                raise SessionError(409, "WRONG_PHASE", "Answers are only accepted during the challenge phase.")
            if room.phase_deadline is None or now >= room.phase_deadline:
                raise SessionError(409, "TIME_EXPIRED", "Time is up for this round.")
            # 3. is it one of THIS round's challenges?
            challenge = self._find(tx, room, challenge_id)
            # 4. clean up the answer (wrong format: nothing saved, no try, no penalty)
            option_ids = [o["id"] for o in challenge.options] if challenge.options else None
            try:
                clean = normalize_answer(challenge.answer_type, raw_answer, option_ids)
            except InvalidAnswerFormat as exc:
                raise SessionError(422, "INVALID_ANSWER", str(exc)) from None
            correct = clean in challenge.accepted_answers

            attempts = tx.list_attempts(room.session_id)
            state = self._state(challenge, attempts, room, room.phase_deadline, player, now)
            solved_before = sum(1 for a in attempts if a.counts_toward_progress)
            elapsed = (max(0, int((now - room.phase_started_at).total_seconds()))
                       if room.phase_started_at is not None else None)

            def save(*, counts: bool, penalty: int) -> None:
                tx.add_attempt(NewAttempt(
                    session_id=room.session_id, player_id=player.player_id,
                    challenge_id=challenge.challenge_id, round_number=room.round,
                    submitted_answer=raw_answer.strip(), is_correct=correct,
                    counts_toward_progress=counts, penalty_seconds=penalty, seconds_into_phase=elapsed,
                ))
                tx.bump_version(room.session_id)  # every saved answer changes the shared state

            # 5. already solved by someone: a correct answer gets a positive reply but NEVER counts
            if state.solved:
                if not correct:
                    raise SessionError(409, "CHALLENGE_RESOLVED", "This challenge is already solved.")
                save(counts=False, penalty=0)
                return_value = self._result(challenge, room, room.phase, room.phase_deadline, now,
                                            correct=True, already_solved=True, penalty=0,
                                            solved_count=solved_before, winner=tx.get_winner(room.session_id),
                                            attempts_left=0, tries_left=0)
            else:
                # 6. tries: the team's shared tries, then this player's own limit
                if state.tries_left <= 0:
                    raise SessionError(409, "ATTEMPT_LIMIT", "The team has used all its tries on this challenge.")
                if state.my_tries >= rules.TRIES_PER_PLAYER:
                    raise SessionError(409, "ALREADY_TRIED",
                                       "You already tried this challenge. A teammate has to answer next.")
                # 7. save; a wrong answer moves the shared deadline earlier (never before now)
                penalty = 0 if correct else rules.WRONG_ANSWER_PENALTY_SECONDS
                save(counts=correct, penalty=penalty)
                deadline = room.phase_deadline
                if not correct:
                    deadline = max(now, deadline - timedelta(seconds=penalty))
                    tx.set_deadline(room.session_id, deadline)
                solved_count = solved_before + (1 if correct else 0)
                phase, winner = room.phase, tx.get_winner(room.session_id)
                # 8. the 8th unique solve = escape
                if correct and solved_count >= rules.ESCAPE_TARGET and winner is None:
                    self._escape(tx, room, solved_count, now)
                    phase, winner = Phase.GAME_OVER, "NON_MAFIA"
                # 9. both of this round's challenges solved -> the round ends early (team rule):
                #    the deadline becomes "now", so the timer stops for everyone.
                elif correct:
                    solved_ids = {a.challenge_id for a in attempts if a.counts_toward_progress}
                    solved_ids.add(challenge.challenge_id)
                    if all(c.challenge_id in solved_ids for c in tx.challenges_for_round(room.round)):
                        deadline = now
                        tx.set_deadline(room.session_id, deadline)
                tries_after = 0 if correct else state.tries_left - 1
                mine_after = state.my_tries + 1
                attempts_after = min(tries_after, max(0, rules.TRIES_PER_PLAYER - mine_after))
                return_value = self._result(challenge, room, phase, deadline, now,
                                            correct=correct, already_solved=False, penalty=penalty,
                                            solved_count=solved_count, winner=winner,
                                            attempts_left=attempts_after, tries_left=tries_after)
        return return_value  # only after the transaction committed

    @staticmethod
    def _find(tx: ChallengeTransaction, room: ChallengeRoom, challenge_id: str) -> ChallengeRecord:
        try:
            wanted = str(uuid.UUID(challenge_id))
        except ValueError:
            wanted = None
        for challenge in tx.challenges_for_round(room.round):
            if challenge.challenge_id == wanted:
                return challenge
        raise SessionError(404, "CHALLENGE_NOT_FOUND", "That challenge is not part of this round.")

    @staticmethod
    def _result(challenge: ChallengeRecord, room: ChallengeRoom, phase: Phase, deadline: datetime | None,
                now: datetime, *, correct: bool, already_solved: bool, penalty: int, solved_count: int,
                winner: str | None, attempts_left: int, tries_left: int) -> AnswerResult:
        still_running = phase == Phase.CHALLENGE
        return AnswerResult(
            challenge_id=challenge.challenge_id, correct=correct, solved_count=solved_count,
            escape_target=rules.ESCAPE_TARGET, attempts_left=attempts_left if still_running else 0,
            penalty_seconds=penalty, deadline=_utc(deadline),
            seconds_remaining=max(0, math.ceil((deadline - now).total_seconds()))
            if still_running and deadline is not None else 0,
            phase=phase, winner=winner, already_solved=already_solved,
            tries_left=tries_left if still_running else 0,
        )

    @staticmethod
    def _escape(tx: ChallengeTransaction, room: ChallengeRoom, solved_count: int, now: datetime) -> None:
        roles = tx.get_roles(room.session_id)
        eliminated = tx.elimination_rounds(room.session_id)
        snapshot = [
            {"player_id": p.player_id, "display_name": p.display_name,
             "role": roles[p.player_id].value if p.player_id in roles else None,
             "is_active": p.is_active, "eliminated_in_round": eliminated.get(p.player_id)}
            for p in tx.list_players(room.session_id)
        ]
        tx.record_escape(EscapeResult(
            session_id=room.session_id, room_code=room.room_code, rounds_played=room.round,
            challenges_solved=solved_count, players_snapshot=snapshot,
            started_at=room.started_at, ended_at=now,
        ))

    # ---------- dev command ----------

    def open_challenge(self, code: str, round_number: int, *, reset: bool = False) -> dict:
        """Dev only (no round engine in the redo yet): put a started room into CHALLENGE.
        reset=True also forgets that round's answers in this room, so it can be replayed."""
        validate_code(code)
        if not 1 <= round_number <= 5:
            raise SessionError(422, "INVALID_ROUND", "Round must be 1 to 5.")
        with self._transaction() as tx:
            room = tx.get_room(code, lock="exclusive")
            if room is None:
                raise SessionError(404, "ROOM_NOT_FOUND", "Room not found.")
            if room.phase == Phase.WAITING:
                raise SessionError(409, "GAME_NOT_STARTED", "Start the game first.")
            if room.phase == Phase.GAME_OVER:
                raise SessionError(409, "GAME_OVER", "This game is already over.")
            now = self.clock()
            deadline = now + timedelta(seconds=self.challenge_seconds)
            removed = tx.delete_attempts(room.session_id, round_number) if reset else 0
            tx.open_challenge_phase(room.session_id, round_number, now, deadline)
            response = {"room_code": room.room_code, "phase": Phase.CHALLENGE.value,
                        "round": round_number, "deadline": deadline.isoformat(),
                        "seconds": self.challenge_seconds, "answers_removed": removed}
        return response
