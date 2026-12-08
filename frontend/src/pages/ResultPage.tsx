import { useEffect, useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import { useApi } from '../api/ApiProvider';
import { toApiError } from '../api/errors';
import type { ApiError } from '../api/errors';
import type { GameSnapshot, MatchResults, WinReason } from '../api/types';
import { Button } from '../components/Button';
import { ErrorState } from '../components/ErrorState';
import { LoadingState } from '../components/Spinner';
import { normalizeCode } from '../lib/validation';
import { useSession } from '../session/SessionProvider';
import { ROLE_NAMES } from './GamePage';

const REASONS: Record<WinReason, string> = {
  ESCAPED: 'The team solved 8 challenges and escaped the system.',
  MAFIA_ELIMINATED: 'The team voted out the Mafia.',
  MAFIA_PARITY: 'Only one non-Mafia player was left standing.',
  ROUND_LIMIT: 'Five rounds ended before the team could escape.',
};

const HEADINGS: Record<WinReason, string> = {
  ESCAPED: 'The team escaped!',
  MAFIA_ELIMINATED: 'The team voted out the Mafia!',
  MAFIA_PARITY: 'The Mafia wins',
  ROUND_LIMIT: 'The Mafia wins',
};

/** Final results from the server. Roles are revealed only after GAME_OVER. */
export function ResultPage() {
  const api = useApi();
  const navigate = useNavigate();
  const { seat, clearSeat } = useSession();
  const code = normalizeCode(useParams().code ?? '');
  const mySeat = seat?.roomCode === code ? seat : null;
  const [data, setData] = useState<{ forSeat: typeof mySeat; results: MatchResults; game: GameSnapshot } | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!mySeat) return;
    let cancelled = false;
    setError(null);
    // The game snapshot supplies display names; results supply roles and the outcome.
    Promise.all([api.getResults(code, mySeat.playerToken), api.getGame(code, mySeat.playerToken)])
      .then(([results, game]) => {
        if (!cancelled) setData({ forSeat: mySeat, results, game });
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(toApiError(err));
      });
    return () => {
      cancelled = true;
    };
  }, [api, code, mySeat, attempt]);

  if (!mySeat) return <Navigate to={`/?code=${encodeURIComponent(code)}`} replace />;
  if (error?.code === 'GAME_NOT_OVER') return <Navigate to={`/room/${code}/play`} replace />;
  if (error) {
    return (
      <ErrorState
        title="Can’t load the results"
        message={error.message}
        actionLabel={error.isTerminal ? 'Back to home' : 'Try again'}
        onAction={error.isTerminal ? () => navigate('/') : () => setAttempt((n) => n + 1)}
      />
    );
  }
  if (!data || data.forSeat !== mySeat) return <LoadingState label="Loading results…" />;

  const { results, game } = data;
  const town = results.winner === 'NON_MAFIA';
  const nameOf = (id: string) => game.players.find((p) => p.id === id)?.name ?? 'Player';
  const iWon = (game.me.role === 'MAFIA') !== town;
  // A game-ending vote (e.g. in round 5) goes straight to GAME_OVER with no round results screen,
  // so say here who the final vote eliminated.
  const finalVote = game.lastRound?.round === results.finalRound ? game.lastRound : null;
  const isOut = (id: string) => game.players.find((p) => p.id === id)?.isActive === false;

  return (
    <section className="results" aria-labelledby="results-heading">
      <p className="role-reveal__eyebrow">Room {code} · Game over</p>
      <h1 id="results-heading" data-testid="winner">
        {HEADINGS[results.reason]}
      </h1>
      <p className="results__reason">{REASONS[results.reason]}</p>
      {finalVote?.eliminatedPlayerId && (
        <p>
          Final vote (round {finalVote.round}): {nameOf(finalVote.eliminatedPlayerId)} was voted out.
        </p>
      )}
      <p className="results__you">{iWon ? 'Your side won.' : 'Your side lost this time.'}</p>
      <dl className="results__stats">
        <div>
          <dt>Challenges solved</dt>
          <dd>{results.solvedCount} / 10</dd>
        </div>
        <div>
          <dt>Final round</dt>
          <dd>{results.finalRound} / 5</dd>
        </div>
      </dl>
      <h2>Roles and final scores</h2>
      <ul className="slots">
        {results.players.map((p) => (
          <li key={p.id} className="slot slot--filled" data-testid="result-player">
            <span className="slot__name">{nameOf(p.id)}</span>
            <span className="slot__tags">
              <span className={`tag${p.role === 'MAFIA' ? ' tag--mafia' : ''}`}>{ROLE_NAMES[p.role]}</span>
              <span>{p.score} points</span>
              {p.id === game.me.id && <span className="tag tag--you">You</span>}
              {isOut(p.id) && <span className="tag tag--out">Out</span>}
            </span>
          </li>
        ))}
      </ul>
      <Button
        variant="ghost"
        onClick={() => {
          clearSeat({ keepRecent: true });
          navigate('/');
        }}
      >
        Play again
      </Button>
    </section>
  );
}
