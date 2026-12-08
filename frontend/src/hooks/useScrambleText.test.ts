import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useScrambleText } from './useScrambleText';

describe('useScrambleText', () => {
  it('returns the target immediately when disabled (reduced motion)', () => {
    const { result } = renderHook(() => useScrambleText('XYZ234', { enabled: false }));
    expect(result.current).toBe('XYZ234');
  });

  it('scrambles, locks in left to right, and ends exactly on the target', () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0); // scrambled chars become 'A'
    const { result } = renderHook(() => useScrambleText('XYZ234', { durationMs: 600, tickMs: 100 }));

    expect(result.current).toBe('AAAAAA');
    act(() => vi.advanceTimersByTime(200)); // 2 of 6 ticks -> 2 chars locked
    expect(result.current).toBe('XYAAAA');
    act(() => vi.advanceTimersByTime(200));
    expect(result.current).toBe('XYZ2AA');
    act(() => vi.advanceTimersByTime(200));
    expect(result.current).toBe('XYZ234');

    act(() => vi.advanceTimersByTime(5000));
    expect(result.current).toBe('XYZ234');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('always keeps the length of the target', () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useScrambleText('ABC234', { durationMs: 450, tickMs: 45 }));
    for (let i = 0; i < 10; i++) {
      expect(result.current).toHaveLength(6);
      act(() => vi.advanceTimersByTime(45));
    }
    expect(result.current).toBe('ABC234');
  });

  it('restarts when the target changes', () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const { result, rerender } = renderHook(({ code }) => useScrambleText(code, { durationMs: 300, tickMs: 100 }), {
      initialProps: { code: 'XYZ234' },
    });
    act(() => vi.advanceTimersByTime(300));
    expect(result.current).toBe('XYZ234');

    rerender({ code: 'QRS789' });
    expect(result.current).not.toBe('QRS789');
    act(() => vi.advanceTimersByTime(300));
    expect(result.current).toBe('QRS789');
  });
});
