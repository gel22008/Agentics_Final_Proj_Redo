import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './errors';
import { SEEDED_CODES, canonicalAnswer, createMockApi } from './mockApi';
import type { GameApi, JoinResult } from './types';

async function errorCode(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(ApiError);
    return (err as ApiError).code;
  }
  throw new Error('expected the call to fail');
}

/** Creates a room and fills it to `count` players. Returns everyone's registration (host first). */
async function roomWith(api: GameApi, count: number): Promise<JoinResult[]> {
  const host = await api.createRoom('Host');
  const players = [host];
  for (let i = 2; i <= count; i++) players.push(await api.joinRoom(host.roomCode, `P${i}`));
  return players;
}

describe('mockApi', () => {
  afterEach(() => vi.useRealTimers());

  it('returns no role while waiting, then one stable demo role per authenticated player', async () => {
    const api = createMockApi({ latencyMs: 0 });
    const players = await roomWith(api, 4);
    const host = players[0]!;
    expect((await api.getPrivateState(host.roomCode, host.playerToken)).myRole).toBeNull();
    await api.startGame(host.roomCode, host.playerToken);
    const roles = [];
    for (const player of players) {
      const state = await api.getPrivateState(host.roomCode, player.playerToken);
      expect(state.myPlayerId).toBe(player.playerId);
      expect(Object.keys(state).sort()).toEqual(['myPlayerId', 'myRole', 'phase', 'roomCode', 'round']);
      expect(await api.getPrivateState(host.roomCode, player.playerToken)).toEqual(state);
      expect((await api.getRoom(host.roomCode, player.playerToken)).players.every((member) => !('role' in member))).toBe(true);
      roles.push(state.myRole);
    }
    expect(new Set(roles)).toEqual(new Set(['MAFIA', 'DETECTIVE', 'HACKER', 'CIVILIAN']));
  });

  it('rejects authenticated duplicate joins while preserving the existing seat', async () => {
    const api = createMockApi({ latencyMs: 0 });
    const host = await api.createRoom('Alice');
    expect(await errorCode(api.joinRoom(host.roomCode, 'Different name', host.playerToken))).toBe('ALREADY_JOINED');
    expect((await api.getRoom(host.roomCode, host.playerToken)).players).toHaveLength(1);
  });

  it('rejects unknown and cross-room private-role requests', async () => {
    const api = createMockApi({ latencyMs: 0 });
    const a = await api.createRoom('Alice');
    const b = await api.createRoom('Bob');
    expect(await errorCode(api.getPrivateState(a.roomCode, 'invalid'))).toBe('UNAUTHORIZED');
    expect(await errorCode(api.getPrivateState(a.roomCode, b.playerToken))).toBe('NOT_ROOM_MEMBER');
  });

  it('creates a room with the creator as host', async () => {
    const api = createMockApi({ latencyMs: 0 });
    const host = await api.createRoom('  Alice  ');

    expect(host.roomCode).toMatch(/^[A-HJKMNP-Z2-9]{6}$/);
    expect(host).toMatchObject({ isHost: true, playerCount: 1 });

    const room = await api.getRoom(host.roomCode, host.playerToken);
    expect(room).toMatchObject({ code: host.roomCode, status: 'waiting', hostId: host.playerId, maxPlayers: 4 });
    expect(room.players).toEqual([{ id: host.playerId, name: 'Alice', isHost: true, isActive: true }]);
  });

  it('never exposes tokens in room data', async () => {
    const api = createMockApi({ latencyMs: 0 });
    const [host] = await roomWith(api, 2);
    const room = await api.getRoom(host!.roomCode, host!.playerToken);
    expect(JSON.stringify(room)).not.toContain(host!.playerToken);
  });

  it('lets players join until the room has 4', async () => {
    const api = createMockApi({ latencyMs: 0 });
    const [host, p2] = await roomWith(api, 2);

    expect(p2).toMatchObject({ roomCode: host!.roomCode, isHost: false, playerCount: 2 });
    expect((await api.getRoom(host!.roomCode, p2!.playerToken)).players.map((p) => p.name)).toEqual(['Host', 'P2']);
  });

  it('rejects a 5th player with ROOM_FULL', async () => {
    const api = createMockApi({ latencyMs: 0 });
    const [host] = await roomWith(api, 4);
    expect(await errorCode(api.joinRoom(host!.roomCode, 'Late'))).toBe('ROOM_FULL');
  });

  it('allows duplicate names, like the backend', async () => {
    const api = createMockApi({ latencyMs: 0 });
    const host = await api.createRoom('Sam');
    const twin = await api.joinRoom(host.roomCode, 'sam');
    expect(twin.playerId).not.toBe(host.playerId);
  });

  it.each([
    [SEEDED_CODES.full, 'ROOM_FULL'],
    [SEEDED_CODES.expired, 'ROOM_EXPIRED'],
    [SEEDED_CODES.started, 'GAME_ALREADY_STARTED'],
    ['ZZZZZZ', 'ROOM_NOT_FOUND'],
    ['ABC10O', 'INVALID_ROOM_CODE'],
  ])('joining %s fails with %s', async (code, expected) => {
    const api = createMockApi({ latencyMs: 0 });
    expect(await errorCode(api.joinRoom(code, 'Alice'))).toBe(expected);
  });

  it('expires an unstarted room after its TTL (PROPOSED, mock only)', async () => {
    let now = 0;
    const api = createMockApi({ latencyMs: 0, roomTtlMs: 1000, now: () => now });
    const host = await api.createRoom('Alice');
    now = 1000;
    expect(await errorCode(api.joinRoom(host.roomCode, 'Bob'))).toBe('ROOM_EXPIRED');
    expect(await errorCode(api.getRoom(host.roomCode, host.playerToken))).toBe('ROOM_EXPIRED');
  });

  it('rejects invalid names with INVALID_REQUEST', async () => {
    const api = createMockApi({ latencyMs: 0 });
    expect(await errorCode(api.createRoom('   '))).toBe('INVALID_REQUEST');
    expect(await errorCode(api.createRoom('x'.repeat(41)))).toBe('INVALID_REQUEST');
  });

  describe('startGame', () => {
    it.each([1, 2, 3])('needs 4 players (fails with %i)', async (count) => {
      const api = createMockApi({ latencyMs: 0 });
      const [host] = await roomWith(api, count);
      expect(await errorCode(api.startGame(host!.roomCode, host!.playerToken))).toBe('FOUR_PLAYERS_REQUIRED');
    });

    it('only the host can start', async () => {
      const api = createMockApi({ latencyMs: 0 });
      const [host, p2] = await roomWith(api, 4);
      expect(await errorCode(api.startGame(host!.roomCode, p2!.playerToken))).toBe('HOST_ONLY');
    });

    it('host starts with 4 players; then nobody can join or start again', async () => {
      const api = createMockApi({ latencyMs: 0 });
      const [host, p2] = await roomWith(api, 4);

      expect(await api.startGame(host!.roomCode, host!.playerToken)).toEqual({ roomCode: host!.roomCode, status: 'in_progress' });
      expect((await api.getRoom(host!.roomCode, p2!.playerToken)).status).toBe('in_progress');
      expect(await errorCode(api.startGame(host!.roomCode, host!.playerToken))).toBe('GAME_ALREADY_STARTED');
      expect(await errorCode(api.joinRoom(host!.roomCode, 'Late'))).toBe('GAME_ALREADY_STARTED');
    });
  });

  describe('auth', () => {
    it('rejects an unknown token with UNAUTHORIZED', async () => {
      const api = createMockApi({ latencyMs: 0 });
      const host = await api.createRoom('Alice');
      expect(await errorCode(api.getRoom(host.roomCode, 'not-a-token'))).toBe('UNAUTHORIZED');
    });

    it("rejects another room's token with NOT_ROOM_MEMBER", async () => {
      const api = createMockApi({ latencyMs: 0 });
      const a = await api.createRoom('Alice');
      const b = await api.createRoom('Bob');
      expect(await errorCode(api.getRoom(a.roomCode, b.playerToken))).toBe('NOT_ROOM_MEMBER');
    });
  });

  describe('leaveRoom (PROPOSED, mock only)', () => {
    it('removes the player and frees the seat', async () => {
      const api = createMockApi({ latencyMs: 0 });
      const [host, , , p4] = await roomWith(api, 4);
      await api.leaveRoom(host!.roomCode, p4!.playerToken);

      expect((await api.getRoom(host!.roomCode, host!.playerToken)).players).toHaveLength(3);
      expect(await errorCode(api.getRoom(host!.roomCode, p4!.playerToken))).toBe('UNAUTHORIZED');
      await expect(api.joinRoom(host!.roomCode, 'New')).resolves.toMatchObject({ playerCount: 4 });
    });

    it('passes hosting to the next player when the host leaves', async () => {
      const api = createMockApi({ latencyMs: 0 });
      const [host, p2] = await roomWith(api, 3);
      await api.leaveRoom(host!.roomCode, host!.playerToken);

      const room = await api.getRoom(host!.roomCode, p2!.playerToken);
      expect(room.hostId).toBe(p2!.playerId);
      expect(room.players[0]).toMatchObject({ id: p2!.playerId, isHost: true });
    });
  });

  it('shares rooms between instances using the same storage (multiple tabs)', async () => {
    const data = new Map<string, string>();
    const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
    const tab1 = createMockApi({ latencyMs: 0, storage });
    const tab2 = createMockApi({ latencyMs: 0, storage });

    const host = await tab1.createRoom('Alice');
    await tab2.joinRoom(host.roomCode, 'Bob');
    expect((await tab1.getRoom(host.roomCode, host.playerToken)).players).toHaveLength(2);
  });

  it('bots fill a new room one at a time when enabled', async () => {
    vi.useFakeTimers();
    const api = createMockApi({ latencyMs: 0, bots: true, botIntervalMs: 1500 });
    const host = await api.createRoom('Alice');
    const count = async () => (await api.getRoom(host.roomCode, host.playerToken)).players.length;

    expect(await count()).toBe(1);
    await vi.advanceTimersByTimeAsync(1500);
    expect(await count()).toBe(2);
    await vi.advanceTimersByTimeAsync(3000);
    expect(await count()).toBe(4);
    await vi.advanceTimersByTimeAsync(3000);
    expect(await count()).toBe(4);
  });
});

describe('mockApi challenges', () => {
  /** A started 4-player room on a controllable clock. */
  async function startedRoom(options: { challengeStartSolved?: number } = {}) {
    let clock = Date.parse('2026-11-19T18:00:00Z');
    const api = createMockApi({ latencyMs: 0, now: () => clock, challengeSeconds: 120, startPhase: 'CHALLENGE', ...options });
    const players = await roomWith(api, 4);
    const host = players[0]!;
    await api.startGame(host.roomCode, host.playerToken);
    const tick = (ms: number) => {
      clock += ms;
    };
    return { api, players, host, code: host.roomCode, tick };
  }

  it('rejects challenges before the game starts', async () => {
    const api = createMockApi({ latencyMs: 0 });
    const [host] = await roomWith(api, 2);
    expect(await errorCode(api.getChallenges(host!.roomCode, host!.playerToken))).toBe('GAME_NOT_STARTED');
  });

  it('serves the round pair with a timer and never exposes answers', async () => {
    const { api, host, code } = await startedRoom();
    const board = await api.getChallenges(code, host.playerToken);

    expect(board).toMatchObject({ phase: 'CHALLENGE', round: 1, solvedCount: 0, escapeTarget: 8, totalChallenges: 10, secondsRemaining: 120 });
    expect(board.challenges.map((c) => [c.id, c.type, c.status, c.attemptsLeft])).toEqual([
      ['CM01', 'CODING', 'OPEN', 3],
      ['CM02', 'ESCAPE', 'OPEN', 3],
    ]);
    const json = JSON.stringify(board);
    expect(json).not.toContain('"12"');
    expect(json).not.toContain('HELLO');
  });

  it('a wrong answer costs 15 seconds and one try', async () => {
    const { api, host, code } = await startedRoom();
    const result = await api.submitAnswer(code, host.playerToken, 'CM01', '11');

    expect(result).toMatchObject({ correct: false, penaltySeconds: 15, attemptsLeft: 2, secondsRemaining: 105, solvedCount: 0 });
    expect((await api.getChallenges(code, host.playerToken)).secondsRemaining).toBe(105);
  });

  it('answers ignore capitals and spacing, and numbers compare by value', async () => {
    const { api, players, code } = await startedRoom();
    const [p1, p2] = players;
    expect((await api.submitAnswer(code, p1!.playerToken, 'CM02', '  hello  ')).correct).toBe(true);
    expect((await api.submitAnswer(code, p2!.playerToken, 'CM01', '12.0')).correct).toBe(true);
  });

  it('canonicalAnswer matches the backend rule', () => {
    expect(canonicalAnswer(' Hello   World ')).toBe('hello world');
    expect(canonicalAnswer('+012')).toBe('12');
    expect(canonicalAnswer('2.50')).toBe('2.5');
    expect(canonicalAnswer('-0')).toBe('0');
    expect(canonicalAnswer('.5')).toBe('0.5');
    expect(canonicalAnswer('1, 2, 4')).toBe('1,2,4');
    expect(canonicalAnswer('1e1')).toBe('1e1');
    expect(canonicalAnswer('4,2,1')).not.toBe(canonicalAnswer('1,2,4'));
  });

  it('allows 3 tries per player per challenge', async () => {
    const { api, players, code } = await startedRoom();
    const [p1, p2] = players;
    for (let i = 0; i < 3; i++) await api.submitAnswer(code, p1!.playerToken, 'CM01', 'nope');
    expect(await errorCode(api.submitAnswer(code, p1!.playerToken, 'CM01', '12'))).toBe('ATTEMPT_LIMIT');
    // A teammate still has their own tries.
    expect((await api.submitAnswer(code, p2!.playerToken, 'CM01', '12')).correct).toBe(true);
  });

  it('counts a challenge once', async () => {
    const { api, players, code } = await startedRoom();
    const [p1, p2] = players;
    expect((await api.submitAnswer(code, p1!.playerToken, 'CM01', '12')).solvedCount).toBe(1);
    expect(await errorCode(api.submitAnswer(code, p2!.playerToken, 'CM01', '12'))).toBe('CHALLENGE_RESOLVED');
    const board = await api.getChallenges(code, p2!.playerToken);
    expect(board.solvedCount).toBe(1);
    expect(board.challenges[0]!.status).toBe('SOLVED');
  });

  it('rejects answers after time runs out and closes open challenges', async () => {
    const { api, host, code, tick } = await startedRoom();
    // The round timer starts the first time someone opens the board.
    await api.getChallenges(code, host.playerToken);
    tick(121_000);
    expect(await errorCode(api.submitAnswer(code, host.playerToken, 'CM01', '12'))).toBe('TIME_EXPIRED');
    const board = await api.getChallenges(code, host.playerToken);
    expect(board.secondsRemaining).toBe(0);
    expect(board.challenges.every((c) => c.status === 'CLOSED')).toBe(true);
  });

  it('the penalty never pushes the deadline into the past', async () => {
    const { api, host, code, tick } = await startedRoom();
    // The round timer starts the first time someone opens the board.
    await api.getChallenges(code, host.playerToken);
    tick(110_000);
    const result = await api.submitAnswer(code, host.playerToken, 'CM01', 'nope');
    expect(result.secondsRemaining).toBe(0);
  });

  it('rejects unknown challenges and blank answers', async () => {
    const { api, host, code } = await startedRoom();
    expect(await errorCode(api.submitAnswer(code, host.playerToken, 'CM99', '12'))).toBe('CHALLENGE_NOT_FOUND');
    expect(await errorCode(api.submitAnswer(code, host.playerToken, 'CM01', '   '))).toBe('INVALID_ANSWER');
  });

  it('the 8th solve wins the game for the team', async () => {
    const { api, host, code } = await startedRoom({ challengeStartSolved: 6 });
    expect(await api.submitAnswer(code, host.playerToken, 'CM01', '12')).toMatchObject({ solvedCount: 7, winner: null, phase: 'CHALLENGE' });
    expect(await api.submitAnswer(code, host.playerToken, 'CM02', 'HELLO')).toMatchObject({
      solvedCount: 8,
      winner: 'NON_MAFIA',
      phase: 'GAME_OVER',
    });
    expect((await api.getRoom(code, host.playerToken)).status).toBe('finished');
  });
});

describe('mockApi round engine', () => {
  async function game(options: Parameters<typeof createMockApi>[0] = {}) {
    let clock = Date.parse('2026-11-30T18:00:00Z');
    const api = createMockApi({ latencyMs: 0, now: () => clock, ...options });
    const players = await roomWith(api, 4);
    const host = players[0]!;
    await api.startGame(host.roomCode, host.playerToken);
    const snap = (p = host) => api.getGame(host.roomCode, p.playerToken);
    const roles = await Promise.all(players.map(async (p) => (await snap(p)).me.role));
    const mafia = players[roles.indexOf('MAFIA')]!;
    const town = players.filter((p) => p !== mafia);
    const tick = (s: number) => {
      clock += s * 1000;
    };
    const toPhase = async (phase: string, round?: number) => {
      for (let i = 0; i < 40; i++) {
        const s = await snap();
        if (s.phase === phase && (round === undefined || s.round === round)) return s;
        tick(s.secondsRemaining ?? 0);
      }
      throw new Error(`never reached ${phase}`);
    };
    return { api, players, host, code: host.roomCode, snap, mafia, town, tick, toPhase };
  }

  it('runs the server phase order on deadlines and catches up after a gap', async () => {
    const g = await game();
    expect(await g.snap()).toMatchObject({ phase: 'SABOTAGE', round: 1, secondsRemaining: 15 });
    g.tick(15);
    expect(await g.snap()).toMatchObject({ phase: 'CHALLENGE', secondsRemaining: 120 });
    g.tick(120 + 60 + 30 + 10 + 15 + 5);
    expect(await g.snap()).toMatchObject({ phase: 'CHALLENGE', round: 2, secondsRemaining: 115 });
  });

  it('serves each round its own challenges and rejects stale rounds', async () => {
    const g = await game();
    await g.toPhase('CHALLENGE', 2);
    const board = await g.api.getChallenges(g.code, g.host.playerToken);
    expect(board.challenges.map((c) => c.id)).toEqual(['CM03', 'CM04']);
    expect(await errorCode(g.api.submitAnswer(g.code, g.host.playerToken, 'CM03', '3', 1))).toBe('STALE_STATE');
    expect((await g.api.submitAnswer(g.code, g.host.playerToken, 'CM03', '3', 2)).correct).toBe(true);
  });

  it('only the Mafia sabotages, once per round', async () => {
    const g = await game();
    expect(await errorCode(g.api.sabotage(g.code, g.town[0]!.playerToken, 1, 'HIDE_CLUE'))).toBe('MAFIA_ONLY');
    expect((await g.api.sabotage(g.code, g.mafia.playerToken, 1, 'REDUCE_TIME')).remainingSabotages).toBe(2);
    expect(await errorCode(g.api.sabotage(g.code, g.mafia.playerToken, 1, 'HIDE_CLUE'))).toBe('SABOTAGE_LIMIT');
    expect((await g.snap(g.town[0])).sabotage).toBeNull();
    expect(await g.toPhase('CHALLENGE', 1)).toMatchObject({ secondsRemaining: 90, effects: { timeReduced: true } });
  });

  it('voting out the Mafia in round 3 ends the game with roles revealed', async () => {
    const g = await game();
    await g.toPhase('VOTING', 3);
    for (const voter of g.town) await g.api.castVote(g.code, voter.playerToken, 3, g.mafia.playerId);
    expect(await errorCode(g.api.castVote(g.code, g.mafia.playerToken, 3, g.mafia.playerId))).toBe('INELIGIBLE_CANDIDATE');
    g.tick(30);
    expect(await g.snap()).toMatchObject({ phase: 'GAME_OVER', result: { winner: 'NON_MAFIA', reason: 'MAFIA_ELIMINATED' } });
    const results = await g.api.getResults(g.code, g.host.playerToken);
    expect(results.players.find((p) => p.id === g.mafia.playerId)!.role).toBe('MAFIA');
  });

  it('results are unavailable before the game ends', async () => {
    const g = await game();
    expect(await errorCode(g.api.getResults(g.code, g.host.playerToken))).toBe('GAME_NOT_OVER');
  });

  it('bots vote by themselves during VOTING so one tab can play (VITE_MOCK_BOTS)', async () => {
    vi.useFakeTimers();
    let clock = Date.parse('2026-11-30T18:00:00Z');
    const api = createMockApi({ latencyMs: 0, bots: true, botIntervalMs: 100, now: () => clock });
    const host = await api.createRoom('Alice');
    await vi.advanceTimersByTimeAsync(300);
    await api.startGame(host.roomCode, host.playerToken);
    // random() = 0: each round's shared suspect is the first active player (Alice), and
    // every bot follows it. Set before walking, because bots vote on the first VOTING fetch.
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const snap = () => api.getGame(host.roomCode, host.playerToken);
    for (let i = 0; i < 40; i++) {
      const s = await snap();
      if (s.phase === 'VOTING' && s.round === 3) break;
      clock += (s.secondsRemaining ?? 0) * 1000;
    }
    expect((await snap()).voting).toMatchObject({ votesCast: 3, hasVoted: false });
    clock += 30_000;
    const after = await snap();
    expect(after.lastRound).toMatchObject({ round: 3, votesCast: 3, eliminatedPlayerId: host.playerId });
    expect(after.me.isActive).toBe(false);
    // Bots never poll, but they still show as connected.
    expect(after.players.filter((p) => p.id !== host.playerId).every((p) => p.connected)).toBe(true);
  });
});
