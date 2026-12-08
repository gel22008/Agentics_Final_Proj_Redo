import { createContext, useCallback, useContext, useMemo, useState } from 'react';
import type { ReactNode } from 'react';

/**
 * This tab's seat in a room. Kept in sessionStorage so that:
 * - each browser tab is a separate player (4 tabs = 4 players), and
 * - refreshing the tab keeps the seat instead of registering again.
 *
 * playerToken is a private credential: never log it or put it in a URL.
 * Storage policy is pending team approval (SPECIFICATION.md).
 */
export interface Seat {
  roomCode: string;
  playerId: string;
  playerName: string;
  playerToken: string;
}

interface SessionValue {
  seat: Seat | null;
  setSeat: (seat: Seat) => void;
  clearSeat: (options?: { keepRecent?: boolean }) => void;
  /**
   * Seats this browser held recently (newest first), kept in localStorage so a
   * player whose tab closed or crashed can reconnect to the same seat. Choosing
   * one is an explicit user action; nothing rejoins automatically.
   */
  recentSeats: Seat[];
  forgetRecent: (playerId: string) => void;
}

const STORAGE_KEY = 'codemafia.seat';
const RECENT_KEY = 'codemafia.recentSeats';
const MAX_RECENT = 4;

function isSeat(value: unknown): value is Seat {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return ['roomCode', 'playerId', 'playerName', 'playerToken'].every((k) => typeof v[k] === 'string');
}

// sessionStorage can throw (privacy mode, blocked storage); the app still works without persistence.
function readSeat(): Seat | null {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    return isSeat(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function writeSeat(seat: Seat | null): void {
  try {
    if (seat) window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(seat));
    else window.sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore: seat lives in memory only for this page load.
  }
}

function readRecent(): Seat[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter(isSeat).slice(0, MAX_RECENT) : [];
  } catch {
    return [];
  }
}

function writeRecent(seats: Seat[]): void {
  try {
    if (seats.length) window.localStorage.setItem(RECENT_KEY, JSON.stringify(seats.slice(0, MAX_RECENT)));
    else window.localStorage.removeItem(RECENT_KEY);
  } catch {
    // Blocked storage: reconnect-after-close is unavailable, everything else still works.
  }
}

const SessionContext = createContext<SessionValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [seat, setSeatState] = useState<Seat | null>(readSeat);
  const [recentSeats, setRecent] = useState<Seat[]>(readRecent);

  const updateRecent = useCallback((change: (seats: Seat[]) => Seat[]) => {
    const next = change(readRecent()).slice(0, MAX_RECENT);
    writeRecent(next);
    setRecent(next);
  }, []);

  const setSeat = useCallback(
    (next: Seat) => {
      writeSeat(next);
      setSeatState(next);
      updateRecent((seats) => [next, ...seats.filter((s) => s.playerId !== next.playerId)]);
    },
    [updateRecent],
  );

  const clearSeat = useCallback((options?: { keepRecent?: boolean }) => {
    const current = seat;
    writeSeat(null);
    setSeatState(null);
    if (current) {
      updateRecent((seats) => {
        const others = seats.filter((s) => s.playerId !== current.playerId);
        return options?.keepRecent ? [current, ...others] : others;
      });
    }
  }, [seat, updateRecent]);

  const forgetRecent = useCallback(
    (playerId: string) => updateRecent((seats) => seats.filter((s) => s.playerId !== playerId)),
    [updateRecent],
  );

  const value = useMemo(
    () => ({ seat, setSeat, clearSeat, recentSeats, forgetRecent }),
    [seat, setSeat, clearSeat, recentSeats, forgetRecent],
  );
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error('useSession must be used inside <SessionProvider>');
  return value;
}
