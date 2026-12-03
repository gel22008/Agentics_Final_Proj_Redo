"""Server-owned round engine, synchronized snapshot, voting and sabotage.

There is no background worker. Every authenticated game read or action locks the
room row exclusively and first applies each transition whose persisted server
deadline has passed ("catch-up"). Later phases start from the earlier phase's
deadline, not from when somebody happened to poll, so the official timeline is
identical for every browser and survives reloads, reconnects and restarts.

Clients never choose a phase, round, deadline, role or winner. Actions carry the
round the client believes is current; a mismatch is rejected as STALE_STATE so an
outdated tab can never act on a newer round.
"""

import math
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import replace
from datetime import UTC, datetime, timedelta

from backend.app.matches import ESCAPE_TARGET, evaluate_winner
from backend.app.sabotage import (
    MAX_SABOTAGES,
    SabotageAction,
    SabotageError,
    validate_sabotage,
)
from backend.app.sessions.repository import (
    Phase,
    Player,
    RepositoryError,
    Role,
    Room,
    StateConflict,
)
from backend.app.sessions.service import SessionError, bearer_hash, validate_code

from .postgres import GamePlayerRecord, PostgresGameTransaction
from .rules import (
    FINAL_ROUND,
    FIRST_ELIMINATION_ROUND,
    NEXT_PHASE,
    PhaseTimings,
    challenge_window,
    elimination_threshold,
    resolve_votes,
)
from .schemas import (
    GamePlayer,
    GameResult,
    GameSnapshot,
    MyPlayer,
    RoundEffects,
    RoundOutcome,
    SabotageAccepted,
    SabotageStatus,
    VoteAccepted,
    VotingStatus,
)

CONNECTED_WINDOW_SECONDS = 10
# 5 rounds x 5 phases plus initialization; a bound that can never be reached legitimately.
MAX_TRANSITIONS_PER_REQUEST = 64


def utc_now() -> datetime:
    return datetime.now(UTC)


def _iso(value: datetime | None) -> str | None:
    return value.astimezone(UTC).isoformat() if value is not None else None


class GameService:
    def __init__(
        self,
        repository,
        *,
        timings: PhaseTimings | None = None,
        clock: Callable[[], datetime] = utc_now,
    ):
        self.repository = repository
        self.timings = timings or PhaseTimings()
        self.clock = clock

    # ---- plumbing -------------------------------------------------------

    @contextmanager
    def _transaction(self) -> Iterator[PostgresGameTransaction]:
        try:
            with self.repository.transaction() as transaction:
                yield transaction
        except StateConflict:
            raise SessionError(
                409, "STATE_CONFLICT", "The room state changed. Refresh and retry."
            ) from None
        except RepositoryError:
            raise SessionError(
                500, "PERSISTENCE_ERROR", "Unable to persist the game operation."
            ) from None

    @staticmethod
    def _load(
        tx: PostgresGameTransaction, code: str, digest: str
    ) -> tuple[Room, Player]:
        caller = tx.find_player_by_token_hash(digest)
        if caller is None:
            raise SessionError(401, "UNAUTHORIZED", "A valid player token is required.")
        room = tx.get_room(code, lock="exclusive")
        if room is None:
            raise SessionError(404, "ROOM_NOT_FOUND", "Room not found.")
        if caller.session_id != room.session_id:
            raise SessionError(
                403, "NOT_ROOM_MEMBER", "This player does not belong to the room."
            )
        if room.phase == Phase.WAITING:
            raise SessionError(409, "GAME_NOT_STARTED", "The game has not started yet.")
        return room, caller

    # ---- engine ---------------------------------------------------------

    def _enter(
        self,
        tx: PostgresGameTransaction,
        room: Room,
        phase: Phase,
        round_number: int,
        at: datetime,
    ) -> Room:
        if phase == Phase.CHALLENGE:
            reduced = (
                tx.sabotage_history(room.session_id).get(round_number)
                == SabotageAction.REDUCE_TIME
            )
            deadline = at + timedelta(
                seconds=challenge_window(self.timings.challenge, reduced)
            )
            # The shared challenge timer is the authoritative CHALLENGE deadline;
            # wrong answers shorten it (ChallengeService).
            tx.set_deadline(room.session_id, round_number, deadline)
        else:
            deadline = at + timedelta(seconds=self.timings.seconds(phase))
        tx.set_phase(
            room.session_id,
            from_phase=room.phase,
            from_round=room.round,
            phase=phase,
            round_number=round_number,
            started_at=at,
            deadline=deadline,
        )
        return replace(room, phase=phase, round=round_number)

    @staticmethod
    def _effective_deadline(
        tx: PostgresGameTransaction, room: Room, stored: datetime | None
    ) -> datetime | None:
        if room.phase == Phase.CHALLENGE:
            return tx.get_deadline(room.session_id, room.round) or stored
        return stored

    @staticmethod
    def _closes_early(tx: PostgresGameTransaction, room: Room) -> bool:
        if room.phase == Phase.CHALLENGE:
            round_ids = {c.challenge_id for c in tx.round_challenges(room.round)}
            return bool(round_ids) and round_ids <= tx.completed_challenges(
                room.session_id
            )
        if room.phase == Phase.VOTING:
            active = {
                p.player_id for p in tx.game_players(room.session_id) if p.is_active
            }
            voters = set(tx.round_votes(room.session_id, room.round))
            return bool(active) and active <= voters
        return False

    def _resolve_round(
        self, tx: PostgresGameTransaction, room: Room, at: datetime
    ) -> Room:
        players = tx.game_players(room.session_id)
        active = {p.player_id for p in players if p.is_active}
        outcome = resolve_votes(
            room.round, tx.round_votes(room.session_id, room.round), active
        )
        tx.record_round_outcome(
            room.session_id,
            room.round,
            outcome.votes_cast,
            outcome.eliminated_player_id,
        )
        if outcome.eliminated_player_id is not None:
            tx.eliminate(room.session_id, outcome.eliminated_player_id, room.round)
            active.discard(outcome.eliminated_player_id)
        roles = tx.get_roles(room.session_id)
        mafia = {pid for pid, role in roles.items() if role == Role.MAFIA}
        solved = len(tx.completed_challenges(room.session_id))
        result = evaluate_winner(
            solved_count=solved,
            mafia_is_active=bool(mafia & active),
            active_non_mafia_count=len(active - mafia),
            current_round=room.round,
            final_round_resolved=room.round >= FINAL_ROUND,
        )
        if result is not None:
            tx.finish(
                room.session_id,
                winner=result.winner,
                reason=result.reason,
                solved_count=solved,
                rounds_played=room.round,
                at=at,
            )
            return replace(room, phase=Phase.GAME_OVER)
        return self._enter(tx, room, Phase.ROUND_RESULTS, room.round, at)

    def _advance(self, tx: PostgresGameTransaction, room: Room) -> Room:
        """Apply every transition that is due, in order, under the exclusive lock."""
        for _ in range(MAX_TRANSITIONS_PER_REQUEST):
            if room.phase in (Phase.WAITING, Phase.GAME_OVER):
                return room
            clock = tx.phase_clock(room.session_id)
            now = self.clock()
            if clock.phase_deadline is None:
                # First engine read after start (or a pre-engine room): open the
                # current phase window now. The round's challenge timer may
                # already exist; keep it rather than extending it.
                if room.phase == Phase.CHALLENGE and tx.get_deadline(
                    room.session_id, room.round
                ):
                    tx.set_phase(
                        room.session_id,
                        from_phase=room.phase,
                        from_round=room.round,
                        phase=room.phase,
                        round_number=room.round,
                        started_at=now,
                        deadline=tx.get_deadline(room.session_id, room.round),
                    )
                else:
                    room = self._enter(tx, room, room.phase, room.round, now)
                continue
            deadline = self._effective_deadline(tx, room, clock.phase_deadline)
            early = self._closes_early(tx, room)
            if not early and now < deadline:
                return room
            at = now if now < deadline else deadline
            if room.phase == Phase.VOTING:
                room = self._resolve_round(tx, room, at)
            elif room.phase == Phase.ROUND_RESULTS:
                room = self._enter(tx, room, Phase.SABOTAGE, room.round + 1, at)
            else:
                room = self._enter(tx, room, NEXT_PHASE[room.phase], room.round, at)
        raise SessionError(
            500, "INTERNAL_ERROR", "Unable to synchronize the game state."
        )

    # ---- read model -----------------------------------------------------

    def _seconds_left(self, deadline: datetime | None) -> int | None:
        if deadline is None:
            return None
        return max(0, math.ceil((deadline - self.clock()).total_seconds()))

    def _connected(self, player: GamePlayerRecord, now: datetime) -> bool:
        return player.last_seen_at is not None and (
            now - player.last_seen_at
        ) <= timedelta(seconds=CONNECTED_WINDOW_SECONDS)

    def _snapshot(
        self, tx: PostgresGameTransaction, room: Room, caller: Player
    ) -> GameSnapshot:
        now = self.clock()
        sid = room.session_id
        players = tx.game_players(sid)
        me = next(p for p in players if p.player_id == caller.player_id)
        role = tx.get_player_role(sid, caller.player_id)
        if role is None:
            raise SessionError(
                500, "ROLE_UNAVAILABLE", "Unable to retrieve your role. Please retry."
            )
        clock = tx.phase_clock(sid)
        playing = room.phase not in (Phase.WAITING, Phase.GAME_OVER)
        deadline = (
            self._effective_deadline(tx, room, clock.phase_deadline)
            if playing
            else None
        )
        active_ids = {p.player_id for p in players if p.is_active}

        voting = None
        if room.phase == Phase.VOTING:
            votes = {
                voter: target
                for voter, target in tx.round_votes(sid, room.round).items()
                if voter in active_ids
            }
            voting = VotingStatus(
                votes_cast=len(votes),
                eligible_voters=len(active_ids),
                has_voted=caller.player_id in votes,
                my_vote=votes.get(caller.player_id),
                can_eliminate=room.round >= FIRST_ELIMINATION_ROUND,
                threshold=elimination_threshold(len(active_ids)),
            )

        history = tx.sabotage_history(sid)
        this_round = history.get(room.round)
        sabotage = None
        if role == Role.MAFIA:
            remaining = MAX_SABOTAGES - len(history)
            sabotage = SabotageStatus(
                remaining=remaining,
                used_this_round=this_round,
                can_act=room.phase == Phase.SABOTAGE
                and me.is_active
                and this_round is None
                and remaining > 0,
            )
        # Never reveal during SABOTAGE whether/when the Mafia acted.
        visible = this_round if playing and room.phase != Phase.SABOTAGE else None
        hidden_until = (
            tx.clue_hidden_until(sid, room.round)
            if room.phase == Phase.CHALLENGE
            else None
        )
        effects = RoundEffects(
            time_reduced=visible == SabotageAction.REDUCE_TIME,
            clue_hidden_until=_iso(hidden_until)
            if hidden_until and hidden_until > now
            else None,
        )

        outcome = tx.latest_round_outcome(sid)
        result = tx.get_result(sid) if room.phase == Phase.GAME_OVER else None
        return GameSnapshot(
            room_code=room.room_code,
            state_version=clock.state_version,
            phase=room.phase,
            round=room.round,
            final_round=FINAL_ROUND,
            phase_started_at=_iso(clock.phase_started_at),
            phase_deadline=_iso(deadline),
            seconds_remaining=self._seconds_left(deadline),
            server_time=_iso(now),
            solved_count=len(tx.completed_challenges(sid)),
            escape_target=ESCAPE_TARGET,
            me=MyPlayer(
                player_id=me.player_id,
                display_name=me.display_name,
                is_host=me.player_id == room.host_player_id,
                is_active=me.is_active,
                role=role,
            ),
            players=[
                GamePlayer(
                    player_id=p.player_id,
                    display_name=p.display_name,
                    is_host=p.player_id == room.host_player_id,
                    is_active=p.is_active,
                    connected=self._connected(p, now),
                )
                for p in players
            ],
            voting=voting,
            sabotage=sabotage,
            effects=effects,
            last_round=(
                RoundOutcome(
                    round=outcome.round,
                    votes_cast=outcome.votes_cast,
                    eliminated_player_id=outcome.eliminated_player_id,
                    elimination_round=outcome.round >= FIRST_ELIMINATION_ROUND,
                )
                if outcome
                else None
            ),
            result=GameResult(winner=result[0], reason=result[1]) if result else None,
        )

    # ---- public operations ----------------------------------------------

    def snapshot(self, code: str, authorization: str | None) -> GameSnapshot:
        digest = bearer_hash(authorization)
        validate_code(code)
        with self._transaction() as tx:
            room, caller = self._load(tx, code, digest)
            room = self._advance(tx, room)
            tx.touch_player(caller.player_id, self.clock())
            response = self._snapshot(tx, room, caller)
        return response

    @staticmethod
    def _require_round(room: Room, expected_round: int) -> None:
        if expected_round != room.round:
            raise SessionError(
                409,
                "STALE_STATE",
                "The game has moved on. Refresh to see the current round.",
            )

    def vote(
        self,
        code: str,
        authorization: str | None,
        expected_round: int,
        candidate_player_id: str,
    ) -> VoteAccepted:
        digest = bearer_hash(authorization)
        validate_code(code)
        with self._transaction() as tx:
            room, caller = self._load(tx, code, digest)
            room = self._advance(tx, room)
            self._require_round(room, expected_round)
            if room.phase != Phase.VOTING:
                raise SessionError(
                    409, "WRONG_PHASE", "Votes are only accepted in the voting phase."
                )
            players = {p.player_id: p for p in tx.game_players(room.session_id)}
            if not players[caller.player_id].is_active:
                raise SessionError(
                    403, "PLAYER_ELIMINATED", "Eliminated players cannot vote."
                )
            candidate = players.get(candidate_player_id)
            if candidate is None:
                raise SessionError(
                    404, "CANDIDATE_NOT_FOUND", "That player is not in this room."
                )
            if candidate.player_id == caller.player_id or not candidate.is_active:
                raise SessionError(
                    409,
                    "INELIGIBLE_CANDIDATE",
                    "Vote for another player who is still in the game.",
                )
            if caller.player_id in tx.round_votes(room.session_id, room.round):
                raise SessionError(
                    409, "DUPLICATE_VOTE", "You already voted this round."
                )
            tx.record_vote(
                room.session_id, room.round, caller.player_id, candidate.player_id
            )
            tx.bump_version(room.session_id)
            voted_round = room.round
            room = self._advance(tx, room)  # Closes voting early once everyone voted.
            response = VoteAccepted(
                accepted=True,
                round=voted_round,
                phase=room.phase,
                state_version=tx.phase_clock(room.session_id).state_version,
            )
        return response

    def sabotage(
        self,
        code: str,
        authorization: str | None,
        expected_round: int,
        action: SabotageAction,
    ) -> SabotageAccepted:
        digest = bearer_hash(authorization)
        validate_code(code)
        with self._transaction() as tx:
            room, caller = self._load(tx, code, digest)
            room = self._advance(tx, room)
            self._require_round(room, expected_round)
            role = tx.get_player_role(room.session_id, caller.player_id)
            players = {p.player_id: p for p in tx.game_players(room.session_id)}
            history = tx.sabotage_history(room.session_id)
            try:
                checked = validate_sabotage(
                    action,
                    role,
                    players[caller.player_id].is_active,
                    room.phase,
                    len(history),
                    room.round in history,
                )
            except SabotageError as error:
                raise SessionError(error.status, error.code, error.message) from None
            tx.record_sabotage(
                room.session_id, room.round, checked.action, caller.player_id
            )
            tx.bump_version(room.session_id)
            response = SabotageAccepted(
                accepted=True,
                round=room.round,
                action=checked.action,
                remaining_sabotages=checked.remaining_sabotages,
                state_version=tx.phase_clock(room.session_id).state_version,
            )
        return response
