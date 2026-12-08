import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import { useApi } from '../api/ApiProvider';
import type { GamePhase, GameSnapshot, Role, SabotageAction } from '../api/types';
import { Banner } from '../components/Banner';
import { Button } from '../components/Button';
import { ErrorState } from '../components/ErrorState';
import { LoadingState } from '../components/Spinner';
import { PhaseTrack } from '../components/game/PhaseTrack';
import { useGame } from '../hooks/useGame';
import { useMutation } from '../hooks/useMutation';
import { normalizeCode } from '../lib/validation';
import { useSession } from '../session/SessionProvider';
import { ChallengePage, formatClock, useCountdown } from './ChallengePage';

export const ROLE_NAMES: Record<Role, string> = {
  MAFIA: 'Mafia',
  DETECTIVE: 'Detective',
  HACKER: 'Hacker',
  CIVILIAN: 'Civilian',
};

const PHASE_NAMES: Record<GamePhase, string> = {
  WAITING: 'Waiting',
  SABOTAGE: 'Sabotage',
  CHALLENGE: 'Challenges',
  DISCUSSION: 'Discussion',
  VOTING: 'Voting',
  ROUND_RESULTS: 'Round results',
  GAME_OVER: 'Game over',
};

/**
 * The integrated in-game screen. Everything shown comes from the server's
 * synchronized snapshot; the browser never decides phases, timers, votes or winners.
 * Reloading or reopening this URL resumes exactly where the room is now.
 */
export function GamePage() {
  const navigate = useNavigate();
  const { seat, clearSeat } = useSession();
  const code = normalizeCode(useParams().code ?? '');
  const mySeat = seat?.roomCode === code ? seat : null;
  const { game, error, loading, stale, refresh, retry } = useGame(code, mySeat?.playerToken);

  const over = game?.phase === 'GAME_OVER';
  useEffect(() => {
    if (over) navigate(`/room/${code}/result`, { replace: true });
  }, [over, code, navigate]);

  if (!mySeat) return <Navigate to={`/?code=${encodeURIComponent(code)}`} replace />;
  if (error?.code === 'GAME_NOT_STARTED') return <Navigate to={`/room/${code}`} replace />;
  if (loading) return <LoadingState label="Joining the game…" />;
  const terminal = error?.isTerminal ?? false;
  if (!game || terminal) {
    return (
      <ErrorState
        title="Can’t load the game"
        message={error?.message ?? ''}
        actionLabel={terminal ? 'Back to home' : 'Try again'}
        onAction={
          terminal
            ? () => {
                clearSeat();
                navigate('/');
              }
            : retry
        }
      />
    );
  }
  if (over) return null;

  return (
    <div className="game">
      {stale && <Banner>Connection lost. Showing the last known game state while we reconnect…</Banner>}
      <GameHeader game={game} />
      <PhaseTrack phase={game.phase} />
      {!game.me.isActive && (
        <Banner>You were voted out. You can keep watching, but you can’t answer, vote or sabotage.</Banner>
      )}
      <PhasePanel key={`${game.phase}-${game.round}`} game={game} code={code} token={mySeat.playerToken} onChange={refresh} />
      <Roster game={game} />
    </div>
  );
}

function GameHeader({ game }: { game: GameSnapshot }) {
  const seconds = useCountdown(game.secondsRemaining, `${game.stateVersion}-${game.phaseDeadline}`);
  const [showRole, setShowRole] = useState(false);
  const pct = Math.min(100, (game.solvedCount / 10) * 100);
  return (
    <header className="game-header">
      <div className="game-header__top">
        <div>
          <p className="game-header__round">
            Round {game.round} of {game.finalRound}
          </p>
          <h1 className="game-header__phase" data-testid="game-phase">
            {PHASE_NAMES[game.phase]}
          </h1>
        </div>
        <p
          className={`challenge-timer${seconds != null && seconds <= 10 ? ' challenge-timer--warning' : ''}`}
          aria-label={seconds == null ? 'No timer' : `Time left ${formatClock(seconds)}`}
        >
          <span className="challenge-timer__label">Time left</span>
          <span className="challenge-timer__value" data-testid="game-timer">
            {seconds == null ? '—' : formatClock(seconds)}
          </span>
        </p>
      </div>
      <div className="game-header__meta">
        <p className="game-header__progress" aria-label={`${game.solvedCount} of 10 challenges solved, ${game.escapeTarget} to escape`}>
          <span className="escape-progress__track" aria-hidden="true">
            <span className="escape-progress__fill" style={{ width: `${pct}%` }} />
          </span>
          <span>
            {game.solvedCount}/10 solved · {game.escapeTarget} to escape
          </span>
        </p>
        <button
          type="button"
          className="role-chip"
          aria-pressed={showRole}
          onClick={() => setShowRole((v) => !v)}
          data-testid="role-chip"
        >
          {showRole ? `You are the ${ROLE_NAMES[game.me.role]}` : 'Show my role'}
        </button>
        {!game.me.isActive && <span className="tag tag--out">Eliminated · spectating</span>}
      </div>
    </header>
  );
}

interface PanelProps {
  game: GameSnapshot;
  code: string;
  token: string;
  onChange: () => void;
}

function PhasePanel(props: PanelProps) {
  switch (props.game.phase) {
    case 'SABOTAGE':
      return <SabotagePanel {...props} />;
    case 'CHALLENGE':
      return (
        <section className="phase-panel" aria-label="Challenges">
          {props.game.effects.timeReduced && <Banner>Sabotage! The Mafia cut 30 seconds from this round’s timer.</Banner>}
          <ChallengePage embedded onChange={props.onChange} />
        </section>
      );
    case 'DISCUSSION':
      return (
        <section className="phase-panel">
          <h2>Talk it over</h2>
          <p>
            Discuss on your voice or video call. Who slowed the team down? Who was too quiet? Voting opens when the
            timer ends.
          </p>
          <p className="field__hint">
            {props.game.round < 3
              ? `Round ${props.game.round} vote is a suspicion vote: nobody is eliminated.`
              : 'This round’s vote can eliminate a player.'}
          </p>
        </section>
      );
    case 'VOTING':
      return <VotingPanel {...props} />;
    case 'ROUND_RESULTS':
      return <RoundResultsPanel game={props.game} />;
    default:
      return null;
  }
}

function SabotagePanel({ game, code, token, onChange }: PanelProps) {
  const api = useApi();
  const act = useMutation((action: SabotageAction) => api.sabotage(code, token, game.round, action));
  const sabotage = game.sabotage;

  async function choose(action: SabotageAction) {
    const result = await act.run(action);
    // Success or a stale/phase error: either way, pull the newest server state.
    if (result.ok || !result.error.isTerminal) onChange();
  }

  return (
    <section className="phase-panel" aria-labelledby="sabotage-heading">
      <h2 id="sabotage-heading">Sabotage window</h2>
      {sabotage && game.me.isActive ? (
        <>
          <p>
            Choose one sabotage for this round, or do nothing to pass. You have {sabotage.remaining} left this game.
          </p>
          {sabotage.usedThisRound ? (
            <p role="status" className="challenge-feedback challenge-feedback--correct">
              Sabotage set: {sabotage.usedThisRound === 'HIDE_CLUE' ? 'escape clue hidden for 30s' : '30s removed from the timer'}.
            </p>
          ) : (
            <div className="sabotage-actions">
              <Button disabled={!sabotage.canAct || act.pending} onClick={() => void choose('REDUCE_TIME')}>
                Cut 30s from the timer
              </Button>
              <Button variant="secondary" disabled={!sabotage.canAct || act.pending} onClick={() => void choose('HIDE_CLUE')}>
                Hide the escape clue
              </Button>
            </div>
          )}
        </>
      ) : (
        <p>The Mafia may be sabotaging this round. Challenges open when the timer ends.</p>
      )}
      {act.error && (
        <p className="form-error" role="alert">
          {act.error.message}
        </p>
      )}
    </section>
  );
}

function VotingPanel({ game, code, token, onChange }: PanelProps) {
  const api = useApi();
  const [choice, setChoice] = useState<string>('');
  // Two steps: "Cast vote" asks for confirmation, because votes are final.
  const [confirming, setConfirming] = useState(false);
  const confirmation = useRef<HTMLDivElement>(null);
  const ballot = useRef<HTMLFieldSetElement>(null);
  const returnToBallot = useRef(false);
  useEffect(() => {
    if (confirming) confirmation.current?.focus();
    else if (returnToBallot.current) {
      returnToBallot.current = false;
      ballot.current?.querySelector<HTMLInputElement>('input:checked')?.focus();
    }
  }, [confirming]);
  const vote = useMutation((candidate: string) => api.castVote(code, token, game.round, candidate));
  const voting = game.voting;
  const candidates = game.players.filter((p) => p.isActive && p.id !== game.me.id);
  const nameOf = (id: string | null) => game.players.find((p) => p.id === id)?.name ?? 'someone';

  function submit(event: FormEvent) {
    event.preventDefault();
    if (choice) setConfirming(true);
  }

  async function confirm() {
    if (!choice || vote.pending) return;
    const result = await vote.run(choice);
    if (result.ok || !result.error.isTerminal) onChange();
  }

  return (
    <section className="phase-panel" aria-labelledby="vote-heading">
      <h2 id="vote-heading">Vote</h2>
      <p>
        {voting?.canEliminate
          ? `A player is eliminated only with ${voting.threshold} or more votes. Ties eliminate nobody.`
          : 'Suspicion vote: rounds 1 and 2 never eliminate anyone.'}
      </p>
      {voting && (
        <p className="field__hint" aria-live="polite">
          {voting.votesCast} of {voting.eligibleVoters} votes in
        </p>
      )}
      {!game.me.isActive ? (
        <p>You’ve been eliminated, so you can’t vote. Watch how the others decide.</p>
      ) : voting?.hasVoted ? (
        <p role="status" className="challenge-feedback challenge-feedback--correct">
          Vote locked in. You voted for {nameOf(voting.myVote)}. Votes are final.
        </p>
      ) : confirming ? (
        <div className="vote-confirm" ref={confirmation} tabIndex={-1} role="group" aria-labelledby="vote-confirm-prompt">
          <p id="vote-confirm-prompt">
            Vote for <strong>{nameOf(choice)}</strong>? You can’t change your vote this round.
          </p>
          <div className="sabotage-actions">
            <Button loading={vote.pending} loadingText="Voting…" onClick={() => void confirm()}>
              Confirm vote
            </Button>
            <Button variant="ghost" disabled={vote.pending} onClick={() => {
              returnToBallot.current = true;
              setConfirming(false);
            }}>
              Change
            </Button>
          </div>
        </div>
      ) : (
        <form onSubmit={submit} className="vote-form">
          <fieldset ref={ballot}>
            <legend className="visually-hidden">Choose a player</legend>
            {candidates.map((p) => (
              <label key={p.id} className="vote-option">
                <input
                  type="radio"
                  name="vote"
                  value={p.id}
                  checked={choice === p.id}
                  onChange={() => setChoice(p.id)}
                />
                <span>{p.name}</span>
              </label>
            ))}
          </fieldset>
          <Button type="submit" disabled={!choice}>
            Cast vote
          </Button>
        </form>
      )}
      {vote.error && (
        <p className="form-error" role="alert">
          {vote.error.message}
        </p>
      )}
    </section>
  );
}

/** Display only: the server decides eliminations (strict majority of all active players). */
function majorityOf(activeCount: number): number {
  return Math.floor(activeCount / 2) + 1;
}

/** Why nobody was eliminated, from public numbers only (never who voted for whom). */
function noEliminationReason(votesCast: number, active: number): string {
  if (votesCast === 0) return 'Nobody voted this round.';
  return `Nobody got the ${majorityOf(active)} of ${active} votes needed: the vote was split or too few players voted.`;
}

function RoundResultsPanel({ game }: { game: GameSnapshot }) {
  const outcome = game.lastRound;
  const eliminated = game.players.find((p) => p.id === outcome?.eliminatedPlayerId);
  // Nobody left the game this round, so today's active count is the count at the vote.
  const active = game.players.filter((p) => p.isActive).length;
  return (
    <section className="phase-panel" aria-labelledby="round-results-heading">
      <h2 id="round-results-heading">Round {outcome?.round ?? game.round} results</h2>
      <p role="status">
        {eliminated
          ? `${eliminated.name} was voted out.`
          : outcome?.eliminationRound
            ? 'Nobody reached a majority. Nobody was eliminated.'
            : 'Suspicion vote recorded. Nobody is eliminated in rounds 1 and 2.'}
      </p>
      {eliminated?.id === game.me.id && <p>That’s you. You can keep watching as a spectator.</p>}
      {!eliminated && outcome?.eliminationRound && (
        <p>{noEliminationReason(outcome.votesCast, active)}</p>
      )}
      <p className="field__hint">
        {outcome?.votesCast ?? 0} vote(s) cast · {game.solvedCount} of 10 challenges solved. The next round starts when
        the timer ends.
      </p>
    </section>
  );
}

function Roster({ game }: { game: GameSnapshot }) {
  return (
    <section aria-labelledby="roster-heading" className="roster">
      <h2 id="roster-heading" className="visually-hidden">
        Players
      </h2>
      <ul className="slots">
        {game.players.map((p) => (
          <li key={p.id} className={`slot slot--filled${p.isActive ? '' : ' slot--out'}`} data-testid="roster-player">
            <span className="slot__name">{p.name}</span>
            <span className="slot__tags">
              {p.isHost && <span className="tag tag--host">Host</span>}
              {p.id === game.me.id && <span className="tag tag--you">You</span>}
              {!p.isActive && <span className="tag tag--out">Out</span>}
              {p.isActive && !p.connected && <span className="tag tag--offline">Reconnecting…</span>}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
