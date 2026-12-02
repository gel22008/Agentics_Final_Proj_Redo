import { useEffect, useRef, useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import { Banner } from '../components/Banner';
import { ErrorState } from '../components/ErrorState';
import { LoadingState } from '../components/Spinner';
import { ChallengeCardView } from '../challenges/ChallengeCardView';
import { formatClock, secondsLeft } from '../challenges/logic';
import { useChallengeBoard, useNow } from '../challenges/useChallengeBoard';
import { normalizeCode } from '../lib/validation';
import { useSession } from '../session/SessionProvider';

/** True for a moment whenever the shared deadline moves earlier (a wrong answer, by anyone). */
function usePenaltyFlash(deadline: string | null): boolean {
  const previous = useRef<string | null>(null);
  const [flash, setFlash] = useState(false);
  useEffect(() => {
    const before = previous.current;
    previous.current = deadline;
    if (before && deadline && Date.parse(deadline) < Date.parse(before) - 500) {
      setFlash(true);
      const id = setTimeout(() => setFlash(false), 2500);
      return () => clearTimeout(id);
    }
    return undefined;
  }, [deadline]);
  return flash;
}

export function ChallengePage() {
  const navigate = useNavigate();
  const { seat, clearSeat } = useSession();
  const code = normalizeCode(useParams().code ?? '');
  const mySeat = seat?.roomCode === code ? seat : null;
  const { board, fetchedAt, error, loading, refresh } = useChallengeBoard(code, mySeat?.playerToken);
  const now = useNow();
  const flash = usePenaltyFlash(board?.deadline ?? null);

  if (!mySeat) return <Navigate to={`/?code=${encodeURIComponent(code)}`} replace />;
  if (loading) return <LoadingState label="Loading challenges…" />;

  const terminal = error?.isTerminal ?? false;
  if (!board || terminal) {
    return (
      <ErrorState
        title="Can’t open the challenges"
        message={error?.message ?? ''}
        actionLabel={terminal ? 'Back to home' : 'Try again'}
        onAction={
          terminal
            ? () => {
                clearSeat();
                navigate('/');
              }
            : refresh
        }
      />
    );
  }

  const left = secondsLeft(board, fetchedAt, now);
  const running = board.phase === 'CHALLENGE';
  // Both of this round's challenges solved: the server ended the round early.
  const roundComplete = running && board.challenges.length > 0 && board.challenges.every((c) => c.status === 'SOLVED');
  // Nothing left to answer (e.g. one solved, the other out of tries): the round still runs to the
  // end of the timer (team rule), so just say so instead of leaving players wondering.
  const nothingLeft =
    running && !roundComplete && left > 0 && board.challenges.length > 0 &&
    board.challenges.every((c) => c.status !== 'OPEN');
  const timerClass = ['timer', running && left > 0 && left < 15 ? 'timer--danger' : '', flash ? 'timer--penalty' : '']
    .filter(Boolean)
    .join(' ');

  return (
    <div className="challenges">
      {error && <Banner>Connection lost. Showing the last known board while we reconnect…</Banner>}

      {board.winner === 'NON_MAFIA' && (
        <p className="outcome outcome--escaped" role="status">
          You escaped! The team solved {board.solvedCount} challenges.
        </p>
      )}
      {board.winner === 'MAFIA' && (
        <p className="outcome outcome--mafia" role="status">
          The Mafia won this game.
        </p>
      )}

      <header className="challenges__header">
        <div>
          <h1>Round {board.round} challenges</h1>
          <p className="challenges__rules">
            Solve both before time runs out. A wrong answer costs the team 15 seconds, and each player gets one
            try per challenge.
          </p>
        </div>
        <div className="challenges__status">
          {roundComplete ? (
            <p className="round-complete" role="status">
              Round complete! Both solved. Waiting for the next phase…
            </p>
          ) : (
            <>
              <p className={timerClass} role="timer" aria-label="Time left">
                {running ? formatClock(left) : '–:––'}
                {flash && <span className="timer__penalty"> −15 s</span>}
              </p>
              {running && left === 0 && (
                <p className="timer__done" role="status">
                  Time’s up!
                </p>
              )}
            </>
          )}
        </div>
      </header>

      {nothingLeft && (
        <p className="challenges__waiting" role="status">
          Nothing left to answer this round. Waiting for the timer to finish…
        </p>
      )}

      <section className="progress" aria-label="Escape progress">
        <p aria-live="polite">
          <strong>{board.solvedCount}</strong> of {board.escapeTarget} solved to escape
        </p>
        <progress max={board.escapeTarget} value={Math.min(board.solvedCount, board.escapeTarget)} />
      </section>

      {board.challenges.length > 1 && (
        <nav className="challenges__jump" aria-label="This round’s challenges">
          This round: {board.challenges.length} challenges (scroll down for all of them). Jump to:{' '}
          {board.challenges.map((card, i) => (
            <span key={card.challengeId}>
              {i > 0 && ' · '}
              <a href={`#challenge-${card.label}`}>{card.type === 'CODING' ? 'Coding challenge' : 'Escape puzzle'}</a>
            </span>
          ))}
        </nav>
      )}

      {board.challenges.length === 0 ? (
        <p className="challenges__waiting">Waiting for this round’s challenge phase to open…</p>
      ) : (
        board.challenges.map((card) => (
          <ChallengeCardView
            key={card.challengeId}
            card={card}
            board={board}
            secondsLeft={left}
            roomCode={code}
            token={mySeat.playerToken}
            onAnswered={refresh}
          />
        ))
      )}
    </div>
  );
}
