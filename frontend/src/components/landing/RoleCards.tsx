import { useState } from 'react';

interface Role {
  id: 'mafia' | 'detective' | 'hacker' | 'civilian';
  name: string;
  tag: string;
  tagline: string;
  mission: string;
}

// SPECIFICATION.md §3: Detective, Hacker and Civilian share the same abilities in the MVP.
const TEAM_MISSION = 'Same mission as the rest of the team: solve challenges, spot the saboteur, vote them out.';

const ROLES: Role[] = [
  {
    id: 'mafia',
    name: 'Mafia',
    tag: 'MAF',
    tagline: 'One of you is not who they seem.',
    mission: 'Secretly sabotage the escape (up to 3 times), blend in, and survive the vote.',
  },
  { id: 'detective', name: 'Detective', tag: 'DET', tagline: 'Reads the room.', mission: TEAM_MISSION },
  { id: 'hacker', name: 'Hacker', tag: 'HCK', tagline: 'Cracks the code.', mission: TEAM_MISSION },
  { id: 'civilian', name: 'Civilian', tag: 'CIV', tagline: 'Trusts no one.', mission: TEAM_MISSION },
];

/**
 * Role cards that flip to show their mission. Team cards also flip on hover;
 * the Mafia card stays classified until someone presses Reveal.
 */
export function RoleCards() {
  const [flipped, setFlipped] = useState<ReadonlySet<Role['id']>>(new Set());

  function toggle(id: Role['id']) {
    setFlipped((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <ul className="role-cards">
      {ROLES.map((role) => {
        const isFlipped = flipped.has(role.id);
        const isMafia = role.id === 'mafia';
        return (
          <li key={role.id} className={`role-card role-card--${role.id}`} data-flipped={isFlipped || undefined}>
            <div className="role-card__inner">
              <div className="role-card__face role-card__front" aria-hidden={isMafia && isFlipped ? true : undefined}>
                <span className="role-card__tag" aria-hidden="true">
                  {isMafia ? '???' : role.tag}
                </span>
                <h3 className="role-card__name">{isMafia ? 'Classified' : role.name}</h3>
                <p className="role-card__tagline">{role.tagline}</p>
              </div>
              {/* The Mafia's back face is hidden from screen readers until revealed, like it is visually. */}
              <div className="role-card__face role-card__back" aria-hidden={isMafia && !isFlipped ? true : undefined}>
                {isMafia ? <h3 className="role-card__name">Mafia</h3> : <p className="role-card__name">{role.name}</p>}
                <p className="role-card__mission">{role.mission}</p>
              </div>
            </div>
            <button
              type="button"
              className="role-card__toggle"
              aria-pressed={isFlipped}
              aria-label={isMafia ? (isFlipped ? 'Hide the Mafia card' : 'Reveal the hidden role') : `Flip the ${role.name} card`}
              onClick={() => toggle(role.id)}
            >
              {isMafia ? (isFlipped ? 'Hide' : 'Reveal') : isFlipped ? 'Flip back' : 'Flip'}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
