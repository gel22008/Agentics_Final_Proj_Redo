import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApi } from '../api/ApiProvider';
import { toApiError } from '../api/errors';
import type { MatchResults } from '../api/types';
import { Button } from '../components/Button';
import { LoadingState } from '../components/Spinner';
import { useSession } from '../session/SessionProvider';
import type { Seat } from '../session/SessionProvider';

interface HistoryEntry {
  seat: Seat;
  result: MatchResults;
}

export function MatchHistoryPage() {
  const api = useApi();
  const navigate = useNavigate();
  const { seat, recentSeats, setSeat, forgetRecent } = useSession();
  const [entries, setEntries] = useState<HistoryEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    const seats = seat ? [seat, ...recentSeats.filter((s) => s.playerId !== seat.playerId)] : recentSeats;
    const rooms = new Map<string, HistoryEntry>();
    setLoading(true);
    setFailed(false);
    // Read with each room's own saved credential. History has no public room lookup.
    Promise.allSettled(seats.map(async (saved) => ({
      seat: saved,
      result: await api.getResults(saved.roomCode, saved.playerToken),
    }))).then((responses) => {
      if (!active) return;
      let retryNeeded = false;
      for (const response of responses) {
        if (response.status === 'fulfilled') {
          const entry = response.value;
          if (!rooms.has(entry.seat.roomCode)) rooms.set(entry.seat.roomCode, entry);
        } else if (!['GAME_NOT_OVER', 'ROOM_NOT_FOUND', 'UNAUTHORIZED', 'NOT_ROOM_MEMBER', 'ROOM_EXPIRED']
          .includes(toApiError(response.reason).code)) {
          retryNeeded = true;
        }
      }
      setEntries([...rooms.values()].sort((a, b) => b.result.completedAt.localeCompare(a.result.completedAt)));
      setFailed(retryNeeded);
      setLoading(false);
    });
    return () => { active = false; };
  }, [api, seat, recentSeats, attempt]);

  return (
    <section className="results" aria-labelledby="history-heading">
      <h1 id="history-heading">Match history</h1>
      <p>Completed matches for seats saved on this browser.</p>
      {loading ? <LoadingState label="Checking saved matches…" /> : (
        <>
          {failed && (
            <div>
              <p role="alert">Some matches could not be loaded.</p>
              <Button onClick={() => setAttempt((n) => n + 1)}>Try again</Button>
            </div>
          )}
          {!entries.length && !failed && <p>No completed matches found.</p>}
          {entries.length > 0 && (
            <ul className="slots">
              {entries.map(({ seat: saved, result }) => (
                <li className="slot slot--filled history-match" key={saved.roomCode}>
                  <div>
                    <strong>Room {saved.roomCode}</strong>
                    <p>{result.winner === 'MAFIA' ? 'Mafia won' : 'Non-Mafia won'} · Round {result.finalRound} · {result.solvedCount}/10 solved</p>
                    <time dateTime={result.completedAt}>{new Date(result.completedAt).toLocaleString()}</time>
                  </div>
                  <Button onClick={() => { setSeat(saved); navigate(`/room/${encodeURIComponent(saved.roomCode)}/result`); }}>
                    View results for {saved.roomCode}
                  </Button>
                  {saved.playerId !== seat?.playerId && (
                    <Button variant="ghost" onClick={() => forgetRecent(saved.playerId)}>
                      Forget {saved.roomCode}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
