import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/errors';
import { createMockApi } from '../api/mockApi';
import type { GameSnapshot } from '../api/types';
import { SEAT, fakeApi, makeBoard, makeGame, renderApp } from '../test/renderApp';

const PAGE = '/room/ABC234/play';

describe('GamePage', () => {
  it('sends a tab without a seat to Join with the code prefilled', async () => {
    renderApp(PAGE, fakeApi());
    expect(await screen.findByTestId('location')).toHaveTextContent('/?code=ABC234');
  });

  it('renders the server phase, round, timer and roster', async () => {
    const api = fakeApi({ getGame: async () => makeGame() });
    renderApp(PAGE, api, SEAT);
    expect(await screen.findByTestId('game-phase')).toHaveTextContent('Sabotage');
    expect(screen.getByText('Round 1 of 5')).toBeInTheDocument();
    expect(screen.getByTestId('game-timer')).toHaveTextContent('0:15');
    expect(screen.getAllByTestId('roster-player')).toHaveLength(4);
    expect(screen.getByText(/The Mafia may be sabotaging/)).toBeInTheDocument();
    // The role stays hidden until the player asks for it.
    expect(screen.getByTestId('role-chip')).toHaveTextContent('Show my role');
    fireEvent.click(screen.getByTestId('role-chip'));
    expect(screen.getByTestId('role-chip')).toHaveTextContent('You are the Detective');
  });

  it('lets only the Mafia sabotage, sending the round shown on screen', async () => {
    const mafia = makeGame({
      me: { id: 'p1', name: 'Alice', isHost: true, isActive: true, role: 'MAFIA' },
      sabotage: { remaining: 3, usedThisRound: null, canAct: true },
    });
    const api = fakeApi({
      getGame: async () => mafia,
      sabotage: async () => ({ round: 1, action: 'REDUCE_TIME', remainingSabotages: 2, stateVersion: 2 }),
    });
    renderApp(PAGE, api, SEAT);
    fireEvent.click(await screen.findByRole('button', { name: 'Cut 30s from the timer' }));
    await waitFor(() => expect(api.sabotage).toHaveBeenCalledWith('ABC234', 'token-p1', 1, 'REDUCE_TIME'));
    // Refreshes right away instead of waiting for the next poll.
    await waitFor(() => expect(vi.mocked(api.getGame).mock.calls.length).toBeGreaterThan(1));
  });

  it('votes for another active player with the current round', async () => {
    const voting = makeGame({
      phase: 'VOTING',
      round: 3,
      voting: { votesCast: 0, eligibleVoters: 4, hasVoted: false, myVote: null, canEliminate: true, threshold: 3 },
    });
    const api = fakeApi({
      getGame: async () => voting,
      castVote: async () => ({ round: 3, phase: 'VOTING', stateVersion: 2 }),
    });
    renderApp(PAGE, api, SEAT);
    expect(await screen.findByText(/eliminated only with 3 or more votes/)).toBeInTheDocument();
    // Can't vote for yourself: only the three others are offered.
    expect(screen.getAllByRole('radio')).toHaveLength(3);
    fireEvent.click(screen.getByLabelText('Cara'));
    fireEvent.click(screen.getByRole('button', { name: 'Cast vote' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm vote' }));
    await waitFor(() => expect(api.castVote).toHaveBeenCalledWith('ABC234', 'token-p1', 3, 'p3'));
  });

  it('a stale vote is rejected by the server and the screen resyncs', async () => {
    let snapshot = makeGame({
      phase: 'VOTING',
      voting: { votesCast: 0, eligibleVoters: 4, hasVoted: false, myVote: null, canEliminate: false, threshold: 3 },
    });
    const api = fakeApi({
      getGame: async () => snapshot,
      castVote: async () => {
        snapshot = makeGame({ phase: 'ROUND_RESULTS', stateVersion: 9, lastRound: { round: 1, votesCast: 2, eliminatedPlayerId: null, eliminationRound: false } });
        throw new ApiError('STALE_STATE', 409);
      },
    });
    renderApp(PAGE, api, SEAT);
    fireEvent.click(await screen.findByLabelText('Bob'));
    fireEvent.click(screen.getByRole('button', { name: 'Cast vote' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm vote' }));
    expect(await screen.findByTestId('game-phase')).toHaveTextContent('Round results');
    expect(screen.getByText(/Suspicion vote recorded/)).toBeInTheDocument();
  });

  it('never rolls back to an older snapshot that arrives late', async () => {
    vi.useFakeTimers();
    const newer = makeGame({ phase: 'CHALLENGE', stateVersion: 5, secondsRemaining: 100 });
    const older = makeGame({ phase: 'SABOTAGE', stateVersion: 4 });
    const responses: GameSnapshot[] = [newer, older, older];
    const api = fakeApi({
      getGame: async () => responses.shift() ?? older,
      getChallenges: async () => makeBoard(),
    });
    renderApp(PAGE, api, SEAT);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByTestId('game-phase')).toHaveTextContent('Challenges');
    await act(() => vi.advanceTimersByTimeAsync(2500));
    expect(vi.mocked(api.getGame).mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(screen.getByTestId('game-phase')).toHaveTextContent('Challenges');
  });

  it('keeps the last state through a temporary error and tells the player', async () => {
    vi.useFakeTimers();
    const responses: (GameSnapshot | ApiError)[] = [makeGame(), new ApiError('NETWORK_ERROR')];
    const api = fakeApi({
      getGame: async () => {
        const next = responses.shift() ?? makeGame();
        if (next instanceof ApiError) throw next;
        return next;
      },
    });
    renderApp(PAGE, api, SEAT);
    await act(() => vi.advanceTimersByTimeAsync(0));
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(screen.getByText(/Connection lost/)).toBeInTheDocument();
    expect(screen.getByTestId('game-phase')).toHaveTextContent('Sabotage');
  });

  it('shows eliminated players as spectators', async () => {
    const out = makeGame({
      phase: 'DISCUSSION',
      round: 4,
      me: { id: 'p1', name: 'Alice', isHost: true, isActive: false, role: 'CIVILIAN' },
      players: makeGame().players.map((p) => (p.id === 'p1' ? { ...p, isActive: false } : p)),
    });
    renderApp(PAGE, fakeApi({ getGame: async () => out }), SEAT);
    expect(await screen.findByText(/You were voted out/)).toBeInTheDocument();
    expect(screen.getByText('Out')).toBeInTheDocument();
  });

  it('goes back to the lobby before the game starts', async () => {
    const api = fakeApi({ getGame: () => Promise.reject(new ApiError('GAME_NOT_STARTED', 409)) });
    renderApp(PAGE, api, SEAT);
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/room/ABC234'));
  });

  it('moves everyone to the results at game over and reveals roles there', async () => {
    const over = makeGame({ phase: 'GAME_OVER', result: { winner: 'NON_MAFIA', reason: 'MAFIA_ELIMINATED' }, secondsRemaining: null });
    const api = fakeApi({
      getGame: async () => over,
      getResults: async () => ({
        winner: 'NON_MAFIA',
        reason: 'MAFIA_ELIMINATED',
        solvedCount: 4,
        finalRound: 3,
        completedAt: '2026-11-30T18:20:00Z',
        players: [
          { id: 'p1', role: 'DETECTIVE', score: 110 },
          { id: 'p2', role: 'MAFIA', score: 10 },
          { id: 'p3', role: 'HACKER', score: 120 },
          { id: 'p4', role: 'CIVILIAN', score: 100 },
        ],
      }),
    });
    renderApp(PAGE, api, SEAT);
    expect(await screen.findByTestId('winner')).toHaveTextContent('The team voted out the Mafia!');
    expect(screen.getByText('110 points')).toBeInTheDocument();
    expect(screen.getByText('The team voted out the Mafia.')).toBeInTheDocument();
    expect(screen.getAllByTestId('result-player').map((li) => li.textContent)).toEqual([
      expect.stringContaining('Alice'),
      expect.stringContaining('BobMafia'),
      expect.stringContaining('Cara'),
      expect.stringContaining('Dev'),
    ]);
    expect(screen.getByText('Your side won.')).toBeInTheDocument();
  });
});

describe('Reconnect', () => {
  it('offers recent seats on the home page and rejoins without registering again', async () => {
    const api = createMockApi({ latencyMs: 0 });
    const host = await api.createRoom('Alice');
    window.localStorage.setItem(
      'codemafia.recentSeats',
      JSON.stringify([{ roomCode: host.roomCode, playerId: host.playerId, playerName: 'Alice', playerToken: host.playerToken }]),
    );
    const joinSpy = vi.spyOn(api, 'joinRoom');
    renderApp('/', api);
    fireEvent.click(await screen.findByRole('button', { name: 'Rejoin as Alice' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(`/room/${host.roomCode}`));
    expect(await screen.findByText('1 of 4 players')).toBeInTheDocument();
    expect(joinSpy).not.toHaveBeenCalled();
    expect(JSON.parse(window.sessionStorage.getItem('codemafia.seat')!).playerId).toBe(host.playerId);
  });

  it('can forget a recent seat', async () => {
    window.localStorage.setItem(
      'codemafia.recentSeats',
      JSON.stringify([{ roomCode: 'ABC234', playerId: 'p9', playerName: 'Zed', playerToken: 't' }]),
    );
    renderApp('/', fakeApi());
    fireEvent.click(await screen.findByRole('button', { name: 'Forget Zed in room ABC234' }));
    expect(screen.queryByText(/Reconnect to a game/)).not.toBeInTheDocument();
    expect(window.localStorage.getItem('codemafia.recentSeats')).toBeNull();
  });
});
