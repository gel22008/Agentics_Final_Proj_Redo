import type { CSSProperties } from 'react';
import { ExitDoor } from './ExitDoor';

/** Full-screen "door unlocking" moment shown to every player when the game starts. */
export function UnlockOverlay({ durationMs }: { durationMs: number }) {
  return (
    <div className="unlock-overlay" role="status" style={{ '--unlock-ms': `${durationMs}ms` } as CSSProperties}>
      <ExitDoor className="exit-door--unlocking" />
      <p className="unlock-overlay__text">
        Game starting. <span className="unlock-overlay__mono">Door unlocking…</span>
      </p>
    </div>
  );
}
