/**
 * Challenge screen types (Gabriella). Same idea as Priyanshi's api/types.ts:
 * the backend sends snake_case, the UI works with camelCase.
 *
 * Answer keys never reach the browser: the backend has no field for them.
 */

export type ChallengeStatus = 'OPEN' | 'SOLVED' | 'CLOSED';
export type Phase = 'WAITING' | 'SABOTAGE' | 'CHALLENGE' | 'DISCUSSION' | 'VOTING' | 'ROUND_RESULTS' | 'GAME_OVER';

export interface ChallengeOption {
  id: string;
  text: string;
}

export interface ChallengeCard {
  challengeId: string;
  type: 'CODING' | 'ESCAPE';
  label: string;
  title: string;
  category: string;
  prompt: string;
  background: string | null;
  code: string | null;
  answerType: 'NUMBER' | 'CHOICE' | 'TEXT';
  options: ChallengeOption[] | null;
  hint: string | null;
  hintHidden: boolean;
  status: ChallengeStatus;
  /** What THIS player can still use on it (0 or 1). */
  attemptsLeft: number;
  /** The team's shared tries left. */
  triesLeft: number;
  youTried: boolean;
  /** Only sent once the challenge is SOLVED or CLOSED. */
  explanation: string | null;
  /** Only sent once the challenge is SOLVED or CLOSED: the option letter, or the number. */
  correctAnswer: string | null;
}

export interface Board {
  roomCode: string;
  phase: Phase;
  round: number;
  solvedCount: number;
  escapeTarget: number;
  totalChallenges: number;
  deadline: string | null;
  /** Seconds left when the server answered. The screen counts down from here. */
  secondsRemaining: number;
  winner: 'NON_MAFIA' | 'MAFIA' | null;
  clueHiddenUntil: string | null;
  challenges: ChallengeCard[];
}

export interface AnswerResult {
  challengeId: string;
  correct: boolean;
  alreadySolved: boolean;
  solvedCount: number;
  escapeTarget: number;
  attemptsLeft: number;
  triesLeft: number;
  penaltySeconds: number;
  deadline: string | null;
  secondsRemaining: number;
  phase: Phase;
  winner: 'NON_MAFIA' | 'MAFIA' | null;
}

export interface ChallengeApi {
  getBoard(code: string, token: string): Promise<Board>;
  /** `round` = the round this screen shows; if the game already moved on, the server answers STALE_STATE. */
  submitAnswer(code: string, token: string, challengeId: string, answer: string, round?: number): Promise<AnswerResult>;
}
