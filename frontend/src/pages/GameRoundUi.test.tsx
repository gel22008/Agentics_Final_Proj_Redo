import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/errors';
import type { GameSnapshot } from '../api/types';
import { SEAT, fakeApi, makeGame, renderApp } from '../test/renderApp';

/*
 * Priyanshi's round-UI additions on top of the team game screen (GamePage.tsx):
 * results explanations, spectator view, vote confirmation and the phase indicator.
 */

const PAGE = '/room/ABC234/play';
const show = (game: GameSnapshot) => renderApp(PAGE, fakeApi({ getGame: async () => game }), SEAT);
const without = (id: string) => makeGame().players.map((p) => (p.id === id ? { ...p, isActive: false } : p));

describe('round results explain the outcome', () => {
  it('names who was voted out', async () => {
    show(
      makeGame({
        phase: 'ROUND_RESULTS',
        round: 3,
        players: without('p3'),
        lastRound: { round: 3, votesCast: 4, eliminatedPlayerId: 'p3', eliminationRound: true },
      }),
    );
    expect(await screen.findByText('Cara was voted out.')).toBeInTheDocument();
    expect(screen.queryByText(/votes needed/)).not.toBeInTheDocument();
  });

  it.each([
    [4, 4, 'Nobody got the 3 of 4 votes needed: the vote was split or too few players voted.'],
    [2, 4, 'Nobody got the 3 of 4 votes needed: the vote was split or too few players voted.'],
    [3, 3, 'Nobody got the 2 of 3 votes needed: the vote was split or too few players voted.'],
    [0, 4, 'Nobody voted this round.'],
  ])('rounds 3–5: %i vote(s) with %i active players explains why nobody was eliminated', async (cast, active, why) => {
    show(
      makeGame({
        phase: 'ROUND_RESULTS',
        round: 4,
        players: active === 4 ? makeGame().players : without('p4'),
        lastRound: { round: 4, votesCast: cast, eliminatedPlayerId: null, eliminationRound: true },
      }),
    );
    expect(await screen.findByText('Nobody reached a majority. Nobody was eliminated.')).toBeInTheDocument();
    expect(screen.getByText(why)).toBeInTheDocument();
  });

  it('rounds 1–2 say nobody is eliminated, without a majority explanation', async () => {
    show(
      makeGame({
        phase: 'ROUND_RESULTS',
        round: 2,
        lastRound: { round: 2, votesCast: 4, eliminatedPlayerId: null, eliminationRound: false },
      }),
    );
    expect(await screen.findByText(/Nobody is eliminated in rounds 1 and 2/)).toBeInTheDocument();
    expect(screen.queryByText(/votes needed/)).not.toBeInTheDocument();
  });
});

describe('eliminated players spectate', () => {
  const me = { id: 'p1', name: 'Alice', isHost: true, isActive: false, role: 'CIVILIAN' as const };

  it('sees an "Eliminated · spectating" tag and no vote form, with a reason', async () => {
    show(
      makeGame({
        phase: 'VOTING',
        round: 4,
        me,
        players: without('p1'),
        voting: { votesCast: 0, eligibleVoters: 3, hasVoted: false, myVote: null, canEliminate: true, threshold: 2 },
      }),
    );
    expect(await screen.findByText('Eliminated · spectating')).toBeInTheDocument();
    expect(screen.getByText(/so you can’t vote/)).toBeInTheDocument();
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /vote/i })).not.toBeInTheDocument();
  });

  it('is told when the elimination was them', async () => {
    show(
      makeGame({
        phase: 'ROUND_RESULTS',
        round: 3,
        me,
        players: without('p1'),
        lastRound: { round: 3, votesCast: 3, eliminatedPlayerId: 'p1', eliminationRound: true },
      }),
    );
    expect(await screen.findByText('Alice was voted out.')).toBeInTheDocument();
    expect(screen.getByText(/That’s you/)).toBeInTheDocument();
  });

  it('active players see no spectator tag', async () => {
    show(makeGame({ phase: 'DISCUSSION' }));
    expect(await screen.findByTestId('game-phase')).toHaveTextContent('Discussion');
    expect(screen.queryByText('Eliminated · spectating')).not.toBeInTheDocument();
  });
});

describe('voting asks for confirmation, then shows "Vote locked in"', () => {
  const voting = { votesCast: 0, eligibleVoters: 4, hasVoted: false, myVote: null, canEliminate: true, threshold: 3 };

  it('pick, confirm, then locked in; "Change" goes back without voting', async () => {
    let snapshot = makeGame({ phase: 'VOTING', round: 3, voting });
    const castVote = vi.fn(async () => {
      snapshot = makeGame({ phase: 'VOTING', round: 3, voting: { ...voting, votesCast: 1, hasVoted: true, myVote: 'p3' } });
      return { round: 3, phase: 'VOTING' as const, stateVersion: 2 };
    });
    renderApp(PAGE, fakeApi({ getGame: async () => snapshot, castVote }), SEAT);

    fireEvent.click(await screen.findByLabelText('Cara'));
    fireEvent.click(screen.getByRole('button', { name: 'Cast vote' }));
    expect(screen.getByText(/can’t change your vote/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Change' }));
    expect(screen.getByLabelText('Cara')).toBeChecked();
    expect(castVote).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Cast vote' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm vote' }));
    await waitFor(() => expect(castVote).toHaveBeenCalledWith('ABC234', 'token-p1', 3, 'p3'));
    expect(await screen.findByRole('status')).toHaveTextContent('Vote locked in. You voted for Cara.');
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
  });

  it('a duplicate vote error is shown and the screen resyncs to the locked-in vote', async () => {
    let snapshot = makeGame({ phase: 'VOTING', round: 3, voting });
    const castVote = vi.fn(async () => {
      snapshot = makeGame({ phase: 'VOTING', round: 3, voting: { ...voting, votesCast: 1, hasVoted: true, myVote: 'p2' } });
      throw new ApiError('DUPLICATE_VOTE', 409);
    });
    renderApp(PAGE, fakeApi({ getGame: async () => snapshot, castVote }), SEAT);

    fireEvent.click(await screen.findByLabelText('Cara'));
    fireEvent.click(screen.getByRole('button', { name: 'Cast vote' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm vote' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/already voted/i);
    expect(await screen.findByText(/Vote locked in. You voted for Bob/)).toBeInTheDocument();
  });
});

describe('phase indicator', () => {
  it.each([
    ['SABOTAGE', 'Sabotage', 0],
    ['CHALLENGE', 'Challenge', 1],
    ['DISCUSSION', 'Discussion', 2],
    ['VOTING', 'Voting', 3],
    ['ROUND_RESULTS', 'Results', 4],
  ] as const)('shows all five phases with %s as the current step', async (phase, name, index) => {
    show(makeGame({ phase, round: 2, lastRound: phase === 'ROUND_RESULTS' ? { round: 2, votesCast: 0, eliminatedPlayerId: null, eliminationRound: false } : null }));
    const track = await screen.findByRole('list', { name: 'Round progress' });
    const steps = within(track).getAllByRole('listitem');
    expect(steps.map((s) => s.textContent?.replace(/[\d\s✓]/g, ''))).toEqual(['Sabotage', 'Challenge', 'Discussion', 'Voting', 'Results']);
    expect(steps.filter((s) => s.getAttribute('aria-current') === 'step')).toEqual([steps[index]]);
    expect(steps[index]).toHaveTextContent(name);
    expect(screen.getByText('Round 2 of 5')).toBeInTheDocument();
  });
});

describe('final results reflect a game-ending elimination', () => {
  const results = (finalRound: number, reason: 'ROUND_LIMIT' | 'MAFIA_ELIMINATED', winner: 'MAFIA' | 'NON_MAFIA') => ({
    winner,
    reason,
    solvedCount: 0,
    finalRound,
    completedAt: '2026-12-01T18:20:00Z',
    players: [
      { id: 'p1', role: 'DETECTIVE' as const, score: 0 },
      { id: 'p2', role: 'MAFIA' as const, score: 100 },
      { id: 'p3', role: 'HACKER' as const, score: 0 },
      { id: 'p4', role: 'CIVILIAN' as const, score: 0 },
    ],
  });

  it('round 5: names who the final vote eliminated and marks them Out', async () => {
    const over = makeGame({
      phase: 'GAME_OVER',
      round: 5,
      secondsRemaining: null,
      players: without('p3'),
      lastRound: { round: 5, votesCast: 4, eliminatedPlayerId: 'p3', eliminationRound: true },
      result: { winner: 'MAFIA', reason: 'ROUND_LIMIT' },
    });
    renderApp('/room/ABC234/result', fakeApi({ getGame: async () => over, getResults: async () => results(5, 'ROUND_LIMIT', 'MAFIA') }), SEAT);
    expect(await screen.findByText('Final vote (round 5): Cara was voted out.')).toBeInTheDocument();
    const cara = screen.getAllByTestId('result-player').find((li) => li.textContent?.includes('Cara'))!;
    expect(within(cara).getByText('Out')).toBeInTheDocument();
  });

  it('says nothing about a final vote when the last round eliminated nobody', async () => {
    const over = makeGame({
      phase: 'GAME_OVER',
      round: 5,
      secondsRemaining: null,
      lastRound: { round: 5, votesCast: 2, eliminatedPlayerId: null, eliminationRound: true },
      result: { winner: 'MAFIA', reason: 'ROUND_LIMIT' },
    });
    renderApp('/room/ABC234/result', fakeApi({ getGame: async () => over, getResults: async () => results(5, 'ROUND_LIMIT', 'MAFIA') }), SEAT);
    expect(await screen.findByTestId('winner')).toHaveTextContent('The Mafia wins');
    expect(screen.queryByText(/Final vote/)).not.toBeInTheDocument();
    expect(screen.queryByText('Out')).not.toBeInTheDocument();
  });
});
