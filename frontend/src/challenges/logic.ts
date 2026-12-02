import type { Board, ChallengeCard } from './types';

/**
 * Seconds left on the round, counted down locally from the server's last answer.
 * Uses the server's "seconds_remaining" (not its clock), so a wrong computer clock can't matter.
 */
export function secondsLeft(board: Board, fetchedAtMs: number, nowMs: number): number {
  if (board.phase !== 'CHALLENGE') return 0;
  const elapsed = Math.max(0, nowMs - fetchedAtMs) / 1000;
  return Math.max(0, Math.ceil(board.secondsRemaining - elapsed));
}

/** "1:05" */
export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Every line of the code, blank lines included, so line numbers match the question (C1). */
export function codeLines(code: string): string[] {
  return code.replace(/\r\n/g, '\n').split('\n');
}

export type AnswerBlock = 'solved' | 'no-tries' | 'time-up' | 'not-open' | 'you-tried' | 'cannot-answer';

/**
 * Whether this player gets an answer box for this card, and if not, why.
 * The box is removed (not just disabled) whenever the server would refuse the answer.
 * This is only for clarity: the server checks everything again on every answer.
 */
export function answerBlock(card: ChallengeCard, board: Board, left: number): AnswerBlock | null {
  if (card.status === 'SOLVED') return 'solved';
  if (board.phase !== 'CHALLENGE') return 'not-open';
  if (card.status === 'CLOSED') return card.triesLeft === 0 ? 'no-tries' : 'time-up';
  if (left <= 0) return 'time-up';
  if (card.triesLeft === 0) return 'no-tries';
  if (card.attemptsLeft === 0) return card.youTried ? 'you-tried' : 'cannot-answer';
  return null;
}

export const BLOCK_MESSAGES: Record<AnswerBlock, string> = {
  solved: 'Solved! It counts toward your escape.',
  'no-tries': 'Your team used all its tries on this one.',
  'time-up': 'Time’s up for this round.',
  'not-open': 'This challenge isn’t open right now.',
  'you-tried': 'You used your try. A teammate has to answer this one.',
  'cannot-answer': 'You can’t answer this challenge.',
};

/** "2 team tries left" */
export function triesLabel(card: ChallengeCard): string {
  return `${card.triesLeft} team ${card.triesLeft === 1 ? 'try' : 'tries'} left`;
}
