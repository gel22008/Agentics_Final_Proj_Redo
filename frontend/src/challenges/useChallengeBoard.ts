import { useCallback, useEffect, useState } from 'react';
import { useChallengeApi } from './ChallengeApiProvider';
import { toChallengeError } from './errors';
import type { ChallengeError } from './errors';
import type { Board } from './types';

export interface BoardState {
  board: Board | null;
  /** When `board` arrived (Date.now()), for the local countdown. */
  fetchedAt: number;
  error: ChallengeError | null;
  loading: boolean;
  /** Fetch again right away (after answering, or to retry after an error). */
  refresh: () => void;
}

/** How often to check: every second while answers are being given, otherwise every 2 seconds. */
export const CHALLENGE_POLL_MS = 1000;
export const IDLE_POLL_MS = 2000;

/**
 * Polls the board (same pattern as Priyanshi's useRoom):
 * requests never overlap, terminal errors stop polling, and so does GAME_OVER.
 * The board always comes from the server, so a page reload shows the same progress.
 */
export function useChallengeBoard(code: string, token: string | undefined): BoardState {
  const api = useChallengeApi();
  const [board, setBoard] = useState<Board | null>(null);
  const [fetchedAt, setFetchedAt] = useState(0);
  const [error, setError] = useState<ChallengeError | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let delay = IDLE_POLL_MS;

    const poll = async () => {
      try {
        const next = await api.getBoard(code, token);
        if (cancelled) return;
        setBoard(next);
        setFetchedAt(Date.now());
        setError(null);
        if (next.phase === 'GAME_OVER') return;
        delay = next.phase === 'CHALLENGE' ? CHALLENGE_POLL_MS : IDLE_POLL_MS;
      } catch (err) {
        if (cancelled) return;
        const e = toChallengeError(err);
        setError(e);
        if (e.isTerminal) return;
      }
      timer = setTimeout(() => void poll(), delay);
    };

    void poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [api, code, token, attempt]);

  const refresh = useCallback(() => setAttempt((n) => n + 1), []);

  return { board, fetchedAt, error, loading: Boolean(token) && !board && !error, refresh };
}

/** The current time, updated every `tickMs` (drives the countdown). */
export function useNow(tickMs = 250): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), tickMs);
    return () => clearInterval(id);
  }, [tickMs]);
  return now;
}
