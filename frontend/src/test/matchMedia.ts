/**
 * jsdom has no matchMedia. Tests default to reduced motion so the app skips
 * animations and navigates instantly; call setReducedMotion(false) to test animated paths.
 */
let reduced = true;
const listeners = new Set<() => void>();

export function setReducedMotion(value: boolean): void {
  reduced = value;
  listeners.forEach((fn) => fn());
}

export function installMatchMedia(): void {
  window.matchMedia = (query: string) =>
    ({
      media: query,
      get matches() {
        return query.includes('prefers-reduced-motion') ? reduced : false;
      },
      onchange: null,
      addEventListener: (_type: string, fn: () => void) => listeners.add(fn),
      removeEventListener: (_type: string, fn: () => void) => listeners.delete(fn),
      addListener: (fn: () => void) => listeners.add(fn),
      removeListener: (fn: () => void) => listeners.delete(fn),
      dispatchEvent: () => false,
    }) as unknown as MediaQueryList;
}
