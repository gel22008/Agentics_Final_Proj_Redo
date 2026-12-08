import { describe, expect, it, vi } from 'vitest';
import { createHttpChallengeApi } from './challengeApi';
import { ChallengeError } from './errors';

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const BOARD_WIRE = {
  room_code: 'ABC234',
  phase: 'CHALLENGE',
  round: 1,
  solved_count: 0,
  escape_target: 8,
  total_challenges: 10,
  deadline: '2026-12-02T20:02:00Z',
  seconds_remaining: 120,
  winner: null,
  clue_hidden_until: null,
  challenges: [
    {
      challenge_id: 'id-1',
      type: 'ESCAPE',
      label: 'E2',
      title: 'Door',
      category: 'LOGIC',
      prompt: 'Pick',
      background: null,
      code: null,
      answer_type: 'CHOICE',
      options: [{ id: 'A', text: 'Red', secret: 'x' }],
      hint: 'h',
      hint_hidden: false,
      status: 'OPEN',
      attempts_left: 1,
      tries_left: 2,
      you_tried: false,
      explanation: null,
    },
  ],
};

describe('createHttpChallengeApi', () => {
  it('gets the board with the token in the header and converts it to camelCase', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(200, BOARD_WIRE));
    const api = createHttpChallengeApi('http://localhost:8000/', fetchImpl as unknown as typeof fetch);
    const board = await api.getBoard('ABC234', 'tok');

    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe('http://localhost:8000/api/sessions/ABC234/challenges');
    expect(init.method).toBe('GET');
    expect(init.headers.Authorization).toBe('Bearer tok');
    expect(String(url)).not.toContain('tok');
    expect(board.secondsRemaining).toBe(120);
    expect(board.challenges[0]).toMatchObject({ challengeId: 'id-1', answerType: 'CHOICE', triesLeft: 2 });
    // Only id + text are kept from options.
    expect(board.challenges[0]!.options).toEqual([{ id: 'A', text: 'Red' }]);
  });

  it('posts an answer with exactly challenge_id and answer', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse(200, {
        challenge_id: 'id-1',
        correct: false,
        already_solved: false,
        solved_count: 0,
        escape_target: 8,
        attempts_left: 0,
        tries_left: 1,
        penalty_seconds: 15,
        deadline: null,
        seconds_remaining: 90,
        phase: 'CHALLENGE',
        winner: null,
      }),
    );
    const api = createHttpChallengeApi('http://localhost:8000', fetchImpl as unknown as typeof fetch);
    const result = await api.submitAnswer('ABC234', 'tok', 'id-1', 'B');

    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe('http://localhost:8000/api/sessions/ABC234/answers');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ challenge_id: 'id-1', answer: 'B' });
    expect(result).toMatchObject({ correct: false, penaltySeconds: 15, triesLeft: 1 });
  });

  it('sends the round the screen shows, when given', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(409, { error: { code: 'STALE_STATE' } }));
    const api = createHttpChallengeApi('http://x', fetchImpl as unknown as typeof fetch);
    const err = await api.submitAnswer('ABC234', 'tok', 'id-1', 'B', 2).catch((e: unknown) => e);
    expect(JSON.parse(fetchImpl.mock.calls[0]![1].body)).toEqual({ challenge_id: 'id-1', answer: 'B', round: 2 });
    expect((err as ChallengeError).code).toBe('STALE_STATE');
  });

  it('turns server errors into friendly ChallengeErrors', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(jsonResponse(409, { error: { code: 'ATTEMPT_LIMIT', message: 'x', details: {} } }));
    const api = createHttpChallengeApi('http://x', fetchImpl as unknown as typeof fetch);
    const err = await api.submitAnswer('ABC234', 'tok', 'id-1', 'B').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ChallengeError);
    expect((err as ChallengeError).code).toBe('ATTEMPT_LIMIT');
    expect((err as ChallengeError).message).toMatch(/used all its tries/);
  });

  it('shows the server’s format message for INVALID_ANSWER', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse(422, { error: { code: 'INVALID_ANSWER', message: 'Answer must be a number, like 6.' } }),
    );
    const err = await createHttpChallengeApi('http://x', fetchImpl as unknown as typeof fetch)
      .submitAnswer('ABC234', 'tok', 'id-1', 'six')
      .catch((e: unknown) => e);
    expect((err as ChallengeError).message).toBe('Answer must be a number, like 6.');
  });

  it('maps a network failure and unknown codes', async () => {
    const down = createHttpChallengeApi(
      'http://x',
      vi.fn().mockRejectedValue(new TypeError('fetch failed')) as unknown as typeof fetch,
    );
    expect(((await down.getBoard('ABC234', 't').catch((e: unknown) => e)) as ChallengeError).code).toBe(
      'NETWORK_ERROR',
    );
    const odd = createHttpChallengeApi(
      'http://x',
      vi.fn().mockResolvedValue(jsonResponse(418, { error: { code: 'TEAPOT' } })) as unknown as typeof fetch,
    );
    expect(((await odd.getBoard('ABC234', 't').catch((e: unknown) => e)) as ChallengeError).code).toBe('UNKNOWN');
  });
});
