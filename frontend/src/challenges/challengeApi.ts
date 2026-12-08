import { ChallengeError, toChallengeError } from './errors';
import type { AnswerResult, Board, ChallengeApi, ChallengeCard, Phase } from './types';

/*
 * Fetch client for the challenge routes (same paths as the team's API):
 *   GET  /api/sessions/{code}/challenges
 *   POST /api/sessions/{code}/answers   { challenge_id, answer }
 * The token travels only in the Authorization header and is never logged.
 */

interface CardWire {
  challenge_id: string;
  type: 'CODING' | 'ESCAPE';
  label: string;
  title: string;
  category: string;
  prompt: string;
  background: string | null;
  code: string | null;
  answer_type: 'NUMBER' | 'CHOICE' | 'TEXT';
  options: { id: string; text: string }[] | null;
  hint: string | null;
  hint_hidden: boolean;
  status: 'OPEN' | 'SOLVED' | 'CLOSED';
  attempts_left: number;
  tries_left: number;
  you_tried: boolean;
  explanation: string | null;
  correct_answer: string | null;
}

interface BoardWire {
  room_code: string;
  phase: Phase;
  round: number;
  solved_count: number;
  escape_target: number;
  total_challenges: number;
  deadline: string | null;
  seconds_remaining: number;
  winner: 'NON_MAFIA' | 'MAFIA' | null;
  clue_hidden_until: string | null;
  challenges: CardWire[];
}

interface AnswerWire {
  challenge_id: string;
  correct: boolean;
  already_solved: boolean;
  solved_count: number;
  escape_target: number;
  attempts_left: number;
  tries_left: number;
  penalty_seconds: number;
  deadline: string | null;
  seconds_remaining: number;
  phase: Phase;
  winner: 'NON_MAFIA' | 'MAFIA' | null;
}

function toCard(w: CardWire): ChallengeCard {
  return {
    challengeId: w.challenge_id,
    type: w.type,
    label: w.label,
    title: w.title,
    category: w.category,
    prompt: w.prompt,
    background: w.background,
    code: w.code,
    answerType: w.answer_type,
    options: w.options ? w.options.map((o) => ({ id: o.id, text: o.text })) : null,
    hint: w.hint,
    hintHidden: w.hint_hidden,
    status: w.status,
    attemptsLeft: w.attempts_left,
    triesLeft: w.tries_left,
    youTried: w.you_tried,
    explanation: w.explanation,
    correctAnswer: w.correct_answer ?? null,
  };
}

export function toBoard(w: BoardWire): Board {
  return {
    roomCode: w.room_code,
    phase: w.phase,
    round: w.round,
    solvedCount: w.solved_count,
    escapeTarget: w.escape_target,
    totalChallenges: w.total_challenges,
    deadline: w.deadline,
    secondsRemaining: w.seconds_remaining,
    winner: w.winner,
    clueHiddenUntil: w.clue_hidden_until,
    challenges: w.challenges.map(toCard),
  };
}

function toAnswerResult(w: AnswerWire): AnswerResult {
  return {
    challengeId: w.challenge_id,
    correct: w.correct,
    alreadySolved: w.already_solved,
    solvedCount: w.solved_count,
    escapeTarget: w.escape_target,
    attemptsLeft: w.attempts_left,
    triesLeft: w.tries_left,
    penaltySeconds: w.penalty_seconds,
    deadline: w.deadline,
    secondsRemaining: w.seconds_remaining,
    phase: w.phase,
    winner: w.winner,
  };
}

export function createHttpChallengeApi(baseUrl: string, fetchImpl: typeof fetch = fetch): ChallengeApi {
  const root = `${baseUrl.replace(/\/+$/, '')}/api/sessions`;

  async function request<T>(path: string, token: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { Accept: 'application/json', Authorization: `Bearer ${token}` };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    let res: Response;
    try {
      res = await fetchImpl(`${root}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: 'no-store',
      });
    } catch (err) {
      throw toChallengeError(err);
    }
    const data: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      const error = (data as { error?: { code?: unknown; message?: unknown } } | null)?.error;
      const code = typeof error?.code === 'string' ? error.code : 'UNKNOWN';
      const message = typeof error?.message === 'string' ? error.message : undefined;
      throw new ChallengeError(code, res.status, message);
    }
    if (data === null) throw new ChallengeError('UNKNOWN', res.status);
    return data as T;
  }

  const seg = (code: string) => `/${encodeURIComponent(code)}`;

  return {
    async getBoard(code, token) {
      return toBoard(await request<BoardWire>(`${seg(code)}/challenges`, token));
    },
    async submitAnswer(code, token, challengeId, answer, round) {
      const body = round === undefined ? { challenge_id: challengeId, answer } : { challenge_id: challengeId, answer, round };
      return toAnswerResult(await request<AnswerWire>(`${seg(code)}/answers`, token, body));
    },
  };
}
