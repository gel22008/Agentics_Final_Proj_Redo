import { createHttpApi } from './httpApi';
import { createMockApi } from './mockApi';
import type { GameApi } from './types';

function browserLocalStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** Builds the API the app uses at runtime, based on Vite env variables. */
export function createApiFromEnv(): GameApi {
  const env = import.meta.env;
  // Read the flag directly from import.meta.env so a production build can see the
  // mock branch is dead and leave mockApi (which holds demo answers) out of the bundle.
  // Checked after every build by scripts/check-no-answers.mjs.
  if (import.meta.env.VITE_USE_MOCK_API === 'true') {
    return createMockApi({
      bots: env.VITE_MOCK_BOTS === 'true',
      // Shared across tabs, so several tabs on this origin can play in the same mock room.
      storage: browserLocalStorage(),
    });
  }
  return createHttpApi(env.VITE_API_URL ?? 'http://localhost:8000');
}
