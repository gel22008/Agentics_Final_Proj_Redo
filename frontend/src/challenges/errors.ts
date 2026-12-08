/** Player-facing messages for the challenge routes: what happened, and what to do next. */
export const CHALLENGE_MESSAGES: Record<string, string> = {
  TIME_EXPIRED: 'Time is up for this round. Your answer wasn’t saved.',
  WRONG_PHASE: 'Answers are only accepted during the challenge phase.',
  ATTEMPT_LIMIT: 'Your team has used all its tries on this challenge.',
  ALREADY_TRIED: 'You already used your try on this challenge. A teammate has to answer next.',
  CHALLENGE_RESOLVED: 'A teammate already solved this one.',
  INVALID_ANSWER: 'That answer isn’t in the right format. Nothing was used up; fix it and try again.',
  PLAYER_ELIMINATED: 'You’ve been eliminated, so you can watch but not answer.',
  CHALLENGE_NOT_FOUND: 'That challenge isn’t part of this round. Refresh the page.',
  GAME_NOT_STARTED: 'The game hasn’t started yet. Wait in the lobby.',
  STATE_CONFLICT: 'The game changed while you were answering. Try again.',
  STALE_STATE: 'The game moved on to a new round before your answer arrived. Showing the latest round.',
  UNAUTHORIZED: 'Your seat in this room is no longer valid. Join the room again with its code.',
  NOT_ROOM_MEMBER: 'You’re not a player in this room. Join it with the room code first.',
  ROOM_NOT_FOUND: 'We couldn’t find that room.',
  INVALID_ROOM_CODE: 'That room code isn’t valid.',
  INVALID_REQUEST: 'That answer couldn’t be sent. Check it and try again.',
  PERSISTENCE_ERROR: 'The server couldn’t save that. Wait a moment and try again.',
  INTERNAL_ERROR: 'Something went wrong on our side. Wait a moment and try again.',
  NETWORK_ERROR: 'Can’t reach the game server. Check your connection and try again.',
  UNKNOWN: 'Something unexpected happened. Try again.',
};

/** Polling stops after these: retrying the same room won't help. */
const TERMINAL = new Set(['UNAUTHORIZED', 'NOT_ROOM_MEMBER', 'ROOM_NOT_FOUND', 'INVALID_ROOM_CODE']);

export class ChallengeError extends Error {
  readonly code: string;
  readonly status: number | undefined;

  /** `serverMessage` is used only for INVALID_ANSWER, where it says what format is expected. */
  constructor(code: string, status?: number, serverMessage?: string) {
    const known = code in CHALLENGE_MESSAGES ? code : 'UNKNOWN';
    super(known === 'INVALID_ANSWER' && serverMessage ? serverMessage : CHALLENGE_MESSAGES[known]);
    this.name = 'ChallengeError';
    this.code = known;
    this.status = status;
  }

  get isTerminal(): boolean {
    return TERMINAL.has(this.code);
  }
}

export function toChallengeError(err: unknown): ChallengeError {
  if (err instanceof ChallengeError) return err;
  // fetch() rejects with TypeError when the server is down or CORS blocks the request.
  if (err instanceof TypeError) return new ChallengeError('NETWORK_ERROR');
  return new ChallengeError('UNKNOWN');
}
