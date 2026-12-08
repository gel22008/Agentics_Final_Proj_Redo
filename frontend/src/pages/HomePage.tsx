import { useState } from 'react';
import type { CSSProperties, FormEvent, PointerEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useApi } from '../api/ApiProvider';
import type { JoinResult } from '../api/types';
import { Button } from '../components/Button';
import { ExitDoor } from '../components/ExitDoor';
import { PhaseLoop } from '../components/landing/PhaseLoop';
import { RoleCards } from '../components/landing/RoleCards';
import { WinConditions } from '../components/landing/WinConditions';
import { TextField } from '../components/TextField';
import { useMutation } from '../hooks/useMutation';
import { usePrefersReducedMotion } from '../hooks/usePrefersReducedMotion';
import { normalizeCode, normalizeName, validateCode, validateName } from '../lib/validation';
import { useSession } from '../session/SessionProvider';

export function HomePage() {
  const api = useApi();
  const { seat, setSeat, recentSeats, forgetRecent } = useSession();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const [name, setName] = useState('');
  const [code, setCode] = useState(() => normalizeCode(searchParams.get('code') ?? ''));
  const [nameError, setNameError] = useState<string | null>(null);
  const [codeError, setCodeError] = useState<string | null>(null);

  const create = useMutation((playerName: string) => api.createRoom(playerName));
  const join = useMutation((roomCode: string, playerName: string) => api.joinRoom(roomCode, playerName));
  const pending = create.pending || join.pending;
  const reducedMotion = usePrefersReducedMotion();

  /** Subtle hex parallax: mouse only, never with reduced motion. Writes CSS vars, no re-render. */
  function handleHeroPointer(event: PointerEvent<HTMLElement>) {
    if (reducedMotion || event.pointerType !== 'mouse') return;
    const box = event.currentTarget.getBoundingClientRect();
    event.currentTarget.style.setProperty('--px', ((event.clientX - box.left) / box.width - 0.5).toFixed(3));
    event.currentTarget.style.setProperty('--py', ((event.clientY - box.top) / box.height - 0.5).toFixed(3));
  }

  function enterRoom(result: JoinResult, playerName: string) {
    setSeat({
      roomCode: result.roomCode,
      playerId: result.playerId,
      playerName,
      playerToken: result.playerToken,
    });
    navigate(`/room/${result.roomCode}`);
  }

  function checkName(): string | null {
    const playerName = normalizeName(name);
    const error = validateName(playerName);
    setNameError(error);
    return error ? null : playerName;
  }

  async function handleCreate(event: FormEvent) {
    event.preventDefault();
    join.reset();
    const playerName = checkName();
    if (!playerName) return;
    const result = await create.run(playerName);
    if (result.ok) enterRoom(result.data, playerName);
  }

  async function handleJoin(event: FormEvent) {
    event.preventDefault();
    create.reset();
    // This tab already has a seat in that room: resume it instead of registering again.
    if (seat?.roomCode === code) {
      navigate(`/room/${code}`);
      return;
    }
    const playerName = checkName();
    const roomCodeError = validateCode(code);
    setCodeError(roomCodeError);
    if (!playerName || roomCodeError) return;
    const result = await join.run(code, playerName);
    if (result.ok) enterRoom(result.data, playerName);
  }

  return (
    <div className="landing">
      <section className="hero" onPointerMove={handleHeroPointer} aria-labelledby="hero-title">
        <div className="hero__intro">
          <ExitDoor state={pending ? 'open' : 'closed'} className="hero__door" />
          <div className="hero__headline">
            <p className="eyebrow">4-player social deduction{'\u00a0'}· coding puzzles</p>
            {/* Full text is in the DOM from the first render; the typing effect is CSS clipping only. */}
            <h1 id="hero-title" className="hero__title">
              <span className="type-line" style={{ '--n': 6, '--d': '150ms' } as CSSProperties}>
                Escape
              </span>{' '}
              <span className="type-line type-line--last" style={{ '--n': 10, '--d': '650ms' } as CSSProperties}>
                the System
              </span>
            </h1>
          </div>
        </div>
        <p className="hero__pitch">
          Four players solve coding puzzles to escape, while one of them is secretly the <strong>Mafia</strong>.
        </p>

        {/* Jiya's resume and reconnect (Week 13), unchanged. */}
        {seat && (
          <div className="banner">
            <p>Already playing as {seat.playerName} in room {seat.roomCode}?</p>
            <Button variant="ghost" onClick={() => navigate(`/room/${seat.roomCode}`)}>
              Resume my room
            </Button>
          </div>
        )}

        {recentSeats.filter((r) => r.playerId !== seat?.playerId).length > 0 && (
          <section className="card rejoin" aria-labelledby="rejoin-heading">
            <h2 id="rejoin-heading">Reconnect to a game</h2>
            <p className="card__text">Closed a tab by accident? Pick your seat to continue where the room is now.</p>
            <ul className="rejoin__list">
              {recentSeats
                .filter((r) => r.playerId !== seat?.playerId)
                .map((r) => (
                  <li key={r.playerId} className="rejoin__item">
                    <span>
                      {r.playerName} · room {r.roomCode}
                    </span>
                    <span className="rejoin__buttons">
                      <Button
                        variant="ghost"
                        onClick={() => {
                          setSeat(r);
                          navigate(`/room/${r.roomCode}`);
                        }}
                      >
                        Rejoin as {r.playerName}
                      </Button>
                      <Button
                        variant="ghost"
                        aria-label={`Forget ${r.playerName} in room ${r.roomCode}`}
                        onClick={() => forgetRecent(r.playerId)}
                      >
                        Forget
                      </Button>
                    </span>
                  </li>
                ))}
            </ul>
          </section>
        )}

        <div className="console">
          <div className="console__bar" aria-hidden="true">
            <span />
            <span />
            <span />
            <code>room.connect</code>
          </div>
          <div className="console__body">
            <TextField
              id="player-name"
              label="Your name"
              hint="1–40 characters"
              error={nameError}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setNameError(null);
              }}
              autoComplete="nickname"
            />

            <form className="console__create" onSubmit={handleCreate} aria-label="Create a room" noValidate>
              <Button type="submit" className="button--xl" loading={create.pending} loadingText="Creating…" disabled={pending}>
                Create room
              </Button>
              {create.error && (
                <p className="form-error" role="alert">
                  {create.error.message}
                </p>
              )}
            </form>

            <p className="console__divider">
              <span>or join with a code</span>
            </p>

            <form className="console__join" onSubmit={handleJoin} aria-label="Join a room" noValidate>
              <div className="console__join-row">
                <TextField
                  id="room-code"
                  label="Room code"
                  className="field__input--code"
                  error={codeError}
                  value={code}
                  onChange={(e) => {
                    setCode(normalizeCode(e.target.value));
                    setCodeError(null);
                    join.reset();
                  }}
                  placeholder="ABC234"
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                />
                <Button type="submit" variant="secondary" loading={join.pending} loadingText="Joining…" disabled={pending}>
                  Join room
                </Button>
              </div>
              {join.error && (
                <p className="form-error" role="alert">
                  {join.error.message}
                </p>
              )}
            </form>
          </div>
        </div>
      </section>

      <section className="landing-section" aria-labelledby="how-title">
        <p className="eyebrow">How it plays</p>
        <h2 id="how-title">Five phases. Up to five rounds.</h2>
        <PhaseLoop />
      </section>

      <section className="landing-section" aria-labelledby="roles-title">
        <p className="eyebrow">Roles</p>
        <h2 id="roles-title">Who’s in the room?</h2>
        <p className="landing-section__lede">
          Roles are dealt in secret when the game starts. Detective, Hacker and Civilian share the same mission. Only
          the Mafia is different.
        </p>
        <RoleCards />
      </section>

      <section className="landing-section" aria-labelledby="win-title">
        <p className="eyebrow">How to win</p>
        <h2 id="win-title">Escape, or stop the escape.</h2>
        <WinConditions />
      </section>
    </div>
  );
}
