import { describe, expect, it, vi } from 'vitest';
import { ApiError } from './errors';
import { createHttpApi, phaseToStatus } from './httpApi';

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function setup(response: Response | Error) {
  const fetchMock = vi.fn((_url: string, _init: RequestInit) =>
    response instanceof Error ? Promise.reject(response) : Promise.resolve(response),
  );
  const api = createHttpApi('http://api.test/', fetchMock as unknown as typeof fetch);
  const lastCall = () => {
    const [url, init] = fetchMock.mock.calls[fetchMock.mock.calls.length - 1]!;
    return { url, init, headers: init.headers as Record<string, string> };
  };
  return { api, fetchMock, lastCall };
}

const registration = {
  session_id: 's1',
  room_code: 'AB7K9Q',
  player_id: 'p1',
  player_token: 'secret-token',
  is_host: true,
  phase: 'WAITING',
  player_count: 1,
};

describe('httpApi', () => {
  it('createRoom posts display_name and maps the registration to camelCase', async () => {
    const { api, lastCall } = setup(jsonResponse(201, registration));
    const result = await api.createRoom('Alice');

    expect(lastCall().url).toBe('http://api.test/api/sessions');
    expect(lastCall().init.method).toBe('POST');
    expect(JSON.parse(lastCall().init.body as string)).toEqual({ display_name: 'Alice' });
    expect(lastCall().headers.Authorization).toBeUndefined();
    expect(result).toEqual({
      sessionId: 's1',
      roomCode: 'AB7K9Q',
      playerId: 'p1',
      playerToken: 'secret-token',
      isHost: true,
      playerCount: 1,
    });
  });

  it('getRoom sends the token only in the Authorization header and maps the lobby', async () => {
    const { api, lastCall } = setup(
      jsonResponse(200, {
        room_code: 'AB7K9Q',
        phase: 'WAITING',
        host_player_id: 'p1',
        players: [{ player_id: 'p1', display_name: 'Alice', is_host: true, is_active: true }],
        player_count: 1,
        capacity: 4,
      }),
    );
    const room = await api.getRoom('AB7K9Q', 'secret-token');

    expect(lastCall().url).toBe('http://api.test/api/sessions/AB7K9Q');
    expect(lastCall().url).not.toContain('secret-token');
    expect(lastCall().headers.Authorization).toBe('Bearer secret-token');
    expect(room).toEqual({
      code: 'AB7K9Q',
      status: 'waiting',
      hostId: 'p1',
      players: [{ id: 'p1', name: 'Alice', isHost: true, isActive: true }],
      maxPlayers: 4,
      expiresAt: null,
    });
  });

  it('startGame posts {} with the token', async () => {
    const { api, lastCall } = setup(
      jsonResponse(200, { room_code: 'AB7K9Q', phase: 'SABOTAGE', round: 1, player_count: 4, my_role: 'MAFIA' }),
    );
    expect(await api.startGame('AB7K9Q', 'secret-token')).toEqual({ roomCode: 'AB7K9Q', status: 'in_progress' });
    expect(lastCall().url).toBe('http://api.test/api/sessions/AB7K9Q/start');
    expect(lastCall().init.body).toBe('{}');
    expect(lastCall().headers.Authorization).toBe('Bearer secret-token');
  });

  it('leaveRoom makes no request (no backend endpoint yet)', async () => {
    const { api, fetchMock } = setup(jsonResponse(200, {}));
    await api.leaveRoom('AB7K9Q', 'secret-token');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    [409, 'ROOM_FULL', 'ROOM_FULL'],
    [404, 'ROOM_NOT_FOUND', 'ROOM_NOT_FOUND'],
    [403, 'HOST_ONLY', 'HOST_ONLY'],
    [500, 'SOMETHING_NEW', 'UNKNOWN'],
  ])('maps a %i %s error envelope to %s', async (status, wireCode, expected) => {
    const { api } = setup(jsonResponse(status, { error: { code: wireCode, message: 'x', details: {} } }));
    const err = await api.joinRoom('AB7K9Q', 'Bob').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ code: expected, status });
  });

  it('maps a fetch failure to NETWORK_ERROR', async () => {
    const { api } = setup(new TypeError('Failed to fetch'));
    await expect(api.getRoom('AB7K9Q', 't')).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
  });

  it('maps phases to client status', () => {
    expect(phaseToStatus('WAITING')).toBe('waiting');
    expect(phaseToStatus('SABOTAGE')).toBe('in_progress');
    expect(phaseToStatus('VOTING')).toBe('in_progress');
    expect(phaseToStatus('GAME_OVER')).toBe('finished');
  });

  it('fetches private state with only a bearer header and an explicit response allowlist', async () => {
    const { api, lastCall } = setup(jsonResponse(200, {
      room_code: 'AB7K9Q', phase: 'SABOTAGE', round: 1, my_player_id: 'p1', my_role: 'HACKER',
      ignored_server_field: 'must-not-enter-view-state',
    }));
    expect(await api.getPrivateState('AB7K9Q', 'secret-token')).toEqual({
      roomCode: 'AB7K9Q', phase: 'SABOTAGE', round: 1, myPlayerId: 'p1', myRole: 'HACKER',
    });
    expect(lastCall().url).toBe('http://api.test/api/sessions/AB7K9Q/state');
    expect(lastCall().headers.Authorization).toBe('Bearer secret-token');
    expect(lastCall().init.cache).toBe('no-store');
    expect(lastCall().init.body).toBeUndefined();
  });

  it.each([
    { room_code: 'OTHER2', phase: 'SABOTAGE', round: 1, my_player_id: 'p1', my_role: 'MAFIA' },
    { room_code: 'AB7K9Q', phase: 'UNKNOWN', round: 1, my_player_id: 'p1', my_role: 'MAFIA' },
    { room_code: 'AB7K9Q', phase: 'SABOTAGE', round: 1, my_player_id: 'p1', my_role: 'ADMIN' },
    { room_code: 'AB7K9Q', phase: 'WAITING', round: 0, my_player_id: 'p1', my_role: 'MAFIA' },
    { room_code: 'AB7K9Q', phase: 'SABOTAGE', round: 1, my_player_id: 'p1', my_role: null },
    { room_code: 'AB7K9Q', phase: 'SABOTAGE', round: 0, my_player_id: 'p1', my_role: 'MAFIA' },
  ])('rejects inconsistent private state rather than displaying it', async (wire) => {
    const { api } = setup(jsonResponse(200, wire));
    await expect(api.getPrivateState('AB7K9Q', 'secret-token')).rejects.toMatchObject({ code: 'UNKNOWN' });
  });

  it('can authenticate a duplicate join without putting credentials in its body or URL', async () => {
    const { api, lastCall } = setup(jsonResponse(409, { error: { code: 'ALREADY_JOINED' } }));
    await expect(api.joinRoom('AB7K9Q', 'Alice', 'secret-token')).rejects.toMatchObject({ code: 'ALREADY_JOINED' });
    expect(lastCall().headers.Authorization).toBe('Bearer secret-token');
    expect(lastCall().init.body).toBe('{"display_name":"Alice"}');
    expect(lastCall().url).not.toContain('secret-token');
  });
});

describe('httpApi challenges', () => {
  const boardWire = {
    room_code: 'AB7K9Q',
    phase: 'CHALLENGE',
    round: 1,
    solved_count: 2,
    escape_target: 8,
    total_challenges: 10,
    deadline: '2026-11-19T18:30:00+00:00',
    seconds_remaining: 87,
    challenges: [{ challenge_id: 'CM01', type: 'CODING', prompt: 'Predict the output', status: 'OPEN', attempts_left: 3 }],
    winner: null,
  };

  it('getChallenges sends the token in the header and maps the board to camelCase', async () => {
    const { api, lastCall } = setup(jsonResponse(200, boardWire));
    const board = await api.getChallenges('AB7K9Q', 'secret-token');

    expect(lastCall().url).toBe('http://api.test/api/sessions/AB7K9Q/challenges');
    expect(lastCall().url).not.toContain('secret-token');
    expect(lastCall().init.method).toBe('GET');
    expect(lastCall().headers.Authorization).toBe('Bearer secret-token');
    expect(board).toEqual({
      roomCode: 'AB7K9Q',
      phase: 'CHALLENGE',
      round: 1,
      solvedCount: 2,
      escapeTarget: 8,
      totalChallenges: 10,
      deadline: '2026-11-19T18:30:00+00:00',
      secondsRemaining: 87,
      challenges: [{ id: 'CM01', type: 'CODING', prompt: 'Predict the output', status: 'OPEN', attemptsLeft: 3 }],
      clueHiddenUntil: null,
      winner: null,
    });
  });

  it('submitAnswer posts challenge_id and answer and maps the result', async () => {
    const { api, lastCall } = setup(
      jsonResponse(200, {
        challenge_id: 'CM01',
        correct: false,
        solved_count: 2,
        escape_target: 8,
        attempts_left: 2,
        penalty_seconds: 15,
        deadline: '2026-11-19T18:29:45+00:00',
        seconds_remaining: 72,
        phase: 'CHALLENGE',
        winner: null,
      }),
    );
    const result = await api.submitAnswer('AB7K9Q', 'secret-token', 'CM01', '11');

    expect(lastCall().url).toBe('http://api.test/api/sessions/AB7K9Q/answers');
    expect(lastCall().init.method).toBe('POST');
    expect(JSON.parse(lastCall().init.body as string)).toEqual({ challenge_id: 'CM01', answer: '11' });
    expect(lastCall().headers.Authorization).toBe('Bearer secret-token');
    expect(result).toEqual({
      challengeId: 'CM01',
      correct: false,
      solvedCount: 2,
      escapeTarget: 8,
      attemptsLeft: 2,
      penaltySeconds: 15,
      deadline: '2026-11-19T18:29:45+00:00',
      secondsRemaining: 72,
      phase: 'CHALLENGE',
      winner: null,
    });
  });

  it.each([
    [409, 'WRONG_PHASE'],
    [409, 'CHALLENGE_RESOLVED'],
    [409, 'TIME_EXPIRED'],
    [409, 'ATTEMPT_LIMIT'],
    [404, 'CHALLENGE_NOT_FOUND'],
    [403, 'PLAYER_ELIMINATED'],
    [422, 'INVALID_ANSWER'],
    [409, 'GAME_NOT_STARTED'],
  ])('maps a %i %s answer error', async (status, wireCode) => {
    const { api } = setup(jsonResponse(status, { error: { code: wireCode, message: 'x', details: {} } }));
    const err = await api.submitAnswer('AB7K9Q', 't', 'CM01', 'x').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ code: wireCode, status });
  });

  describe('round engine endpoints', () => {
    const snapshotWire = {
      room_code: 'AB7K9Q',
      state_version: 7,
      phase: 'VOTING',
      round: 3,
      final_round: 5,
      phase_started_at: '2026-11-30T18:00:00+00:00',
      phase_deadline: '2026-11-30T18:00:30+00:00',
      seconds_remaining: 30,
      server_time: '2026-11-30T18:00:00+00:00',
      solved_count: 4,
      escape_target: 8,
      me: { player_id: 'p1', display_name: 'Alice', is_host: true, is_active: true, role: 'HACKER' },
      players: [{ player_id: 'p1', display_name: 'Alice', is_host: true, is_active: true, connected: true }],
      voting: { votes_cast: 1, eligible_voters: 4, has_voted: true, my_vote: 'p2', can_eliminate: true, threshold: 3 },
      sabotage: null,
      effects: { time_reduced: false, clue_hidden_until: null },
      last_round: { round: 2, votes_cast: 4, eliminated_player_id: null, elimination_round: false },
      result: null,
    };

    it('getGame maps the synchronized snapshot', async () => {
      const { api, lastCall } = setup(jsonResponse(200, snapshotWire));
      const game = await api.getGame('AB7K9Q', 'secret-token');
      expect(lastCall().url).toBe('http://api.test/api/sessions/AB7K9Q/game');
      expect(lastCall().headers.Authorization).toBe('Bearer secret-token');
      expect(game).toMatchObject({
        stateVersion: 7,
        phase: 'VOTING',
        round: 3,
        me: { id: 'p1', role: 'HACKER', isActive: true },
        voting: { votesCast: 1, hasVoted: true, myVote: 'p2', threshold: 3 },
        lastRound: { round: 2, eliminatedPlayerId: null },
      });
    });

    it('getGame rejects a snapshot for another room instead of rendering it', async () => {
      const { api } = setup(jsonResponse(200, { ...snapshotWire, room_code: 'OTHER2' }));
      await expect(api.getGame('AB7K9Q', 'secret-token')).rejects.toMatchObject({ code: 'UNKNOWN' });
    });

    it('castVote and sabotage send the round the client is acting in', async () => {
      const vote = setup(jsonResponse(200, { accepted: true, round: 3, phase: 'VOTING', state_version: 8 }));
      expect(await vote.api.castVote('AB7K9Q', 't'.repeat(43), 3, 'p2')).toEqual({ round: 3, phase: 'VOTING', stateVersion: 8 });
      expect(vote.lastCall().url).toBe('http://api.test/api/sessions/AB7K9Q/votes');
      expect(JSON.parse(vote.lastCall().init.body as string)).toEqual({ round: 3, candidate_player_id: 'p2' });

      const sab = setup(jsonResponse(200, { accepted: true, round: 2, action: 'HIDE_CLUE', remaining_sabotages: 1, state_version: 4 }));
      expect(await sab.api.sabotage('AB7K9Q', 't', 2, 'HIDE_CLUE')).toMatchObject({ remainingSabotages: 1 });
      expect(JSON.parse(sab.lastCall().init.body as string)).toEqual({ round: 2, action: 'HIDE_CLUE' });
    });

    it('maps STALE_STATE conflicts to a known error code', async () => {
      const { api } = setup(jsonResponse(409, { error: { code: 'STALE_STATE', message: 'x', details: {} } }));
      await expect(api.castVote('AB7K9Q', 't', 1, 'p2')).rejects.toMatchObject({ code: 'STALE_STATE', status: 409 });
    });

    it('submitAnswer includes the round only when given', async () => {
      const answer = {
        challenge_id: 'CM01', correct: true, solved_count: 1, escape_target: 8, attempts_left: 2,
        penalty_seconds: 0, deadline: null, seconds_remaining: 10, phase: 'CHALLENGE', winner: null,
      };
      const { api, lastCall } = setup(jsonResponse(200, answer));
      await api.submitAnswer('AB7K9Q', 't', 'CM01', '12', 2);
      expect(JSON.parse(lastCall().init.body as string)).toEqual({ challenge_id: 'CM01', answer: '12', round: 2 });
    });
  });
});
