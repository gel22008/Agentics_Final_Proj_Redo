import type { GamePhase } from '../../api/types';

const STEPS: { phase: GamePhase; name: string }[] = [
  { phase: 'SABOTAGE', name: 'Sabotage' },
  { phase: 'CHALLENGE', name: 'Challenge' },
  { phase: 'DISCUSSION', name: 'Discussion' },
  { phase: 'VOTING', name: 'Voting' },
  { phase: 'ROUND_RESULTS', name: 'Results' },
];

/** All five phases of the round, with the server's current phase highlighted. */
export function PhaseTrack({ phase }: { phase: GamePhase }) {
  const current = STEPS.findIndex((s) => s.phase === phase);
  return (
    <ol className="phase-track" aria-label="Round progress">
      {STEPS.map((step, i) => {
        const state = i < current ? 'done' : i === current ? 'current' : 'next';
        return (
          <li
            key={step.phase}
            className={`phase-track__step phase-track__step--${state}`}
            aria-current={state === 'current' ? 'step' : undefined}
          >
            <span className="phase-track__num" aria-hidden="true">
              {String(i + 1).padStart(2, '0')}
            </span>
            <span className="phase-track__name">{step.name}</span>
          </li>
        );
      })}
    </ol>
  );
}
