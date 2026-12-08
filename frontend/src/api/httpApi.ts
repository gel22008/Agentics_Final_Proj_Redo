import { ApiError, toApiError, toErrorCode } from './errors';
import { MAX_PLAYERS, PHASES, ROLES } from './types';
import type {
  AnswerResult,
  ApiErrorBody,
  ChallengeBoard,
  ChallengeStatus,
  ChallengeType,
  GameApi,
  GamePhase,
  GameSnapshot,
  JoinResult,
  MatchResults,
  Phase,
  PrivateState,
  Role,
  Room,
  RoomStatus,
  SabotageAction,
  SabotageResult,
  StartResult,
  VoteResult,
  Winner,
  WinReason,
} from './types';

/*
 * Fetch client for Jiya's session and caller-private state contracts (API.md).
 * Wire format is snake_case; everything returned to the UI is camelCase.
 * Tokens travel only in the Authorization header and are never logged.
 */

// ---- Wire shapes (snake_case, exactly as the backend sends them) ----

interface RegistrationWire {
  session_id: string;
  room_code: string;
  player_id: string;
  player_token: string;
  is_host: boolean;
  phase: string;
  player_count: number;
}

interface LobbyWire {
  room_code: string;
  phase: string;
  host_player_id: string;
  players: { player_id: string; display_name: string; is_host: boolean; is_active: boolean }[];
  player_count: number;
  capacity: number;
}

interface StartedGameWire {
  room_code: string;
  phase: string;
}

interface ChallengeWire {
  challenge_id: string;
  type: ChallengeType;
  prompt: string;
  status: ChallengeStatus;
  attempts_left: number;
}

interface ChallengeBoardWire {
  room_code: string;
  phase: GamePhase;
  round: number;
  solved_count: number;
  escape_target: number;
  total_challenges: number;
  deadline: string | null;
  seconds_remaining: number | null;
  challenges: ChallengeWire[];
  clue_hidden_until?: string | null;
  winner: Winner | null;
}

interface AnswerResultWire {
  challenge_id: string;
  correct: boolean;
  solved_count: number;
  escape_target: number;
  attempts_left: number;
  penalty_seconds: number;
  deadline: string | null;
  seconds_remaining: number | null;
  phase: GamePhase;
  winner: Winner | null;
}

interface PrivateStateWire {
  room_code: string;
  phase: Phase;
  round: number;
  my_player_id: string;
  my_role: Role | null;
}

function toPrivateState(w: PrivateStateWire, code: string): PrivateState {
  const waiting = w.phase === 'WAITING';
  if (
    w.room_code !== code || !PHASES.includes(w.phase) ||
    typeof w.my_player_id !== 'string' || !w.my_player_id ||
    !Number.isInteger(w.round) ||
    (waiting ? w.my_role !== null || w.round !== 0 : !ROLES.includes(w.my_role as Role) || w.round < 1 || w.round > 5)
  ) throw new ApiError('UNKNOWN');
  return { roomCode: w.room_code, phase: w.phase, round: w.round, myPlayerId: w.my_player_id, myRole: w.my_role };
}

interface GameSnapshotWire {
  room_code: string;
  state_version: number;
  phase: Phase;
  round: number;
  final_round: number;
  phase_deadline: string | null;
  seconds_remaining: number | null;
  solved_count: number;
  escape_target: number;
  me: { player_id: string; display_name: string; is_host: boolean; is_active: boolean; role: Role };
  players: { player_id: string; display_name: string; is_host: boolean; is_active: boolean; connected: boolean }[];
  voting: {
    votes_cast: number;
    eligible_voters: number;
    has_voted: boolean;
    my_vote: string | null;
    can_eliminate: boolean;
    threshold: number;
  } | null;
  sabotage: { remaining: number; used_this_round: SabotageAction | null; can_act: boolean } | null;
  effects: { time_reduced: boolean; clue_hidden_until: string | null };
  last_round: { round: number; votes_cast: number; eliminated_player_id: string | null; elimination_round: boolean } | null;
  result: { winner: Winner; reason: WinReason } | null;
}

interface ResultsWire {
  winner: Winner;
  reason: WinReason;
  solved_count: number;
  final_round: number;
  completed_at: string;
  players: { player_id: string; role: Role; score: number }[];
}

/** Reject anything that doesn't look like this room's snapshot, rather than render it. */
function toGameSnapshot(w: GameSnapshotWire, code: string): GameSnapshot {
  if (
    !w || w.room_code !== code || !PHASES.includes(w.phase) || !Number.isInteger(w.state_version) ||
    !Number.isInteger(w.round) || w.round < 1 || w.round > 5 || !w.me || !ROLES.includes(w.me.role) ||
    !Array.isArray(w.players)
  ) throw new ApiError('UNKNOWN');
  return {
    roomCode: w.room_code,
    stateVersion: w.state_version,
    phase: w.phase,
    round: w.round,
    finalRound: w.final_round,
    phaseDeadline: w.phase_deadline,
    secondsRemaining: w.seconds_remaining,
    solvedCount: w.solved_count,
    escapeTarget: w.escape_target,
    me: { id: w.me.player_id, name: w.me.display_name, isHost: w.me.is_host, isActive: w.me.is_active, role: w.me.role },
    players: w.players.map((p) => ({
      id: p.player_id,
      name: p.display_name,
      isHost: p.is_host,
      isActive: p.is_active,
      connected: p.connected,
    })),
    voting: w.voting && {
      votesCast: w.voting.votes_cast,
      eligibleVoters: w.voting.eligible_voters,
      hasVoted: w.voting.has_voted,
      myVote: w.voting.my_vote,
      canEliminate: w.voting.can_eliminate,
      threshold: w.voting.threshold,
    },
    sabotage: w.sabotage && {
      remaining: w.sabotage.remaining,
      usedThisRound: w.sabotage.used_this_round,
      canAct: w.sabotage.can_act,
    },
    effects: { timeReduced: w.effects.time_reduced, clueHiddenUntil: w.effects.clue_hidden_until },
    lastRound: w.last_round && {
      round: w.last_round.round,
      votesCast: w.last_round.votes_cast,
      eliminatedPlayerId: w.last_round.eliminated_player_id,
      eliminationRound: w.last_round.elimination_round,
    },
    result: w.result,
  };
}

function toResults(w: ResultsWire): MatchResults {
  return {
    winner: w.winner,
    reason: w.reason,
    solvedCount: w.solved_count,
    finalRound: w.final_round,
    completedAt: w.completed_at,
    players: w.players.map((p) => ({ id: p.player_id, role: p.role, score: p.score })),
  };
}

// ---- Mapping ----

export function phaseToStatus(phase: string): RoomStatus {
  if (phase === 'WAITING') return 'waiting';
  if (phase === 'GAME_OVER') return 'finished';
  return 'in_progress';
}

function toJoinResult(w: RegistrationWire): JoinResult {
  return {
    sessionId: w.session_id,
    roomCode: w.room_code,
    playerId: w.player_id,
    playerToken: w.player_token,
    isHost: w.is_host,
    playerCount: w.player_count,
  };
}

function toRoom(w: LobbyWire): Room {
  return {
    code: w.room_code,
    status: phaseToStatus(w.phase),
    hostId: w.host_player_id,
    players: w.players.map((p) => ({
      id: p.player_id,
      name: p.display_name,
      isHost: p.is_host,
      isActive: p.is_active,
    })),
    maxPlayers: MAX_PLAYERS,
    expiresAt: null,
  };
}

function toStartResult(w: StartedGameWire): StartResult {
  return { roomCode: w.room_code, status: phaseToStatus(w.phase) };
}

function toChallengeBoard(w: ChallengeBoardWire): ChallengeBoard {
  return {
    roomCode: w.room_code,
    phase: w.phase,
    round: w.round,
    solvedCount: w.solved_count,
    escapeTarget: w.escape_target,
    totalChallenges: w.total_challenges,
    deadline: w.deadline,
    secondsRemaining: w.seconds_remaining,
    challenges: w.challenges.map((c) => ({
      id: c.challenge_id,
      type: c.type,
      prompt: c.prompt,
      status: c.status,
      attemptsLeft: c.attempts_left,
    })),
    clueHiddenUntil: w.clue_hidden_until ?? null,
    winner: w.winner,
  };
}

function toAnswerResult(w: AnswerResultWire): AnswerResult {
  return {
    challengeId: w.challenge_id,
    correct: w.correct,
    solvedCount: w.solved_count,
    escapeTarget: w.escape_target,
    attemptsLeft: w.attempts_left,
    penaltySeconds: w.penalty_seconds,
    deadline: w.deadline,
    secondsRemaining: w.seconds_remaining,
    phase: w.phase,
    winner: w.winner,
  };
}

// ---- Client ----

export function createHttpApi(baseUrl: string, fetchImpl: typeof fetch = fetch): GameApi {
  const root = `${baseUrl.replace(/\/+$/, '')}/api/sessions`;

  async function request<T>(path: string, init: { method: string; body?: unknown; token?: string }): Promise<T> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (init.body !== undefined) headers['Content-Type'] = 'application/json';
    if (init.token) headers.Authorization = `Bearer ${init.token}`;

    let res: Response;
    try {
      res = await fetchImpl(`${root}${path}`, {
        method: init.method,
        headers,
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        cache: 'no-store',
      });
    } catch (err) {
      throw toApiError(err);
    }

    const data: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      const code = (data as Partial<ApiErrorBody> | null)?.error?.code;
      throw new ApiError(toErrorCode(code), res.status);
    }
    if (data === null) throw new ApiError('UNKNOWN', res.status);
    return data as T;
  }

  const seg = (code: string) => `/${encodeURIComponent(code)}`;

  return {
    async createRoom(name) {
      return toJoinResult(await request<RegistrationWire>('', { method: 'POST', body: { display_name: name } }));
    },
    async joinRoom(code, name, token) {
      return toJoinResult(
        await request<RegistrationWire>(`${seg(code)}/join`, { method: 'POST', body: { display_name: name }, token }),
      );
    },
    async getRoom(code, token) {
      return toRoom(await request<LobbyWire>(seg(code), { method: 'GET', token }));
    },
    async getPrivateState(code, token) {
      return toPrivateState(await request<PrivateStateWire>(`${seg(code)}/state`, { method: 'GET', token }), code);
    },
    async leaveRoom() {
      // No leave endpoint in the backend yet; the caller clears this tab's seat locally.
    },
    async startGame(code, token) {
      return toStartResult(await request<StartedGameWire>(`${seg(code)}/start`, { method: 'POST', body: {}, token }));
    },
    async getChallenges(code, token) {
      return toChallengeBoard(await request<ChallengeBoardWire>(`${seg(code)}/challenges`, { method: 'GET', token }));
    },
    async submitAnswer(code, token, challengeId, answer, round) {
      const body: Record<string, unknown> = { challenge_id: challengeId, answer };
      if (round !== undefined) body.round = round;
      return toAnswerResult(await request<AnswerResultWire>(`${seg(code)}/answers`, { method: 'POST', body, token }));
    },
    async getGame(code, token) {
      return toGameSnapshot(await request<GameSnapshotWire>(`${seg(code)}/game`, { method: 'GET', token }), code);
    },
    async castVote(code, token, round, candidateId): Promise<VoteResult> {
      const w = await request<{ round: number; phase: GamePhase; state_version: number }>(`${seg(code)}/votes`, {
        method: 'POST',
        body: { round, candidate_player_id: candidateId },
        token,
      });
      return { round: w.round, phase: w.phase, stateVersion: w.state_version };
    },
    async sabotage(code, token, round, action): Promise<SabotageResult> {
      const w = await request<{ round: number; action: SabotageAction; remaining_sabotages: number; state_version: number }>(
        `${seg(code)}/sabotage`,
        { method: 'POST', body: { round, action }, token },
      );
      return { round: w.round, action: w.action, remainingSabotages: w.remaining_sabotages, stateVersion: w.state_version };
    },
    async getResults(code, token) {
      return toResults(await request<ResultsWire>(`${seg(code)}/results`, { method: 'GET', token }));
    },
  };
}
