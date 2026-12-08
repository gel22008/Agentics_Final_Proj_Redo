import { ApiError } from './errors';
import { MAX_PLAYERS, ROLES } from './types';
import type {
  ApiErrorCode,
  ChallengeBoard,
  ChallengeStatus,
  ChallengeType,
  GameApi,
  GamePhase,
  GameSnapshot,
  JoinResult,
  Player,
  Role,
  Room,
  RoomStatus,
  SabotageAction,
  Winner,
  WinReason,
} from './types';
import { GENERATED_CODE_ALPHABET, ROOM_CODE_LENGTH } from '../lib/validation';

/*
 * In-memory GameApi that enforces the same rules as Jiya's session service, so the
 * UI can be built before the backend is deployed. Swap for httpApi via VITE_USE_MOCK_API.
 *
 * Mirrors the backend: 4-player cap, duplicate names allowed, host-only start,
 * start needs exactly 4, no joining a started room, token-based auth.
 * PROPOSED, not in backend: room expiry (ROOM_EXPIRED, seeded EXPRD9) and leaving a room.
 *
 * Round engine: mirrors backend/app/game. A started room runs SABOTAGE -> CHALLENGE
 * -> DISCUSSION -> VOTING -> ROUND_RESULTS for five rounds on server-style deadlines.
 * Like the server, only getGame/castVote/sabotage apply due phase changes; the
 * challenge endpoints never advance phases. Same challenge rules as the backend:
 * answers ignore capitals and compare numbers by value; 3 tries per player per challenge; a wrong answer
 * takes 15 s off the shared timer; a challenge counts once; 8 of 10 solves escapes.
 */

export interface MockApiOptions {
  /** Simulated network delay per call. Use 0 in tests. */
  latencyMs?: number;
  /** After createRoom, fake players join every `botIntervalMs` until the room is full. */
  bots?: boolean;
  botIntervalMs?: number;
  /** PROPOSED, not in backend: unstarted rooms expire this long after creation. */
  roomTtlMs?: number;
  /**
   * Where mock state lives. Passing localStorage shares rooms between tabs on the
   * same origin, so 4 tabs can be 4 players. Default: plain memory (tests).
   */
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  now?: () => number;
  /** Length of the shared challenge timer, in seconds. */
  challengeSeconds?: number;
  /**
   * Pretend this many challenges from earlier rounds are already solved,
   * so the 8-of-10 escape can be reached quickly in tests and demos.
   */
  challengeStartSolved?: number;
  /** Other phase windows in seconds (server defaults 15/60/30/10). */
  phaseSeconds?: Partial<Record<'sabotage' | 'discussion' | 'voting' | 'results', number>>;
  /** Phase a newly started game opens in. The server uses SABOTAGE; board tests use CHALLENGE. */
  startPhase?: 'SABOTAGE' | 'CHALLENGE';
}

export const ESCAPE_TARGET = 8;
export const TOTAL_CHALLENGES = 10;
export const MAX_ATTEMPTS = 3;
export const WRONG_ANSWER_PENALTY_SECONDS = 15;
const MAX_ANSWER_LENGTH = 2000;

interface MockChallenge {
  id: string;
  type: ChallengeType;
  prompt: string;
  /** Private: never copied into anything returned to the UI. */
  answer: string;
}

/** All ten challenges, matching backend/data/challenges.json (demo data; answers stay in this module). */
const MOCK_CHALLENGES: (MockChallenge & { round: number })[] = [
  { id: 'CM01', round: 1, type: 'CODING', answer: '12', prompt: 'What integer does sum(n for n in [1, 2, 3, 4, 5, 6] if n % 2 == 0) return? Submit the integer only.' },
  { id: 'CM02', round: 1, type: 'ESCAPE', answer: 'HELLO', prompt: 'A Caesar cipher shifted each original letter forward by 3. Decode KHOOR. Submit five letters. Capitalization does not matter.' },
  { id: 'CM03', round: 2, type: 'CODING', answer: '3', prompt: 'What integer does len(set([2, 2, 3, 5, 5])) return? Submit the integer only.' },
  { id: 'CM04', round: 2, type: 'ESCAPE', answer: '42', prompt: 'The lock sequence follows n*(n+1) for consecutive positive integers: 2, 6, 12, 20, 30. What comes next? Submit the integer only.' },
  { id: 'CM05', round: 3, type: 'CODING', answer: '45', prompt: 'Convert the binary integer 101101 to decimal. Submit the decimal integer only.' },
  { id: 'CM06', round: 3, type: 'ESCAPE', answer: '264', prompt: 'Use each digit 2, 4, 6 exactly once. The hundreds digit is the smallest, the tens digit is the largest, and the ones digit is the remaining digit. Submit the three-digit door code.' },
  { id: 'CM07', round: 4, type: 'CODING', answer: '16', prompt: 'Start with x = 1. Repeat x = x * 2 exactly four times. What is x? Submit the integer only.' },
  { id: 'CM08', round: 4, type: 'ESCAPE', answer: '2K7A', prompt: 'The mirror lock reverses character order. Reverse A7K2. Submit four characters. Capitalization does not matter.' },
  { id: 'CM09', round: 5, type: 'CODING', answer: '1,2,4', prompt: 'Sort the unique values of [4, 1, 4, 2] in ascending order. Submit comma-separated integers without brackets. Spaces are allowed.' },
  { id: 'CM10', round: 5, type: 'ESCAPE', answer: 'BLUE', prompt: 'Only the box whose label is true holds the key. RED: 2+2=5. BLUE: 3*3=9. GREEN: 8<3. Submit the box color. Capitalization does not matter.' },
];

const HIDDEN_CLUE_PROMPT = 'This clue is hidden by a sabotage. It will be revealed shortly — work on the coding challenge meanwhile.';
const FINAL_ROUND = 5;
const MAX_SABOTAGES = 3;
const CONNECTED_WINDOW_MS = 10_000;

interface MockGame {
  phase: GamePhase;
  round: number;
  /** Epoch ms when the current phase started. */
  phaseStartedAt: number;
  /** Epoch ms when the current phase ends. In CHALLENGE this is the shared challenge timer. */
  deadline: number;
  version: number;
  solved: string[];
  solvedBy?: Record<string, string>;
  preSolved: number;
  /** `${playerId}:${challengeId}` -> tries used. */
  attempts: Record<string, number>;
  /** round -> voterId -> targetId */
  votes: Record<number, Record<string, string>>;
  /** round -> action */
  sabotage: Record<number, SabotageAction>;
  outcomes: { round: number; votesCast: number; eliminatedPlayerId: string | null }[];
  lastSeen: Record<string, number>;
  winner: Winner | null;
  reason: WinReason | null;
}

interface MockPlayer extends Player {
  token: string;
  /** Added by the bot timer (VITE_MOCK_BOTS); bots also vote on their own. */
  isBot?: boolean;
}

interface MockRoom {
  code: string;
  status: RoomStatus;
  hostId: string;
  players: MockPlayer[];
  expiresAt: string | null;
  game?: MockGame;
  /** Demo data only. This client-side mock is not a security boundary. */
  demoRoles?: Record<string, Role>;
}

type MockState = Record<string, MockRoom>;

export const SEEDED_CODES = {
  full: 'PACKED',
  expired: 'EXPRD9',
  started: 'STARTD',
} as const;

const STORAGE_KEY = 'codemafia.mock.v1';
const BOT_NAMES = ['Byte', 'Nyx', 'Rook', 'Vega', 'Pixel', 'Quill'];

function newId(): string {
  return crypto.randomUUID();
}

function seedPlayers(prefix: string, names: string[]): MockPlayer[] {
  return names.map((name, i) => ({
    id: `${prefix}-${i}`,
    name,
    isHost: i === 0,
    isActive: true,
    token: `${prefix}-token-${i}`,
  }));
}

function seededRooms(): MockState {
  const full = seedPlayers('seed-full', ['Ada', 'Bo', 'Cy', 'Dee']);
  const started = seedPlayers('seed-started', ['Eli', 'Fay', 'Gus', 'Hal']);
  const expired = seedPlayers('seed-expired', ['Ivy']);
  return {
    [SEEDED_CODES.full]: { code: SEEDED_CODES.full, status: 'waiting', hostId: full[0]!.id, players: full, expiresAt: null },
    [SEEDED_CODES.started]: { code: SEEDED_CODES.started, status: 'in_progress', hostId: started[0]!.id, players: started, expiresAt: null },
    [SEEDED_CODES.expired]: {
      code: SEEDED_CODES.expired,
      status: 'expired',
      hostId: expired[0]!.id,
      players: expired,
      expiresAt: new Date(0).toISOString(),
    },
  };
}

/**
 * Same answer rule as the backend (backend/app/challenges/matching.py): trim and
 * collapse spaces, ignore capitals, compare numbers by value (12 = 12.0 = +12 = 012),
 * and compare comma lists item by item (1, 2, 4 = 1,2,4).
 */
const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

function canonicalNumber(text: string): string | null {
  if (!NUMBER.test(text)) return null;
  const sign = text.startsWith('-') ? '-' : '';
  const [whole = '', fraction = ''] = text.replace(/^[+-]/, '').split('.');
  const integer = whole.replace(/^0+/, '') || '0';
  const decimals = fraction.replace(/0+$/, '');
  const value = decimals ? `${integer}.${decimals}` : integer;
  return value === '0' ? '0' : sign + value;
}

function canonicalItem(text: string): string {
  const collapsed = text.trim().split(/\s+/).join(' ');
  return canonicalNumber(collapsed) ?? collapsed.toLowerCase();
}

export function canonicalAnswer(text: string): string {
  return text.trim().split(',').map(canonicalItem).join(',');
}

function fail(code: ApiErrorCode): never {
  throw new ApiError(code);
}

export function createMockApi(options: MockApiOptions = {}): GameApi {
  const {
    latencyMs = 300,
    bots = false,
    botIntervalMs = 1500,
    roomTtlMs = 30 * 60 * 1000,
    storage = null,
    now = () => Date.now(),
    challengeSeconds = 120,
    challengeStartSolved = 0,
  } = options;

  let memory: MockState = {};

  function load(): MockState {
    let state = memory;
    if (storage) {
      try {
        const raw = storage.getItem(STORAGE_KEY);
        state = raw ? (JSON.parse(raw) as MockState) : {};
      } catch {
        state = memory;
      }
    }
    // Seeds are always present and always in their demo state (the started demo room keeps its challenge progress).
    const seeds = seededRooms();
    for (const code of Object.keys(seeds)) {
      const game = state[code]?.game;
      if (game) seeds[code]!.game = game;
    }
    return { ...state, ...seeds };
  }

  function save(state: MockState): void {
    memory = state;
    if (storage) {
      try {
        storage.setItem(STORAGE_KEY, JSON.stringify(state));
      } catch {
        // Storage full or blocked: keep working from memory in this tab.
      }
    }
  }

  /** Load state, apply a change, save it. Runs synchronously so tabs can't interleave. */
  function transact<T>(fn: (state: MockState) => T): T {
    const state = load();
    const result = fn(state);
    save(state);
    return result;
  }

  async function delay(): Promise<void> {
    if (latencyMs > 0) await new Promise((resolve) => setTimeout(resolve, latencyMs));
  }

  function generateCode(state: MockState): string {
    for (;;) {
      let code = '';
      for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
        code += GENERATED_CODE_ALPHABET[Math.floor(Math.random() * GENERATED_CODE_ALPHABET.length)];
      }
      if (!state[code]) return code;
    }
  }

  /** Mimics the backend's display-name check (trimmed, 1–40 chars, no control chars). */
  function checkName(name: string): string {
    const trimmed = name.trim();
    const length = [...trimmed].length;
    if (length < 1 || length > 40 || /\p{C}/u.test(trimmed)) fail('INVALID_REQUEST');
    return trimmed;
  }

  function checkCodeFormat(code: string): void {
    if (!/^[A-HJ-NP-Z2-9]{6}$/.test(code)) fail('INVALID_ROOM_CODE');
  }

  /** PROPOSED, not in backend: an unstarted room past its expiry becomes expired. */
  function applyExpiry(room: MockRoom): void {
    if (room.status === 'waiting' && room.expiresAt && Date.parse(room.expiresAt) <= now()) {
      room.status = 'expired';
    }
  }

  /** Like the backend: bad credentials are rejected before revealing whether the room exists. */
  function authorize(state: MockState, code: string, token: string): { room: MockRoom; player: MockPlayer } {
    checkCodeFormat(code);
    const owner = Object.values(state).find((r) => r.players.some((p) => p.token === token));
    if (!owner) fail('UNAUTHORIZED');
    const room = state[code];
    if (!room) fail('ROOM_NOT_FOUND');
    if (owner.code !== code) fail('NOT_ROOM_MEMBER');
    applyExpiry(room);
    if (room.status === 'expired') fail('ROOM_EXPIRED');
    return { room, player: room.players.find((p) => p.token === token)! };
  }

  function addPlayer(room: MockRoom, name: string): MockPlayer {
    const player: MockPlayer = { id: newId(), name, isHost: room.players.length === 0, isActive: true, token: newId() };
    room.players.push(player);
    return player;
  }

  function toJoinResult(room: MockRoom, player: MockPlayer): JoinResult {
    return {
      sessionId: `mock-session-${room.code}`,
      roomCode: room.code,
      playerId: player.id,
      playerToken: player.token,
      isHost: player.isHost,
      playerCount: room.players.length,
    };
  }

  function toRoom(room: MockRoom): Room {
    return {
      code: room.code,
      status: room.status,
      hostId: room.hostId,
      players: room.players.map(({ id, name, isHost, isActive }) => ({ id, name, isHost, isActive })),
      maxPlayers: MAX_PLAYERS,
      expiresAt: room.expiresAt,
    };
  }

  const windows = {
    SABOTAGE: options.phaseSeconds?.sabotage ?? 15,
    DISCUSSION: options.phaseSeconds?.discussion ?? 60,
    VOTING: options.phaseSeconds?.voting ?? 30,
    ROUND_RESULTS: options.phaseSeconds?.results ?? 10,
  } as const;

  /** Started rooms get their game state the first time anyone looks. */
  function gameFor(room: MockRoom): MockGame {
    if (room.status === 'waiting') fail('GAME_NOT_STARTED');
    if (!room.game) {
      const phase = options.startPhase ?? 'SABOTAGE';
      const at = now();
      room.game = {
        phase,
        round: 1,
        phaseStartedAt: at,
        deadline: at + (phase === 'CHALLENGE' ? challengeSeconds : windows.SABOTAGE) * 1000,
        version: 1,
        solved: [],
        preSolved: challengeStartSolved,
        attempts: {},
        votes: {},
        sabotage: {},
        outcomes: [],
        lastSeen: {},
        winner: null,
        reason: null,
      };
    }
    return room.game;
  }

  function secondsLeft(game: MockGame): number {
    return Math.max(0, Math.ceil((game.deadline - now()) / 1000));
  }

  function solvedCount(game: MockGame): number {
    return game.preSolved + game.solved.length;
  }

  function roundChallenges(round: number) {
    return MOCK_CHALLENGES.filter((c) => c.round === round);
  }

  function roleOf(room: MockRoom, playerId: string): Role {
    const role = room.demoRoles?.[playerId];
    if (!role) fail('ROLE_UNAVAILABLE');
    return role;
  }

  function finish(room: MockRoom, game: MockGame, winner: Winner, reason: WinReason, at: number): void {
    game.phase = 'GAME_OVER';
    game.winner = winner;
    game.reason = reason;
    game.phaseStartedAt = at;
    game.version++;
    room.status = 'finished';
  }

  function enter(game: MockGame, phase: GamePhase, round: number, at: number): void {
    let seconds: number;
    if (phase === 'CHALLENGE') {
      seconds = game.sabotage[round] === 'REDUCE_TIME' ? Math.max(Math.min(15, challengeSeconds), challengeSeconds - 30) : challengeSeconds;
    } else {
      seconds = windows[phase as keyof typeof windows];
    }
    game.phase = phase;
    game.round = round;
    game.phaseStartedAt = at;
    game.deadline = at + seconds * 1000;
    game.version++;
  }

  function resolveRound(room: MockRoom, game: MockGame, at: number): void {
    const active = new Set(room.players.filter((p) => p.isActive).map((p) => p.id));
    const counted = Object.entries(game.votes[game.round] ?? {}).filter(
      ([voter, target]) => active.has(voter) && active.has(target) && voter !== target,
    );
    let eliminated: string | null = null;
    if (game.round >= 3 && counted.length) {
      const tally = new Map<string, number>();
      for (const [, target] of counted) tally.set(target, (tally.get(target) ?? 0) + 1);
      const ranked = [...tally.entries()].sort((a, b) => b[1] - a[1]);
      const tied = ranked.length > 1 && ranked[1]![1] === ranked[0]![1];
      if (!tied && ranked[0]![1] >= Math.floor(active.size / 2) + 1) eliminated = ranked[0]![0];
    }
    game.outcomes.push({ round: game.round, votesCast: counted.length, eliminatedPlayerId: eliminated });
    if (eliminated) {
      room.players.find((p) => p.id === eliminated)!.isActive = false;
      active.delete(eliminated);
    }
    const mafiaActive = [...active].some((id) => room.demoRoles?.[id] === 'MAFIA');
    const town = [...active].filter((id) => room.demoRoles?.[id] !== 'MAFIA').length;
    if (solvedCount(game) >= ESCAPE_TARGET) return finish(room, game, 'NON_MAFIA', 'ESCAPED', at);
    if (!mafiaActive) return finish(room, game, 'NON_MAFIA', 'MAFIA_ELIMINATED', at);
    if (town <= 1) return finish(room, game, 'MAFIA', 'MAFIA_PARITY', at);
    if (game.round >= FINAL_ROUND) return finish(room, game, 'MAFIA', 'ROUND_LIMIT', at);
    enter(game, 'ROUND_RESULTS', game.round, at);
  }

  /** Apply every phase change that is due, from the stored deadlines (same as the server). */
  function advance(room: MockRoom, game: MockGame): void {
    for (let guard = 0; guard < 64; guard++) {
      if (game.phase === 'GAME_OVER' || game.phase === 'WAITING') return;
      const t = now();
      let early = false;
      if (game.phase === 'CHALLENGE') early = roundChallenges(game.round).every((c) => game.solved.includes(c.id));
      if (game.phase === 'VOTING') {
        const voters = game.votes[game.round] ?? {};
        early = room.players.filter((p) => p.isActive).every((p) => voters[p.id]);
      }
      if (!early && t < game.deadline) return;
      const at = Math.min(t, game.deadline);
      if (game.phase === 'VOTING') resolveRound(room, game, at);
      else if (game.phase === 'ROUND_RESULTS') enter(game, 'SABOTAGE', game.round + 1, at);
      else enter(game, ({ SABOTAGE: 'CHALLENGE', CHALLENGE: 'DISCUSSION', DISCUSSION: 'VOTING' } as const)[game.phase], game.round, at);
    }
  }

  /**
   * Mock only (VITE_MOCK_BOTS): bots that haven't voted yet vote now, mostly for
   * one shared suspect, so a single tab can play through eliminations.
   */
  function botsVote(room: MockRoom, game: MockGame): void {
    if (game.phase !== 'VOTING') return;
    const votes = (game.votes[game.round] ??= {});
    const active = room.players.filter((p) => p.isActive);
    const waiting = active.filter((p) => p.isBot && !votes[p.id]);
    if (waiting.length === 0) return;
    const suspect = active[Math.floor(Math.random() * active.length)]!;
    for (const bot of waiting) {
      const others = active.filter((p) => p.id !== bot.id);
      const pick = suspect.id !== bot.id && Math.random() < 0.75 ? suspect : others[Math.floor(Math.random() * others.length)]!;
      votes[bot.id] = pick.id;
    }
    game.version++;
    advance(room, game);
  }

  function clueHiddenUntil(game: MockGame): number | null {
    if (game.phase !== 'CHALLENGE' || game.sabotage[game.round] !== 'HIDE_CLUE') return null;
    const until = game.phaseStartedAt + 30_000;
    return until > now() ? until : null;
  }

  function toBoard(room: MockRoom, game: MockGame, playerId: string): ChallengeBoard {
    const timerOpen = game.phase === 'CHALLENGE' && secondsLeft(game) > 0;
    const hidden = clueHiddenUntil(game);
    const playing = game.phase !== 'GAME_OVER';
    return {
      roomCode: room.code,
      phase: game.phase,
      round: game.round,
      solvedCount: solvedCount(game),
      escapeTarget: ESCAPE_TARGET,
      totalChallenges: TOTAL_CHALLENGES,
      deadline: playing ? new Date(game.deadline).toISOString() : null,
      secondsRemaining: playing ? secondsLeft(game) : null,
      challenges: roundChallenges(game.round).map(({ id, type, prompt }) => {
        const status: ChallengeStatus = game.solved.includes(id) ? 'SOLVED' : timerOpen ? 'OPEN' : 'CLOSED';
        return {
          id,
          type,
          prompt: !timerOpen
            ? 'This prompt is available only while the challenge is open.'
            : hidden && type === 'ESCAPE' ? HIDDEN_CLUE_PROMPT : prompt,
          status,
          attemptsLeft: MAX_ATTEMPTS - (game.attempts[`${playerId}:${id}`] ?? 0),
        };
      }),
      clueHiddenUntil: hidden ? new Date(hidden).toISOString() : null,
      winner: game.winner,
    };
  }

  function toSnapshot(room: MockRoom, game: MockGame, player: MockPlayer): GameSnapshot {
    const t = now();
    const role = roleOf(room, player.id);
    const playing = game.phase !== 'GAME_OVER';
    const active = room.players.filter((p) => p.isActive);
    const votes = game.votes[game.round] ?? {};
    const history = Object.keys(game.sabotage).length;
    const thisRound = game.sabotage[game.round] ?? null;
    const visible = playing && game.phase !== 'SABOTAGE' ? thisRound : null;
    const hidden = clueHiddenUntil(game);
    const last = game.outcomes[game.outcomes.length - 1];
    return {
      roomCode: room.code,
      stateVersion: game.version,
      phase: game.phase,
      round: game.round,
      finalRound: FINAL_ROUND,
      phaseDeadline: playing ? new Date(game.deadline).toISOString() : null,
      secondsRemaining: playing ? secondsLeft(game) : null,
      solvedCount: solvedCount(game),
      escapeTarget: ESCAPE_TARGET,
      me: { id: player.id, name: player.name, isHost: player.id === room.hostId, isActive: player.isActive, role },
      players: room.players.map((p) => ({
        id: p.id,
        name: p.name,
        isHost: p.id === room.hostId,
        isActive: p.isActive,
        connected: t - (game.lastSeen[p.id] ?? -Infinity) <= CONNECTED_WINDOW_MS,
      })),
      voting:
        game.phase === 'VOTING'
          ? {
              votesCast: active.filter((p) => votes[p.id]).length,
              eligibleVoters: active.length,
              hasVoted: Boolean(votes[player.id]),
              myVote: votes[player.id] ?? null,
              canEliminate: game.round >= 3,
              threshold: Math.floor(active.length / 2) + 1,
            }
          : null,
      sabotage:
        role === 'MAFIA'
          ? {
              remaining: MAX_SABOTAGES - history,
              usedThisRound: thisRound,
              canAct: game.phase === 'SABOTAGE' && player.isActive && !thisRound && history < MAX_SABOTAGES,
            }
          : null,
      effects: { timeReduced: visible === 'REDUCE_TIME', clueHiddenUntil: hidden ? new Date(hidden).toISOString() : null },
      lastRound: last ? { ...last, eliminationRound: last.round >= 3 } : null,
      result: game.winner && game.reason ? { winner: game.winner, reason: game.reason } : null,
    };
  }

  function requireRound(game: MockGame, round: number | undefined): void {
    if (round !== undefined && round !== game.round) fail('STALE_STATE');
  }

  function startBots(code: string): void {
    let next = 0;
    const timer = setInterval(() => {
      const keepGoing = transact((state) => {
        const room = state[code];
        if (!room) return false;
        applyExpiry(room);
        if (room.status !== 'waiting' || room.players.length >= MAX_PLAYERS) return false;
        addPlayer(room, BOT_NAMES[next++ % BOT_NAMES.length]!).isBot = true;
        return room.players.length < MAX_PLAYERS;
      });
      if (!keepGoing) clearInterval(timer);
    }, botIntervalMs);
  }

  return {
    async createRoom(name) {
      await delay();
      const result = transact((state) => {
        const displayName = checkName(name);
        const code = generateCode(state);
        const room: MockRoom = {
          code,
          status: 'waiting',
          hostId: '',
          players: [],
          expiresAt: new Date(now() + roomTtlMs).toISOString(),
        };
        const host = addPlayer(room, displayName);
        room.hostId = host.id;
        state[code] = room;
        return toJoinResult(room, host);
      });
      if (bots) startBots(result.roomCode);
      return result;
    },

    async joinRoom(code, name, token) {
      await delay();
      return transact((state) => {
        const displayName = checkName(name);
        if (token !== undefined) {
          authorize(state, code, token);
          fail('ALREADY_JOINED');
        }
        checkCodeFormat(code);
        const room = state[code];
        if (!room) fail('ROOM_NOT_FOUND');
        applyExpiry(room);
        if (room.status === 'expired') fail('ROOM_EXPIRED');
        if (room.status !== 'waiting') fail('GAME_ALREADY_STARTED');
        if (room.players.length >= MAX_PLAYERS) fail('ROOM_FULL');
        return toJoinResult(room, addPlayer(room, displayName));
      });
    },

    async getRoom(code, token) {
      await delay();
      return transact((state) => toRoom(authorize(state, code, token).room));
    },

    async getPrivateState(code, token) {
      await delay();
      return transact((state) => {
        const { room, player } = authorize(state, code, token);
        const waiting = room.status === 'waiting';
        const role = waiting ? null : room.demoRoles?.[player.id];
        if (!waiting && !role) fail('ROLE_UNAVAILABLE');
        const game = waiting ? null : gameFor(room);
        return {
          roomCode: code,
          phase: game ? game.phase : 'WAITING',
          round: game ? game.round : 0,
          myPlayerId: player.id,
          myRole: role ?? null,
        };
      });
    },

    async leaveRoom(code, token) {
      await delay();
      transact((state) => {
        const { room, player } = authorize(state, code, token);
        if (room.status !== 'waiting') fail('GAME_ALREADY_STARTED');
        room.players = room.players.filter((p) => p.id !== player.id);
        if (room.players.length === 0) {
          delete state[code];
        } else if (room.hostId === player.id) {
          // PROPOSED: hosting passes to the longest-waiting remaining player.
          const nextHost = room.players[0]!;
          nextHost.isHost = true;
          room.hostId = nextHost.id;
        }
      });
    },

    async startGame(code, token) {
      await delay();
      return transact((state) => {
        const { room, player } = authorize(state, code, token);
        if (room.status !== 'waiting') fail('GAME_ALREADY_STARTED');
        if (room.hostId !== player.id) fail('HOST_ONLY');
        if (room.players.length !== MAX_PLAYERS) fail('FOUR_PLAYERS_REQUIRED');
        const roles: Role[] = [...ROLES];
        for (let index = roles.length - 1; index > 0; index--) {
          const swap = Math.floor(Math.random() * (index + 1));
          [roles[index], roles[swap]] = [roles[swap]!, roles[index]!];
        }
        room.demoRoles = Object.fromEntries(room.players.map((member, index) => [member.id, roles[index]!]));
        room.status = 'in_progress';
        return { roomCode: room.code, status: room.status };
      });
    },

    async getChallenges(code, token) {
      await delay();
      return transact((state) => {
        const { room, player } = authorize(state, code, token);
        return toBoard(room, gameFor(room), player.id);
      });
    },

    async submitAnswer(code, token, challengeId, answer, round) {
      await delay();
      return transact((state) => {
        const { room, player } = authorize(state, code, token);
        const game = gameFor(room);
        requireRound(game, round);
        if (game.phase !== 'CHALLENGE') fail('WRONG_PHASE');
        if (!player.isActive) fail('PLAYER_ELIMINATED');
        const challenge = roundChallenges(game.round).find((c) => c.id === challengeId);
        if (!challenge) fail('CHALLENGE_NOT_FOUND');
        const submitted = answer.trim();
        if (submitted.length < 1 || submitted.length > MAX_ANSWER_LENGTH) fail('INVALID_ANSWER');
        if (secondsLeft(game) <= 0) fail('TIME_EXPIRED');
        if (game.solved.includes(challenge.id)) fail('CHALLENGE_RESOLVED');
        const key = `${player.id}:${challenge.id}`;
        const used = game.attempts[key] ?? 0;
        if (used >= MAX_ATTEMPTS) fail('ATTEMPT_LIMIT');
        game.attempts[key] = used + 1;
        game.version++;

        const correct = canonicalAnswer(submitted) === canonicalAnswer(challenge.answer);
        let penaltySeconds = 0;
        if (correct) {
          game.solved.push(challenge.id);
          (game.solvedBy ??= {})[challenge.id] = player.id;
          if (solvedCount(game) >= ESCAPE_TARGET) finish(room, game, 'NON_MAFIA', 'ESCAPED', now());
        } else {
          penaltySeconds = WRONG_ANSWER_PENALTY_SECONDS;
          game.deadline = Math.max(now(), game.deadline - WRONG_ANSWER_PENALTY_SECONDS * 1000);
        }
        return {
          challengeId: challenge.id,
          correct,
          solvedCount: solvedCount(game),
          escapeTarget: ESCAPE_TARGET,
          attemptsLeft: MAX_ATTEMPTS - game.attempts[key]!,
          penaltySeconds,
          deadline: new Date(game.deadline).toISOString(),
          secondsRemaining: secondsLeft(game),
          phase: game.phase,
          winner: game.winner,
        };
      });
    },

    async getGame(code, token) {
      await delay();
      return transact((state) => {
        const { room, player } = authorize(state, code, token);
        const game = gameFor(room);
        advance(room, game);
        if (bots) {
          botsVote(room, game);
          // Bots never poll; count them as connected so the roster doesn't say "Reconnecting…".
          for (const bot of room.players) if (bot.isBot) game.lastSeen[bot.id] = now();
        }
        game.lastSeen[player.id] = now();
        return toSnapshot(room, game, player);
      });
    },

    async castVote(code, token, round, candidateId) {
      await delay();
      return transact((state) => {
        const { room, player } = authorize(state, code, token);
        const game = gameFor(room);
        advance(room, game);
        requireRound(game, round);
        if (game.phase !== 'VOTING') fail('WRONG_PHASE');
        if (!player.isActive) fail('PLAYER_ELIMINATED');
        const candidate = room.players.find((p) => p.id === candidateId);
        if (!candidate) fail('CANDIDATE_NOT_FOUND');
        if (candidate.id === player.id || !candidate.isActive) fail('INELIGIBLE_CANDIDATE');
        const votes = (game.votes[game.round] ??= {});
        if (votes[player.id]) fail('DUPLICATE_VOTE');
        votes[player.id] = candidate.id;
        game.version++;
        const votedRound = game.round;
        advance(room, game);
        return { round: votedRound, phase: game.phase, stateVersion: game.version };
      });
    },

    async sabotage(code, token, round, action) {
      await delay();
      return transact((state) => {
        const { room, player } = authorize(state, code, token);
        const game = gameFor(room);
        advance(room, game);
        requireRound(game, round);
        if (action !== 'HIDE_CLUE' && action !== 'REDUCE_TIME') fail('INVALID_SABOTAGE');
        if (roleOf(room, player.id) !== 'MAFIA') fail('MAFIA_ONLY');
        if (!player.isActive) fail('PLAYER_ELIMINATED');
        if (game.phase !== 'SABOTAGE') fail('WRONG_PHASE');
        const used = Object.keys(game.sabotage).length;
        if (game.sabotage[game.round] || used >= MAX_SABOTAGES) fail('SABOTAGE_LIMIT');
        game.sabotage[game.round] = action;
        game.version++;
        return { round: game.round, action, remainingSabotages: MAX_SABOTAGES - used - 1, stateVersion: game.version };
      });
    },

    async getResults(code, token) {
      await delay();
      return transact((state) => {
        const { room } = authorize(state, code, token);
        const game = room.game;
        if (!game || game.phase !== 'GAME_OVER' || !game.winner || !game.reason) fail('GAME_NOT_OVER');
        return {
          winner: game.winner,
          reason: game.reason,
          solvedCount: solvedCount(game),
          finalRound: game.round,
          completedAt: new Date(game.phaseStartedAt).toISOString(),
          players: room.players.map((p) => {
            const role = roleOf(room, p.id);
            const won = (role === 'MAFIA') === (game.winner === 'MAFIA');
            const solves = Object.values(game.solvedBy ?? {}).filter((id) => id === p.id).length;
            return { id: p.id, role, score: (won ? 100 : 0) + 10 * solves };
          }),
        };
      });
    },
  };
}
