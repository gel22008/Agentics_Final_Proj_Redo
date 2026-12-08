import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { setReducedMotion } from '../test/matchMedia';
import { usePrefersReducedMotion } from './usePrefersReducedMotion';

describe('usePrefersReducedMotion', () => {
  it('reflects the media query and updates when it changes', () => {
    setReducedMotion(false);
    const { result } = renderHook(() => usePrefersReducedMotion());
    expect(result.current).toBe(false);

    act(() => setReducedMotion(true));
    expect(result.current).toBe(true);
  });

  it('falls back to false when matchMedia is unavailable', () => {
    const original = window.matchMedia;
    // @ts-expect-error simulate an environment without matchMedia
    delete window.matchMedia;
    try {
      const { result } = renderHook(() => usePrefersReducedMotion());
      expect(result.current).toBe(false);
    } finally {
      window.matchMedia = original;
    }
  });
});
