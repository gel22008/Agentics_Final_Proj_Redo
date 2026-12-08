import { expect, test } from '@playwright/test';
import type { Browser, BrowserContext, Page } from '@playwright/test';

/*
 * Full first round in four real browsers against the real backend and PostgreSQL:
 * lobby -> private roles -> sabotage -> challenges -> discussion -> voting ->
 * round results -> round 2, plus reload, close-and-reconnect and stale actions.
 * Phase windows are shortened through CODEMAFIA_PHASE_SECONDS (playwright.config.ts).
 */

const API = 'http://127.0.0.1:18000';

async function privateRequest(page: Page, suffix: string, method = 'GET', body?: object) {
  return page.evaluate(async ({ suffix, method, body, base }) => {
    const seat = JSON.parse(sessionStorage.getItem('codemafia.seat')!);
    const response = await fetch(`${base}/api/sessions/${seat.roomCode}${suffix}`, {
      method,
      headers: { Authorization: `Bearer ${seat.playerToken}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
    });
    return { status: response.status, body: await response.json() };
  }, { suffix, method, body, base: API });
}

async function setUpRoom(browser: Browser): Promise<{ contexts: BrowserContext[]; pages: Page[]; code: string }> {
  const contexts = await Promise.all(Array.from({ length: 4 }, () => browser.newContext()));
  const pages = await Promise.all(contexts.map((context) => context.newPage()));
  const host = pages[0]!;
  await host.goto('/');
  await host.getByLabel('Your name').fill('Host');
  await host.getByRole('button', { name: 'Create room', exact: true }).click();
  const code = (await host.locator('.lobby__code-value').textContent())!.trim();
  for (let i = 1; i < 4; i++) {
    const guest = pages[i]!;
    await guest.goto('/');
    await guest.getByLabel('Your name').fill(`Guest ${i}`);
    await guest.getByLabel('Room code').fill(code);
    await guest.getByRole('button', { name: 'Join room', exact: true }).click();
    await expect(guest.locator('.lobby__code-value')).toHaveText(code);
  }
  await expect(host.getByText('4 of 4 players')).toBeVisible();
  await host.getByRole('button', { name: 'Start game' }).click();
  for (const page of pages) {
    await expect(page.getByRole('heading', { name: 'Your role', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Continue to game' }).click();
    await expect(page).toHaveURL(new RegExp(`/room/${code}/play$`));
  }
  return { contexts, pages, code };
}

const phaseOf = (page: Page) => page.getByTestId('game-phase');

// B9: answers updated for the redo's challenges (Dec 8); every check of the team's test is kept.
test('four browsers play a synchronized first round with reload, reconnect and stale protection', async ({ browser }) => {
  test.setTimeout(120_000);
  const { contexts, pages, code } = await setUpRoom(browser);
  try {
    // ---- Private roles inside one shared state ----
    const snaps = await Promise.all(pages.map((page) => privateRequest(page, '/game')));
    const roles = snaps.map((s) => s.body.me.role);
    expect(new Set(roles)).toEqual(new Set(['MAFIA', 'DETECTIVE', 'HACKER', 'CIVILIAN']));
    expect(new Set(snaps.map((s) => `${s.body.round}:${s.body.phase_deadline}`)).size).toBe(1);
    for (const snap of snaps) {
      expect(JSON.stringify(snap.body.players)).not.toContain('role');
      expect(snap.body.sabotage !== null).toBe(snap.body.me.role === 'MAFIA');
    }
    const mafia = pages[roles.indexOf('MAFIA')]!;
    const town = pages.filter((page) => page !== mafia);

    // ---- SABOTAGE: only the Mafia sees actions ----
    for (const page of pages) await expect(phaseOf(page)).toHaveText('Sabotage');
    await expect(town[0]!.getByRole('button', { name: 'Hide the escape clue' })).toHaveCount(0);
    await expect(town[0]!.getByText(/The Mafia may be sabotaging/)).toBeVisible();
    const notMafia = await privateRequest(town[0]!, '/sabotage', 'POST', { round: 1, action: 'HIDE_CLUE' });
    expect([notMafia.status, notMafia.body.error.code]).toEqual([403, 'MAFIA_ONLY']);
    await mafia.getByRole('button', { name: 'Hide the escape clue' }).click();
    await expect(mafia.getByText(/Sabotage set: escape clue hidden/)).toBeVisible();

    // ---- CHALLENGE: every browser moves together; the escape clue is hidden ----
    for (const page of pages) await expect(phaseOf(page)).toHaveText('Challenges', { timeout: 15_000 });
    await expect(town[0]!.getByText(/escape clue is hidden/)).toBeVisible();
    // B9 (Dec 8): same checks as the team's version, using the redo's round-1 pair:
    // C1 is a number question (answer 6), E2 is multiple choice (answer B, SimpleImputer).
    const coding = town[0]!.locator('#challenge-C1');
    await coding.getByLabel(/Your answer/).fill('6');
    await coding.getByRole('button', { name: 'Submit answer' }).click();
    await expect(coding.getByText('Correct! +1 toward your escape.')).toBeVisible();
    // A browser that missed the update still can't submit for the wrong round.
    const board = await privateRequest(town[1]!, '/challenges');
    const e2 = board.body.challenges.find((c: { label: string }) => c.label === 'E2');
    const staleAnswer = await privateRequest(town[1]!, '/answers', 'POST', { challenge_id: e2.challenge_id, answer: 'B', round: 2 });
    expect([staleAnswer.status, staleAnswer.body.error.code]).toEqual([409, 'STALE_STATE']);
    const escape = town[1]!.locator('#challenge-E2');
    await escape.getByRole('radio', { name: /SimpleImputer/ }).check();
    await escape.getByRole('button', { name: 'Submit answer' }).click();

    // Both solved: the server closes CHALLENGE early for everyone.
    for (const page of pages) {
      await expect(phaseOf(page)).toHaveText('Discussion', { timeout: 15_000 });
      await expect(page.getByText('2/10 solved · 8 to escape')).toBeVisible();
    }

    // ---- Reload mid-round keeps the same server state ----
    await town[2]!.reload();
    await expect(phaseOf(town[2]!)).toHaveText(/Discussion|Voting/);
    await expect(town[2]!.getByText('2/10 solved · 8 to escape')).toBeVisible();

    // ---- VOTING: everyone votes, voting closes early ----
    for (const page of pages) await expect(phaseOf(page)).toHaveText('Voting', { timeout: 15_000 });
    const target = pages[3]!;
    for (const page of pages) {
      const choice = page === target ? 'Host' : 'Guest 3';
      await page.getByLabel(choice, { exact: true }).check();
      await page.getByRole('button', { name: 'Cast vote' }).click();
      await page.getByRole('button', { name: 'Confirm vote' }).click();
      if (page !== pages[3]) await expect(page.getByText(`You voted for ${choice}`)).toBeVisible();
    }
    for (const page of pages) {
      await expect(phaseOf(page)).toHaveText('Round results', { timeout: 10_000 });
      await expect(page.getByText(/Suspicion vote recorded/)).toBeVisible();
    }
    const duplicate = await privateRequest(pages[0]!, '/votes', 'POST', { round: 1, candidate_player_id: snaps[1]!.body.me.player_id });
    expect(duplicate.status).toBe(409);

    // ---- Round 2 begins for everyone; an outdated tab cannot act on round 1 ----
    for (const page of pages) await expect(page.getByText('Round 2 of 5')).toBeVisible({ timeout: 15_000 });
    const stale = await privateRequest(mafia, '/sabotage', 'POST', { round: 1, action: 'REDUCE_TIME' });
    expect([stale.status, stale.body.error.code]).toEqual([409, 'STALE_STATE']);

    // ---- Close a tab entirely, then reconnect to the same seat from the home page ----
    const leaver = pages[2]!;
    const before = await privateRequest(leaver, '/game');
    await leaver.close();
    const reopened = await contexts[2]!.newPage();
    await reopened.goto('/');
    await reopened.getByRole('button', { name: 'Rejoin as Guest 2' }).click();
    await expect(reopened.getByRole('heading', { name: 'Your role', exact: true })).toBeVisible();
    await reopened.getByRole('button', { name: 'Continue to game' }).click();
    await expect(reopened.getByText('Round 2 of 5')).toBeVisible();
    const after = await privateRequest(reopened, '/game');
    expect(after.body.me).toEqual(before.body.me);
    expect(after.body.players).toHaveLength(4);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
