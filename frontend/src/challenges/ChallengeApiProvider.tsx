import { createContext, useContext } from 'react';
import type { ReactNode } from 'react';
import { createHttpChallengeApi } from './challengeApi';
import type { ChallengeApi } from './types';

const ChallengeApiContext = createContext<ChallengeApi | null>(null);

/** Same pattern as Priyanshi's ApiProvider: tests pass a fake API here. */
export function ChallengeApiProvider({ api, children }: { api: ChallengeApi; children: ReactNode }) {
  return <ChallengeApiContext.Provider value={api}>{children}</ChallengeApiContext.Provider>;
}

/** The challenge screen always talks to the real server (there is no challenge mock). */
export function createChallengeApiFromEnv(): ChallengeApi {
  return createHttpChallengeApi(import.meta.env.VITE_API_URL ?? 'http://localhost:8000');
}

let defaultApi: ChallengeApi | null = null;

/**
 * Tests pass a fake through <ChallengeApiProvider>. Without a provider (the real app), the
 * screen uses the server from VITE_API_URL, so the team's main.tsx doesn't need to change.
 */
export function useChallengeApi(): ChallengeApi {
  const api = useContext(ChallengeApiContext);
  if (api) return api;
  defaultApi ??= createChallengeApiFromEnv();
  return defaultApi;
}
