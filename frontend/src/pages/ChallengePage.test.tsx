import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { ApiProvider } from '../api/ApiProvider';
import { ChallengeApiProvider } from '../challenges/ChallengeApiProvider';
import { ChallengeError } from '../challenges/errors';
import { C1_ID, E2_ID, makeBoard, makeCard, makeChoiceCard, makeResult } from '../challenges/testData';
import type { AnswerResult, Board, ChallengeApi } from '../challenges/types';
import { SessionProvider } from '../session/SessionProvider';
import { CHALLENGE_INSTRUCTIONS, ChallengePage } from './ChallengePage';
import { SEAT, deferred, fakeApi } from '../test/renderApp';

const PATH = '/room/ABC234/challenge';

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname + location.search}</div>;
}

function fakeChallengeApi(overrides: Partial<ChallengeApi> = {}): ChallengeApi {
  const unexpected = () => Promise.reject(new ChallengeError('UNKNOWN'));
  return {
    getBoard: vi.fn(overrides.getBoard ?? unexpected),
    submitAnswer: vi.fn(overrides.submitAnswer ?? unexpected),
  };
}

function renderChallenges(api: ChallengeApi, withSeat = true) {
  if (withSeat) window.sessionStorage.setItem('codemafia.seat', JSON.stringify(SEAT));
  return render(
    <ApiProvider api={fakeApi()}>
      <ChallengeApiProvider api={api}>
        <SessionProvider>
          <MemoryRouter initialEntries={[PATH]}>
            <App />
            <LocationProbe />
          </MemoryRouter>
        </SessionProvider>
      </ChallengeApiProvider>
    </ApiProvider>,
  );
}

const boardApi = (board: Board, submit?: ChallengeApi['submitAnswer']) =>
  fakeChallengeApi({ getBoard: async () => board, ...(submit ? { submitAnswer: submit } : {}) });

describe('ChallengePage', () => {
  it('shows the round’s pair, progress and the timer', async () => {
    const api = boardApi(makeBoard({ solvedCount: 3 }));
    renderChallenges(api);

    expect(await screen.findByRole('heading', { name: 'Round 1 challenges' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'The 80/20 Split That Isn’t' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'The Locked Door' })).toBeInTheDocument();
    expect(screen.getByText(/of 8 solved to escape/)).toHaveTextContent('3 of 8 solved to escape');
    expect(screen.getByRole('timer')).toHaveTextContent('2:00');
    expect(screen.getByText('3 team tries left', { exact: false })).toBeInTheDocument();
    expect(api.getBoard).toHaveBeenCalledWith('ABC234', 'token-p1');
  });

  it('numbers every code line, blank lines included', async () => {
    const { container } = renderChallenges(boardApi(makeBoard()));
    await screen.findByRole('heading', { name: 'Round 1 challenges' });
    const numbers = [...container.querySelectorAll('.code-line__no')].map((n) => n.textContent);
    expect(numbers).toEqual(['1', '2', '3']); // "from x import y", "", "X = 1"
  });

  it('a correct number answer is sent once and confirmed', async () => {
    const user = userEvent.setup();
    const submit = vi.fn(async () => makeResult());
    const api = boardApi(makeBoard({ challenges: [makeCard()] }), submit);
    renderChallenges(api);

    await user.type(await screen.findByLabelText(/Your answer/), '6');
    await user.click(screen.getByRole('button', { name: 'Submit answer' }));

    expect(await screen.findByText('Correct! +1 toward your escape.')).toBeInTheDocument();
    expect(submit).toHaveBeenCalledWith('ABC234', 'token-p1', C1_ID, '6', 1); // + the round it was shown in
    await waitFor(() => expect(api.getBoard).toHaveBeenCalledTimes(2)); // refreshed right after answering
  });

  it('a double-click sends only one answer', async () => {
    const user = userEvent.setup();
    const pending = deferred<AnswerResult>();
    const submit = vi.fn(() => pending.promise);
    renderChallenges(boardApi(makeBoard({ challenges: [makeCard()] }), submit));

    await user.type(await screen.findByLabelText(/Your answer/), '6');
    const button = screen.getByRole('button', { name: 'Submit answer' });
    await user.dblClick(button);
    expect(submit).toHaveBeenCalledTimes(1);
    pending.resolve(makeResult());
    expect(await screen.findByText('Correct! +1 toward your escape.')).toBeInTheDocument();
  });

  it('multiple choice: picks a letter', async () => {
    const user = userEvent.setup();
    const submit = vi.fn(async () => makeResult({ challengeId: E2_ID }));
    renderChallenges(boardApi(makeBoard({ challenges: [makeChoiceCard()] }), submit));

    await user.click(await screen.findByRole('radio', { name: /Blue door/ }));
    await user.click(screen.getByRole('button', { name: 'Submit answer' }));
    expect(submit).toHaveBeenCalledWith('ABC234', 'token-p1', E2_ID, 'B', 1);
  });

  it('a wrong answer says how much time the team lost', async () => {
    const user = userEvent.setup();
    const submit = vi.fn(async () => makeResult({ correct: false, penaltySeconds: 15, solvedCount: 0 }));
    renderChallenges(boardApi(makeBoard({ challenges: [makeCard()] }), submit));

    await user.type(await screen.findByLabelText(/Your answer/), '7');
    await user.click(screen.getByRole('button', { name: 'Submit answer' }));
    expect(await screen.findByText('Not quite. The team lost 15 seconds.')).toBeInTheDocument();
  });

  it('a correct answer to an already-solved challenge gets a positive reply', async () => {
    const user = userEvent.setup();
    const submit = vi.fn(async () => makeResult({ alreadySolved: true }));
    renderChallenges(boardApi(makeBoard({ challenges: [makeCard()] }), submit));

    await user.type(await screen.findByLabelText(/Your answer/), '6');
    await user.click(screen.getByRole('button', { name: 'Submit answer' }));
    expect(await screen.findByText(/A teammate solved it first, so it only counts once/)).toBeInTheDocument();
  });

  it('an empty answer is not sent', async () => {
    const user = userEvent.setup();
    const submit = vi.fn(async () => makeResult());
    renderChallenges(boardApi(makeBoard({ challenges: [makeCard()] }), submit));

    await user.click(await screen.findByRole('button', { name: 'Submit answer' }));
    expect(screen.getByText('Type a number first.')).toBeInTheDocument();
    expect(submit).not.toHaveBeenCalled();
  });

  it('server refusals show a friendly message', async () => {
    const user = userEvent.setup();
    const submit = vi.fn(() => Promise.reject(new ChallengeError('ATTEMPT_LIMIT', 409)));
    renderChallenges(boardApi(makeBoard({ challenges: [makeCard()] }), submit));

    await user.type(await screen.findByLabelText(/Your answer/), '6');
    await user.click(screen.getByRole('button', { name: 'Submit answer' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Your team has used all its tries on this challenge.');
  });

  describe('the answer box is removed when the server would refuse', () => {
    it('time is up', async () => {
      renderChallenges(boardApi(makeBoard({ secondsRemaining: 0 })));
      expect(await screen.findByText('Time’s up!')).toBeInTheDocument();
      expect(screen.getAllByText('Time’s up for this round.')).toHaveLength(2);
      expect(screen.queryByRole('button', { name: 'Submit answer' })).not.toBeInTheDocument();
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
      expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    });

    it('this player already used their try', async () => {
      const card = makeCard({ attemptsLeft: 0, youTried: true, triesLeft: 2 });
      renderChallenges(boardApi(makeBoard({ challenges: [card] })));
      expect(await screen.findByText('You used your try. A teammate has to answer this one.')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Submit answer' })).not.toBeInTheDocument();
    });

    it('closed (out of tries) shows the explanation', async () => {
      const card = makeChoiceCard({ status: 'CLOSED', triesLeft: 0, attemptsLeft: 0, explanation: 'Because B.' });
      renderChallenges(boardApi(makeBoard({ challenges: [card] })));
      expect(await screen.findByText('Your team used all its tries on this one.')).toBeInTheDocument();
      expect(screen.getByText('Because B.')).toBeInTheDocument();
      expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    });

    it('solved', async () => {
      const card = makeCard({ status: 'SOLVED', triesLeft: 0, attemptsLeft: 0, explanation: 'Line 6.' });
      renderChallenges(boardApi(makeBoard({ challenges: [card], solvedCount: 1 })));
      expect(await screen.findByText('Solved! It counts toward your escape.')).toBeInTheDocument();
      expect(screen.getByText('Line 6.')).toBeInTheDocument();
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    });
  });

  describe('after a challenge is solved or closed', () => {
    it('keeps the options visible, grays out the wrong ones and marks the right one', async () => {
      const card = makeChoiceCard({ status: 'CLOSED', triesLeft: 0, attemptsLeft: 0, correctAnswer: 'B' });
      renderChallenges(boardApi(makeBoard({ challenges: [card] })));
      const right = (await screen.findByText('Blue door')).closest('li')!;
      expect(right).toHaveClass('choice--correct');
      expect(right).toHaveTextContent('✓ Correct answer');
      expect(right).not.toHaveTextContent('your team chose it'); // closed, nobody got it
      for (const text of ['Red door', 'Green door', 'No door']) {
        expect(screen.getByText(text).closest('li')).toHaveClass('choice--wrong');
      }
      expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    });

    it('says the team chose it when solved', async () => {
      const card = makeChoiceCard({ status: 'SOLVED', triesLeft: 0, attemptsLeft: 0, correctAnswer: 'B' });
      renderChallenges(boardApi(makeBoard({ challenges: [card] })));
      expect((await screen.findByText('Blue door')).closest('li')).toHaveTextContent(
        '✓ Correct answer · your team chose it',
      );
    });

    it('shows the right number for number questions', async () => {
      const card = makeCard({ status: 'SOLVED', triesLeft: 0, attemptsLeft: 0, correctAnswer: '6' });
      renderChallenges(boardApi(makeBoard({ challenges: [card] })));
      expect(await screen.findByText(/Correct answer:/)).toHaveTextContent('✓ Correct answer: 6 · your team got it');
    });

    it('hides an old "wrong" message once a teammate solves it', async () => {
      const user = userEvent.setup();
      const getBoard = vi
        .fn()
        .mockResolvedValueOnce(makeBoard({ challenges: [makeCard()] }))
        .mockResolvedValue(
          makeBoard({ challenges: [makeCard({ status: 'SOLVED', attemptsLeft: 0, triesLeft: 0, youTried: true })] }),
        );
      const submit = vi.fn(async () => makeResult({ correct: false, penaltySeconds: 15, solvedCount: 0 }));
      renderChallenges(fakeChallengeApi({ getBoard, submitAnswer: submit }));

      await user.type(await screen.findByLabelText(/Your answer/), '7');
      await user.click(screen.getByRole('button', { name: 'Submit answer' }));
      expect(await screen.findByText('Solved! It counts toward your escape.')).toBeInTheDocument();
      expect(screen.queryByText(/The team lost/)).not.toBeInTheDocument();
    });
  });

  it('ends the round early when both are solved', async () => {
    const solved = { status: 'SOLVED' as const, attemptsLeft: 0, triesLeft: 0 };
    renderChallenges(
      boardApi(makeBoard({ secondsRemaining: 0, challenges: [makeCard(solved), makeChoiceCard(solved)] })),
    );
    expect(await screen.findByText('Round complete! Both solved. Waiting for the next phase…')).toBeInTheDocument();
    expect(screen.queryByText('Time’s up!')).not.toBeInTheDocument();
    expect(screen.queryByRole('timer')).not.toBeInTheDocument();
  });

  it('says when nothing is left to answer but the timer is still running', async () => {
    const board = makeBoard({
      secondsRemaining: 40,
      challenges: [
        makeCard({ status: 'SOLVED', attemptsLeft: 0, triesLeft: 0 }),
        makeChoiceCard({ status: 'CLOSED', attemptsLeft: 0, triesLeft: 0 }),
      ],
    });
    renderChallenges(boardApi(board));
    expect(await screen.findByText(/Nothing left to answer this round/)).toBeInTheDocument();
    expect(screen.getByRole('timer')).toHaveTextContent('0:40');
  });

  it('a reload shows the same progress, because the board always comes from the server', async () => {
    const api = boardApi(makeBoard({ solvedCount: 5 }));
    const first = renderChallenges(api);
    expect(await screen.findByText(/of 8 solved to escape/)).toHaveTextContent('5 of 8');
    first.unmount();
    renderChallenges(api);
    expect(await screen.findByText(/of 8 solved to escape/)).toHaveTextContent('5 of 8');
  });

  it('says there are two challenges and links to each', async () => {
    renderChallenges(boardApi(makeBoard()));
    expect(await screen.findByText(/This round: 2 challenges \(scroll down for all of them\)/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Coding challenge' })).toHaveAttribute('href', '#challenge-C1');
    expect(screen.getByRole('link', { name: 'Escape puzzle' })).toHaveAttribute('href', '#challenge-E2');
  });

  it('hides the hint when sabotage hid it', async () => {
    renderChallenges(boardApi(makeBoard({ challenges: [makeCard({ hint: null, hintHidden: true })] })));
    expect(await screen.findByText('Hint hidden by sabotage.')).toBeInTheDocument();
  });

  it('waits while the challenge phase has not opened yet', async () => {
    renderChallenges(boardApi(makeBoard({ phase: 'SABOTAGE', challenges: [], secondsRemaining: 0 })));
    expect(await screen.findByText('Waiting for this round’s challenge phase to open…')).toBeInTheDocument();
  });

  it('shows the escape when the team wins, with a link to the results', async () => {
    renderChallenges(boardApi(makeBoard({ phase: 'GAME_OVER', winner: 'NON_MAFIA', solvedCount: 8 })));
    expect(await screen.findByText(/You escaped! The team solved 8 challenges\./)).toBeInTheDocument();
    // B7 (team's old test: escape banner links to the results screen).
    expect(screen.getByRole('link', { name: 'See the results and everyone’s roles' })).toHaveAttribute(
      'href',
      '/room/ABC234/result',
    );
  });

  it('links to the results when the Mafia wins too', async () => {
    renderChallenges(boardApi(makeBoard({ phase: 'GAME_OVER', winner: 'MAFIA' })));
    expect(await screen.findByText(/The Mafia won this game\./)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'See the results and everyone’s roles' })).toHaveAttribute(
      'href',
      '/room/ABC234/result',
    );
  });

  it('a tab without a seat is sent to Join with the code filled in', async () => {
    const api = fakeChallengeApi();
    renderChallenges(api, false);
    expect(await screen.findByTestId('location')).toHaveTextContent('/?code=ABC234');
    expect(api.getBoard).not.toHaveBeenCalled();
  });

  it('an invalid seat stops and offers to go home', async () => {
    renderChallenges(fakeChallengeApi({ getBoard: () => Promise.reject(new ChallengeError('UNAUTHORIZED', 401)) }));
    expect(await screen.findByRole('heading', { name: 'Can’t open the challenges' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Back to home' })).toBeInTheDocument();
  });
});

/* ---- Inside Jiya's game screen (GamePage's challenge slot, which is Gabriella's) ---- */

function renderEmbedded(api: ChallengeApi, onChange = vi.fn()) {
  window.sessionStorage.setItem('codemafia.seat', JSON.stringify(SEAT));
  render(
    <ApiProvider api={fakeApi()}>
      <ChallengeApiProvider api={api}>
        <SessionProvider>
          <MemoryRouter initialEntries={['/room/ABC234/play']}>
            <Routes>
              <Route path="room/:code/play" element={<ChallengePage embedded onChange={onChange} />} />
            </Routes>
          </MemoryRouter>
        </SessionProvider>
      </ChallengeApiProvider>
    </ApiProvider>,
  );
  return onChange;
}

describe('ChallengePage embedded in the game screen', () => {
  it('leaves the round, timer and progress to the game screen', async () => {
    renderEmbedded(boardApi(makeBoard()));
    expect(await screen.findByText(CHALLENGE_INSTRUCTIONS)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'The 80/20 Split That Isn’t' })).toBeInTheDocument();
    expect(screen.queryByRole('timer')).not.toBeInTheDocument();
    expect(screen.queryByText(/solved to escape/)).not.toBeInTheDocument();
  });

  it('tells the game screen to refresh after every answer', async () => {
    const user = userEvent.setup();
    const submit = vi.fn(async () => makeResult());
    const onChange = renderEmbedded(boardApi(makeBoard({ round: 3, challenges: [makeCard()] }), submit));
    await user.type(await screen.findByLabelText(/Your answer/), '6');
    await user.click(screen.getByRole('button', { name: 'Submit answer' }));
    expect(await screen.findByText('Correct! +1 toward your escape.')).toBeInTheDocument();
    expect(submit).toHaveBeenCalledWith('ABC234', 'token-p1', C1_ID, '6', 3);
    expect(onChange).toHaveBeenCalled();
  });

  it('an answer from a round that already ended says so and resyncs', async () => {
    const user = userEvent.setup();
    const submit = vi.fn(() => Promise.reject(new ChallengeError('STALE_STATE', 409)));
    const onChange = renderEmbedded(boardApi(makeBoard({ challenges: [makeCard()] }), submit));
    await user.type(await screen.findByLabelText(/Your answer/), '6');
    await user.click(screen.getByRole('button', { name: 'Submit answer' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('moved on to a new round');
    expect(onChange).toHaveBeenCalled();
  });

  it('shows when the Mafia hid the escape clue', async () => {
    renderEmbedded(boardApi(makeBoard({ clueHiddenUntil: '2026-12-02T20:00:30Z' })));
    expect(await screen.findByText(/escape clue is hidden for a moment/)).toBeInTheDocument();
  });
});

/*
 * ---- B7 checks (Dec 8): the intents of the team's old challenge-screen tests that had no
 * equivalent yet, plus two behaviours that were built but untested. ----
 */
describe('ChallengePage: B7 checks', () => {
  const flush = () => act(() => vi.advanceTimersByTimeAsync(0));
  const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  it('shows a loading state until the first board arrives', async () => {
    const first = deferred<Board>();
    renderChallenges(fakeChallengeApi({ getBoard: () => first.promise }));
    expect(await screen.findByText('Loading challenges…')).toBeInTheDocument();
    first.resolve(makeBoard());
    expect(await screen.findByRole('heading', { name: 'The 80/20 Split That Isn’t' })).toBeInTheDocument();
    expect(screen.queryByText('Loading challenges…')).not.toBeInTheDocument();
  });

  it('keeps polling, so a teammate’s solve shows up without answering', async () => {
    vi.useFakeTimers();
    const boards = [makeBoard({ solvedCount: 0 }), makeBoard({ solvedCount: 1 })];
    const getBoard = vi.fn(async () => boards.shift() ?? makeBoard({ solvedCount: 1 }));
    renderChallenges(fakeChallengeApi({ getBoard }));
    await flush();
    expect(screen.getByText(/of 8 solved to escape/)).toHaveTextContent('0 of 8');
    await advance(1000); // CHALLENGE_POLL_MS
    expect(getBoard).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/of 8 solved to escape/)).toHaveTextContent('1 of 8');
  });

  it('a failed first load shows an error with a retry that works', async () => {
    const user = userEvent.setup();
    const getBoard = vi
      .fn<ChallengeApi['getBoard']>()
      .mockRejectedValueOnce(new ChallengeError('NETWORK_ERROR'))
      .mockResolvedValue(makeBoard());
    renderChallenges(fakeChallengeApi({ getBoard }));
    expect(await screen.findByRole('heading', { name: 'Can’t open the challenges' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: 'The 80/20 Split That Isn’t' })).toBeInTheDocument();
    expect(getBoard).toHaveBeenCalledTimes(2);
  });

  it('the timer counts down every second between server checks', async () => {
    vi.useFakeTimers();
    // The first check answers; later checks stay pending (polls never overlap), so only the
    // local countdown moves the clock.
    const getBoard = vi
      .fn<ChallengeApi['getBoard']>()
      .mockResolvedValueOnce(makeBoard({ secondsRemaining: 120 }))
      .mockReturnValue(new Promise<Board>(() => {}));
    renderChallenges(fakeChallengeApi({ getBoard }));
    await flush();
    expect(screen.getByRole('timer')).toHaveTextContent('2:00');
    await advance(1000);
    expect(screen.getByRole('timer')).toHaveTextContent('1:59');
    await advance(2000);
    expect(screen.getByRole('timer')).toHaveTextContent('1:57');
  });

  it('a teammate’s wrong answer (seen by polling) flashes −15 s on this screen', async () => {
    vi.useFakeTimers();
    const boards = [
      makeBoard({ deadline: '2026-12-02T20:02:00Z', secondsRemaining: 100 }),
      makeBoard({ deadline: '2026-12-02T20:01:45Z', secondsRemaining: 84 }), // someone else's −15 s
    ];
    const getBoard = vi.fn(async () => boards.shift() ?? makeBoard({ deadline: '2026-12-02T20:01:45Z', secondsRemaining: 84 }));
    renderEmbedded(fakeChallengeApi({ getBoard }));
    await flush();
    expect(screen.queryByText('−15 s: a wrong answer cost the team time.')).not.toBeInTheDocument();
    await advance(1000);
    expect(screen.getByText('−15 s: a wrong answer cost the team time.')).toBeInTheDocument();
    await advance(3000); // the notice goes away again
    expect(screen.queryByText('−15 s: a wrong answer cost the team time.')).not.toBeInTheDocument();
  });

  it('no penalty flash when a new round starts', async () => {
    vi.useFakeTimers();
    const boards = [
      makeBoard({ round: 1, deadline: '2026-12-02T20:02:00Z', secondsRemaining: 5 }),
      makeBoard({ round: 1, phase: 'DISCUSSION', deadline: null, secondsRemaining: 0, challenges: [] }),
      makeBoard({ round: 2, deadline: '2026-12-02T20:06:00Z', secondsRemaining: 120 }),
    ];
    const last = boards[2]!;
    const getBoard = vi.fn(async () => boards.shift() ?? last);
    renderEmbedded(fakeChallengeApi({ getBoard }));
    await flush();
    await advance(1000); // round 1 closes
    await advance(2000); // round 2 opens with a new (later) deadline
    expect(getBoard).toHaveBeenCalledTimes(3);
    expect(screen.queryByText('−15 s: a wrong answer cost the team time.')).not.toBeInTheDocument();
  });
});
