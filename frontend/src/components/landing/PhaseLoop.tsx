import type { CSSProperties } from 'react';

// Descriptions follow SPECIFICATION.md §5; exact timings and penalties are still PROPOSED there.
export const PHASES = [
  { name: 'Sabotage', text: 'The Mafia may secretly strike: cut the clock or hide a clue.' },
  { name: 'Challenge', text: 'Race a coding exercise and an escape puzzle. Wrong answers cost time.' },
  { name: 'Discussion', text: 'Talk it out. Who slowed the team down?' },
  { name: 'Voting', text: 'Name a suspect. From round 3, a majority vote eliminates them.' },
  { name: 'Results', text: 'Votes are tallied and wins are checked. Then the next round begins.' },
];

/** The five phases of a round; a highlight travels around the loop. */
export function PhaseLoop() {
  return (
    <div className="phase-loop">
      <ol className="phase-loop__list">
        {PHASES.map((phase, i) => (
          <li key={phase.name} className="phase" style={{ '--i': i } as CSSProperties}>
            <span className="phase__step" aria-hidden="true">
              {String(i + 1).padStart(2, '0')}
            </span>
            <h3 className="phase__name">{phase.name}</h3>
            <p className="phase__text">{phase.text}</p>
          </li>
        ))}
      </ol>
      <p className="phase-loop__repeat">
        <span aria-hidden="true">↻ </span>Repeat for up to 5 rounds, unless someone wins first.
      </p>
    </div>
  );
}
