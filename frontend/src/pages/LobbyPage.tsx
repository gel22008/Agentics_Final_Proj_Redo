import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import { useApi } from '../api/ApiProvider';
import { MAX_PLAYERS } from '../api/types';
import { Banner } from '../components/Banner';
import { Button } from '../components/Button';
import { ErrorState } from '../components/ErrorState';
import { LoadingState } from '../components/Spinner';
import { UnlockOverlay } from '../components/UnlockOverlay';
import { useMutation } from '../hooks/useMutation';
import { usePrefersReducedMotion } from '../hooks/usePrefersReducedMotion';
import { useRoom } from '../hooks/useRoom';
import { useScrambleText } from '../hooks/useScrambleText';
import { normalizeCode } from '../lib/validation';
import { useSession } from '../session/SessionProvider';

/** How long everyone sees the "door unlocking" moment before moving on. Skipped with reduced motion. */
export const UNLOCK_MS = 1400;

export function LobbyPage() {
  const api = useApi();
  const navigate = useNavigate();
  const { seat, clearSeat } = useSession();
  const code = normalizeCode(useParams().code ?? '');
  const mySeat = seat?.roomCode === code ? seat : null;

  const { room, error, loading, stale, retry } = useRoom(code, mySeat?.playerToken);
  const start = useMutation(() => api.startGame(code, mySeat!.playerToken));
  const leave = useMutation(() => api.leaveRoom(code, mySeat!.playerToken));
  const [copied, setCopied] = useState(false);
  // Set when this player chooses to go home, so the no-seat redirect below doesn't race navigate('/').
  const leavingRef = useRef(false);
  const reducedMotion = usePrefersReducedMotion();
  const displayCode = useScrambleText(code, { enabled: !reducedMotion });

  // The host knows the game started as soon as Start succeeds; everyone else learns from polling.
  const [startedHere, setStartedHere] = useState(false);
  const started = startedHere || room?.status === 'in_progress';
  // A finished game has nothing left to wait for: show its results instead of an old lobby.
  const finished = room?.status === 'finished';
  useEffect(() => {
    if (finished) {
      navigate(`/room/${code}/result`, { replace: true });
      return;
    }
    if (!started) return;
    const goToRole = () => navigate(`/room/${code}/role`, { replace: true });
    if (reducedMotion) {
      goToRole();
      return;
    }
    const timer = setTimeout(goToRole, UNLOCK_MS);
    return () => clearTimeout(timer);
  }, [started, finished, reducedMotion, code, navigate]);

  // No seat for this room in this tab: send them to Join with the code filled in.
  if (!mySeat) return leavingRef.current ? null : <Navigate to={`/?code=${encodeURIComponent(code)}`} replace />;

  function forgetRoom() {
    leavingRef.current = true;
    clearSeat();
    navigate('/');
  }

  async function handleLeave() {
    const result = await leave.run();
    // If the room is gone or our seat is invalid, there's nothing left to leave.
    if (result.ok || result.error.isTerminal) forgetRoom();
  }

  async function handleStart() {
    const result = await start.run();
    if (result.ok) setStartedHere(true);
  }

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked: the code is still visible and selectable.
    }
  }

  if (loading) return <LoadingState label="Loading room…" />;

  // Terminal errors (expired, gone, seat invalid) replace the lobby even if one loaded before.
  // Without a room, the only other way here is a temporary error on the first fetch.
  const terminal = error?.isTerminal ?? false;
  if (!room || terminal) {
    return (
      <ErrorState
        title="Can’t open this room"
        message={error?.message ?? ''}
        actionLabel={terminal ? 'Back to home' : 'Try again'}
        onAction={terminal ? forgetRoom : retry}
      />
    );
  }

  const isHost = room.hostId === mySeat.playerId;
  const count = room.players.length;
  const isFull = count === MAX_PLAYERS;
  const slots = Array.from({ length: MAX_PLAYERS }, (_, i) => room.players[i] ?? null);
  const actionPending = start.pending || leave.pending;

  return (
    <div className="lobby">
      {started && !reducedMotion && <UnlockOverlay durationMs={UNLOCK_MS} />}
      {stale && <Banner>Connection lost. Showing the last known lobby while we reconnect…</Banner>}

      <section className="lobby__code" aria-labelledby="room-code-label">
        <p id="room-code-label" className="lobby__code-label">
          Room code
        </p>
        <p className="lobby__code-display room-code">
          {/* .lobby__code-value holds exactly the real code (screen readers, e2e). */}
          <span className="lobby__code-value visually-hidden">{code}</span>
          <span aria-hidden="true">
            {[...displayCode].map((char, i) => (
              <span key={i} className={char === code[i] ? 'code-char code-char--locked' : 'code-char'}>
                {char}
              </span>
            ))}
          </span>
        </p>
        <Button variant="ghost" onClick={handleCopy}>
          {copied ? 'Copied!' : 'Copy code'}
        </Button>
        <p className="field__hint">Share this code with the other players.</p>
      </section>

      <section aria-labelledby="players-heading">
        <h1 id="players-heading" className="lobby__heading">
          Players
        </h1>
        <p className="lobby__count" aria-live="polite">
          {/* Re-keyed so the bump animation replays on each change; the live region itself stays mounted. */}
          <span key={count} className="lobby__count-text">
            {count} of {MAX_PLAYERS} players
          </span>
        </p>
        <ul className="slots">
          {slots.map((player, i) =>
            player ? (
              <li key={player.id} className="slot slot--filled" style={{ '--i': i } as CSSProperties}>
                <span className="slot__name">{player.name}</span>
                <span className="slot__tags">
                  {player.id === room.hostId && <span className="tag tag--host">Host</span>}
                  {player.id === mySeat.playerId && <span className="tag tag--you">You</span>}
                </span>
              </li>
            ) : (
              <li key={`empty-${i}`} className="slot slot--empty">
                Waiting for a player…
              </li>
            ),
          )}
        </ul>
      </section>

      <section className="lobby__actions">
        {isHost ? (
          <>
            <Button
              loading={start.pending}
              loadingText="Starting…"
              disabled={!isFull || actionPending}
              aria-describedby="start-hint"
              onClick={handleStart}
            >
              Start game
            </Button>
            <p id="start-hint" className="field__hint">
              {isFull ? 'Everyone’s here. Start when ready.' : `Need ${MAX_PLAYERS - count} more to start.`}
            </p>
          </>
        ) : (
          <p className="lobby__waiting">Waiting for the host to start the game…</p>
        )}
        {start.error && (
          <p className="form-error" role="alert">
            {start.error.message}
          </p>
        )}

        <Button variant="ghost" loading={leave.pending} loadingText="Leaving…" disabled={actionPending} onClick={handleLeave}>
          Leave room
        </Button>
        {leave.error && (
          <p className="form-error" role="alert">
            {leave.error.message}
          </p>
        )}
      </section>
    </div>
  );
}
