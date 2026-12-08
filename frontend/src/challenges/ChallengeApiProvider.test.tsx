/*
 * B3 check (approved "with checks", Dec 2): without a test setup, the challenge screen
 * connects to the real server by itself. These tests make sure that
 *  - without a provider it uses the address from the app's settings (VITE_API_URL), and
 *  - with a provider (every screen test) the real network is never touched.
 */
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../api/ApiProvider';
import { SessionProvider } from '../session/SessionProvider';
import { ChallengePage } from '../pages/ChallengePage';
import { SEAT, fakeApi } from '../test/renderApp';
import { ChallengeApiProvider, createChallengeApiFromEnv } from './ChallengeApiProvider';
import { makeBoard } from './testData';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('ChallengeApiProvider (B3)', () => {
  it('without a provider, the real client uses the server address from VITE_API_URL', async () => {
    vi.stubEnv('VITE_API_URL', 'https://codemafia-api.example');
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({}), { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);
    const api = createChallengeApiFromEnv();
    await api.getBoard('ABC234', 'token-p1').catch(() => undefined); // only the address matters here
    expect(fetchSpy).toHaveBeenCalled();
    const firstCall = fetchSpy.mock.calls[0] as unknown as [string];
    expect(String(firstCall[0])).toMatch(/^https:\/\/codemafia-api\.example\/api\/sessions\/ABC234\/challenges/);
  });

  it('with a provider, the screen uses only the stand-in and never the real network', async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error('the real network must not be used in tests')));
    vi.stubGlobal('fetch', fetchSpy);
    const getBoard = vi.fn(async () => makeBoard());
    window.sessionStorage.setItem('codemafia.seat', JSON.stringify(SEAT));
    render(
      <ApiProvider api={fakeApi()}>
        <ChallengeApiProvider api={{ getBoard, submitAnswer: vi.fn() }}>
          <SessionProvider>
            <MemoryRouter initialEntries={['/room/ABC234/challenge']}>
              <Routes>
                <Route path="room/:code/challenge" element={<ChallengePage />} />
              </Routes>
            </MemoryRouter>
          </SessionProvider>
        </ChallengeApiProvider>
      </ApiProvider>,
    );
    expect(await screen.findByRole('heading', { name: 'The 80/20 Split That Isn’t' })).toBeInTheDocument();
    expect(getBoard).toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
