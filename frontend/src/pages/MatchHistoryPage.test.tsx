import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../api/errors';
import type { MatchResults } from '../api/types';
import { fakeApi, makeGame, renderApp, SEAT } from '../test/renderApp';

const completed: MatchResults = {
  winner: 'NON_MAFIA',
  reason: 'MAFIA_ELIMINATED',
  solvedCount: 1,
  finalRound: 3,
  completedAt: '2026-12-01T16:00:00Z',
  players: [{ id: SEAT.playerId, role: 'DETECTIVE', score: 110 }],
};

describe('Match history', () => {
  it('loads only authorized completed rooms and opens their persisted results', async () => {
    const other = { ...SEAT, roomCode: 'ZZZZZZ', playerId: 'p2', playerToken: 'different-seat' };
    window.localStorage.setItem('codemafia.recentSeats', JSON.stringify([SEAT, other]));
    const api = fakeApi({
      getResults: async (_code, token) => {
        if (token !== SEAT.playerToken) throw new ApiError('NOT_ROOM_MEMBER', 403);
        return completed;
      },
      getGame: async () => makeGame({ phase: 'GAME_OVER', round: 3 }),
    });
    const user = userEvent.setup();
    renderApp('/history', api);
    expect(await screen.findByText('Room ABC234')).toBeVisible();
    expect(screen.queryByText('Room ZZZZZZ')).toBeNull();
    expect(api.getResults).toHaveBeenCalledWith(other.roomCode, other.playerToken);
    await user.click(screen.getByRole('button', { name: 'View results for ABC234' }));
    expect(await screen.findByText('110 points')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Play again' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/'));
    await user.click(screen.getByRole('link', { name: 'Match history' }));
    expect(await screen.findByText('Room ABC234')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Forget ABC234' }));
    expect(await screen.findByText('No completed matches found.')).toBeVisible();
  });
});
