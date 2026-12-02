import type { AnswerResult, Board, ChallengeCard } from './types';

/** Test data only (not used by the app). */

export const C1_ID = '11111111-1111-5111-8111-111111111111';
export const E2_ID = '22222222-2222-5222-8222-222222222222';

export function makeCard(overrides: Partial<ChallengeCard> = {}): ChallengeCard {
  return {
    challengeId: C1_ID,
    type: 'CODING',
    label: 'C1',
    title: 'The 80/20 Split That Isn’t',
    category: 'DEBUGGING',
    prompt: 'Which line has the bug? Enter the line number.',
    background: null,
    code: 'from x import y\n\nX = 1',
    answerType: 'NUMBER',
    options: null,
    hint: 'test_size describes the test set.',
    hintHidden: false,
    status: 'OPEN',
    attemptsLeft: 1,
    triesLeft: 3,
    youTried: false,
    explanation: null,
    correctAnswer: null,
    ...overrides,
  };
}

export function makeChoiceCard(overrides: Partial<ChallengeCard> = {}): ChallengeCard {
  return makeCard({
    challengeId: E2_ID,
    type: 'ESCAPE',
    label: 'E2',
    title: 'The Locked Door',
    category: 'LOGIC',
    prompt: 'Which door is safe?',
    code: null,
    answerType: 'CHOICE',
    options: [
      { id: 'A', text: 'Red door' },
      { id: 'B', text: 'Blue door' },
      { id: 'C', text: 'Green door' },
      { id: 'D', text: 'No door' },
    ],
    triesLeft: 2,
    ...overrides,
  });
}

export function makeBoard(overrides: Partial<Board> = {}): Board {
  return {
    roomCode: 'ABC234',
    phase: 'CHALLENGE',
    round: 1,
    solvedCount: 0,
    escapeTarget: 8,
    totalChallenges: 10,
    deadline: '2026-12-02T20:02:00Z',
    secondsRemaining: 120,
    winner: null,
    clueHiddenUntil: null,
    challenges: [makeCard(), makeChoiceCard()],
    ...overrides,
  };
}

export function makeResult(overrides: Partial<AnswerResult> = {}): AnswerResult {
  return {
    challengeId: C1_ID,
    correct: true,
    alreadySolved: false,
    solvedCount: 1,
    escapeTarget: 8,
    attemptsLeft: 0,
    triesLeft: 0,
    penaltySeconds: 0,
    deadline: '2026-12-02T20:02:00Z',
    secondsRemaining: 100,
    phase: 'CHALLENGE',
    winner: null,
    ...overrides,
  };
}
