import { useEffect, useState } from 'react';
import { GENERATED_CODE_ALPHABET } from '../lib/validation';

interface ScrambleOptions {
  /** Total time until every character is locked in. */
  durationMs?: number;
  /** How often scrambled characters change. */
  tickMs?: number;
  /** When false, returns the target immediately (e.g. reduced motion). */
  enabled?: boolean;
}

/**
 * Terminal-style reveal: characters scramble, then lock in left to right.
 * Always the same length as `target`, and exactly `target` once finished.
 * Display only: render the real text separately for screen readers.
 */
export function useScrambleText(target: string, { durationMs = 900, tickMs = 45, enabled = true }: ScrambleOptions = {}) {
  const [frame, setFrame] = useState<{ target: string; text: string } | null>(null);

  useEffect(() => {
    if (!enabled || target.length === 0) return;
    const totalTicks = Math.max(1, Math.round(durationMs / tickMs));
    let tick = 0;

    const render = () => {
      const locked = Math.floor((tick / totalTicks) * target.length);
      let text = target.slice(0, locked);
      for (let i = locked; i < target.length; i++) {
        text += GENERATED_CODE_ALPHABET[Math.floor(Math.random() * GENERATED_CODE_ALPHABET.length)];
      }
      setFrame({ target, text });
    };

    render();
    const timer = setInterval(() => {
      tick += 1;
      if (tick >= totalTicks) {
        clearInterval(timer);
        setFrame({ target, text: target });
      } else {
        render();
      }
    }, tickMs);
    return () => clearInterval(timer);
  }, [target, durationMs, tickMs, enabled]);

  if (!enabled) return target;
  // Before the first frame (or right after `target` changes), show a same-length mask
  // rather than flashing the real code.
  if (!frame || frame.target !== target) return '·'.repeat(target.length);
  return frame.text;
}
