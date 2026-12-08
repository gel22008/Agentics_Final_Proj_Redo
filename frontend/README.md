# Frontend development

The browser client uses React 18, TypeScript, Vite, and React Router 7. Follow the [root setup](../README.md#run-locally) for Node 22+, dependencies and the live API.

| Script | Purpose |
|---|---|
| `npm run dev` | Start the Vite development server |
| `npm run typecheck` | Check TypeScript without building |
| `npm run build` | Type-check, build `dist/` and check it for development answer markers |
| `npm test` | Run Vitest once |
| `npm run test:watch` | Watch tests |
| `npm run coverage` | Run Vitest with a v8 coverage report in `coverage/` |
| `npm run test:e2e` | Run the [real four-player browser checks](../docs/QA_CHECKLIST.md) |

## API configuration

The [API factory](src/api/index.ts) selects a [GameApi](src/api/types.ts) adapter at startup. Restart Vite after changing local environment settings. Hosted builds take these values at build time.

| Variable | Example default | Behavior |
|---|---|---|
| `VITE_API_URL` | `http://localhost:8000` | Base URL for the [live HTTP adapter](src/api/httpApi.ts) |
| `VITE_USE_MOCK_API` | `false` | `true` selects the [browser-only demo](src/api/mockApi.ts) |
| `VITE_MOCK_BOTS` | `false` | In mock mode, adds simulated players at roughly 1.5-second intervals |

The live frontend origin must match the backend’s CORS configuration. The [API contract](../API.md) documents the wire format. Leaving a room clears the local seat. The real API keeps the server-side seat.

### Offline demo

Open four tabs in one browser profile with mock bots disabled. Tabs share mock room state through `localStorage`. Clear the site’s local storage to reset the mock. All mock roles and credentials are visible in the browser, so use the live API to test privacy.

| Mock code | Behavior |
|---|---|
| `PACKED` | Full room |
| `EXPRD9` | Expired room, a mock-only state |
| `STARTD` | Already started |
| Other unused valid code | Room missing |

## Source map

- `src/api/` holds adapters, API types and normalized errors.
- `src/components/`, `src/pages/` and `src/styles/` hold the UI and design tokens.
- `src/hooks/` handles requests and polling. The lobby polls every two seconds and the game every second.
- `src/session/` keeps the current tab's seat and up to four recent seats for reconnect and history. Live bearer tokens travel in authorization headers. The role screen checks the identity from `/state` and conceals the role again on reload.
- `src/test/` has [render helpers](src/test/renderApp.tsx) that inject a fake `GameApi` for unit tests. `e2e/` exercises the real backend.

## Redo: Gabriella's challenge screen

This frontend is the team's `main` (Dec 2), copied unchanged, except for **Gabriella's challenge screen**. The challenge UI, answer form, timer/penalty feedback and progress are her assigned tasks (tracker CM-12-GA-2, CM-13-GA-1).

- **Replaced by Gabriella's version:**
  - `src/pages/ChallengePage.tsx` and its test. The team file it replaces was her own original Week 2 screen.
  - `src/challenges/`: API client, polling, countdown logic, one card per challenge.
  - `src/styles/challenge.css`
- **Unchanged:** Jiya's `GamePage.tsx`. Its challenge slot (`<ChallengePage embedded onChange={...} />`) now shows Gabriella's screen. That slot is Gabriella's area, and `ChallengePage.tsx` keeps the `formatClock` / `useCountdown` exports GamePage uses for its header timer.
- **The challenge screen always talks to the real server** (`VITE_API_URL`, default `http://localhost:8000`). It has no mock.
- **Not updated:** the team's Playwright test `e2e/challenges.spec.ts` was written for the team's older challenge screen, and isn't part of `npm test`.
