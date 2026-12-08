/*
 * ============================================================================================
 *  GABRIELLA'S CHALLENGE SCREEN (redo).
 *
 *  The challenge screen, answer form, timer/penalty feedback and progress are Gabriella's
 *  assigned tasks (tracker CM-12-GA-2, CM-13-GA-1; proposal: "Develop coding challenge and
 *  escape-room interfaces"). This file replaces the team's ChallengePage.tsx, which was
 *  Gabriella's own original Week 2 screen.
 *
 *  Jiya's GamePage.tsx is copied UNCHANGED. Its challenge slot shows this screen with
 *  `<ChallengePage embedded onChange={...} />`, and it imports `formatClock` and `useCountdown`
 *  for its header timer, so this file keeps exactly those exports (the two helpers are copied
 *  word-for-word from the team's file).
 * ============================================================================================
 */
import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { Banner } from '../components/Banner';
import { ErrorState } from '../components/ErrorState';
import { LoadingState } from '../components/Spinner';
import { ChallengeCardView } from '../challenges/ChallengeCardView';
import { secondsLeft } from '../challenges/logic';
import { useChallengeBoard, useNow } from '../challenges/useChallengeBoard';
import { normalizeCode } from '../lib/validation';
import { useSession } from '../session/SessionProvider';
import '../styles/challenge.css';

/** Seconds -> "m:ss". (Same as the team's version; Jiya's GamePage imports it.) */
export function formatClock(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, '0')}`;
}

/** Counts down locally from the server's last `secondsRemaining`, resyncing on every poll.
 *  (Same as the team's version; Jiya's GamePage imports it for its header timer.) */
export function useCountdown(secondsRemaining: number | null | undefined, syncKey: unknown): number | null {
  const [left, setLeft] = useState<number | null>(secondsRemaining ?? null);

  useEffect(() => {
    setLeft(secondsRemaining ?? null);
    if (secondsRemaining == null || secondsRemaining <= 0) return;
    const timer = setInterval(() => {
      setLeft((s) => (s == null ? s : Math.max(0, s - 1)));
    }, 1000);
    return () => clearInterval(timer);
  }, [secondsRemaining, syncKey]);

  return left;
}

/** One line with the rules of the challenge phase (the redo's rules). */
export const CHALLENGE_INSTRUCTIONS =
  'Solve both before time runs out. Each player gets one try per challenge (the team shares 2 tries on multiple choice, 3 on numbers), and every wrong answer costs the whole team 15 seconds.';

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

interface ChallengePageProps {
  /** Shown inside Jiya's game screen, which already has the round, timer and progress. */
  embedded?: boolean;
  /** Called after every answer (and when the round moved on), so the game screen resyncs. */
  onChange?: () => void;
}

export function ChallengePage({ embedded = false, onChange }: ChallengePageProps = {}) {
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
  // Both of this round's challenges solved: the round ends early.
  const roundComplete = running && board.challenges.length > 0 && board.challenges.every((c) => c.status === 'SOLVED');
  // Nothing left to answer (e.g. one solved, the other out of tries): the round still runs to the
  // end of the timer (team rule), so just say so instead of leaving players wondering.
  const nothingLeft =
    running && !roundComplete && left > 0 && board.challenges.length > 0 &&
    board.challenges.every((c) => c.status !== 'OPEN');
  const timerClass = ['timer', running && left > 0 && left < 15 ? 'timer--danger' : '', flash ? 'timer--penalty' : '']
    .filter(Boolean)
    .join(' ');

  const afterAnswer = () => {
    refresh();
    onChange?.();
  };

  const cards =
    board.challenges.length === 0 ? (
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
          onAnswered={afterAnswer}
        />
      ))
    );

  const jumpLinks = board.challenges.length > 1 && (
    <nav className="challenges__jump" aria-label="This round’s challenges">
      This round: {board.challenges.length} challenges (scroll down for all of them). Jump to:{' '}
      {board.challenges.map((card, i) => (
        <span key={card.challengeId}>
          {i > 0 && ' · '}
          <a href={`#challenge-${card.label}`}>{card.type === 'CODING' ? 'Coding challenge' : 'Escape puzzle'}</a>
        </span>
      ))}
    </nav>
  );

  const notices = (
    <>
      {error && <Banner>Connection lost. Showing the last known board while we reconnect…</Banner>}
      {board.clueHiddenUntil && (
        <Banner>The Mafia sabotaged this round: the escape clue is hidden for a moment.</Banner>
      )}
      {nothingLeft && (
        <p className="challenges__waiting" role="status">
          Nothing left to answer this round. Waiting for the timer to finish…
        </p>
      )}
    </>
  );

  // Inside Jiya's game screen: her header already shows the round, the timer and progress.
  if (embedded) {
    return (
      <div className="challenges challenges--embedded">
        <p className="challenges__rules">{CHALLENGE_INSTRUCTIONS}</p>
        {flash && (
          <p className="penalty-notice" role="status">
            −15 s: a wrong answer cost the team time.
          </p>
        )}
        {roundComplete && (
          <p className="round-complete" role="status">
            Round complete! Both solved. Moving on…
          </p>
        )}
        {notices}
        {jumpLinks}
        {cards}
      </div>
    );
  }

  return (
    <div className="challenges">
      {board.winner === 'NON_MAFIA' && (
        <p className="outcome outcome--escaped" role="status">
          You escaped! The team solved {board.solvedCount} challenges.{' '}
          <Link to={`/room/${code}/result`}>See the results and everyone’s roles</Link>
        </p>
      )}
      {board.winner === 'MAFIA' && (
        <p className="outcome outcome--mafia" role="status">
          The Mafia won this game.{' '}
          <Link to={`/room/${code}/result`}>See the results and everyone’s roles</Link>
        </p>
      )}

      <header className="challenges__header">
        <div>
          <h1>Round {board.round} challenges</h1>
          <p className="challenges__rules">{CHALLENGE_INSTRUCTIONS}</p>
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

      {notices}

      <section className="progress" aria-label="Escape progress">
        <p aria-live="polite">
          <strong>{board.solvedCount}</strong> of {board.escapeTarget} solved to escape
        </p>
        <progress max={board.escapeTarget} value={Math.min(board.solvedCount, board.escapeTarget)} />
      </section>

      {jumpLinks}
      {cards}
    </div>
  );
}
