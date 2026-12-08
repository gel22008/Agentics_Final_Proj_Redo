/**
 * The deck's glowing coral EXIT door with a cyan handle. Purely decorative.
 * `state` swings it open; CSS handles the glow, flicker and reduced-motion fallback.
 */
export type DoorState = 'closed' | 'ajar' | 'open';

export function ExitDoor({ state = 'closed', className }: { state?: DoorState; className?: string }) {
  return (
    <div className={['exit-door', className].filter(Boolean).join(' ')} data-state={state} aria-hidden="true">
      <div className="exit-door__sign">EXIT</div>
      <div className="exit-door__frame">
        <div className="exit-door__light" />
        <div className="exit-door__panel">
          <span className="exit-door__handle" />
        </div>
        <div className="exit-door__locks">
          <span />
          <span />
        </div>
      </div>
      <div className="exit-door__floor" />
    </div>
  );
}
