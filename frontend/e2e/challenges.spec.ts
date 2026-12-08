import { expect, test } from '@playwright/test';
import type { Browser, BrowserContext, Page } from '@playwright/test';

/*
 * Challenge phase QA (tracker CM-14-GA-2) in four real browser sessions against
 * the real backend and PostgreSQL:
 *  - every browser sees a teammate's wrong-answer penalty (shared timer, -15 s notice);
 *  - reloading in the MIDDLE of the challenge phase keeps progress, tries and the timer;
 *  - answers ignore capitals and compare numbers by value;
 *  - no server response ever contains answer keys.
 *
 * Runs in Chromium by default. For the cross-browser pass, set PW_BROWSER=firefox or
 * webkit, or PW_CHANNEL=msedge / chrome, and PW_VIEWPORT=360x740 for phone width
 * (see playwright.config.ts and docs/QA_CHECKLIST.md).
 */

const API = 'http://127.0.0.1:18000';

type Viewport = { width: number; height: number } | null;

async function setUpRoom(browser: Browser, viewport: Viewport): Promise<{ contexts: BrowserContext[]; pages: Page[] }> {
  // Manually created contexts don't inherit `use` options, so pass the viewport (PW_VIEWPORT) through.
  const contexts = await Promise.all(
    Array.from({ length: 4 }, () => browser.newContext(viewport ? { viewport } : {})),
  );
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
  return { contexts, pages };
}

/** Collects every challenge/game/answer response body a page receives from the API. */
function recordApiResponses(page: Page, into: Promise<string>[]) {
  page.on('response', (response) => {
    if (response.url().startsWith(API) && /\/(challenges|answers|game)(\?|$)/.test(response.url())) {
      into.push(response.text().catch(() => ''));
    }
  });
}

async function secondsRemaining(page: Page): Promise<number> {
  return page.evaluate(async (base) => {
    const seat = JSON.parse(sessionStorage.getItem('codemafia.seat')!);
    const response = await fetch(`${base}/api/sessions/${seat.roomCode}/challenges`, {
      headers: { Authorization: `Bearer ${seat.playerToken}` },
      cache: 'no-store',
    });
    return (await response.json()).seconds_remaining as number;
  }, API);
}

/*
 * B9 (Dec 8): rewritten for the redo's challenge screen (multiple-choice buttons and number
 * boxes, shared team tries). The FIVE checks of the team's original test are all kept:
 *   1. a wrong answer costs everyone 15 s, and every browser is told;
 *   2. reloading in the middle of the challenge phase keeps progress, tries and the timer;
 *   3. the answer rule (numbers by value; the redo's 1 try per player, shared team tries);
 *   4. a correct answer counts for everyone, and solving both closes the phase early;
 *   5. no response ever contains answer keys, and open challenges never show the right
 *      answer or the explanation.
 * Round-1 pair: C1 = number (answer 6), E2 = multiple choice (answer B, SimpleImputer).
 */
const phaseOf = (page: Page) => page.getByTestId('game-phase');
const card = (page: Page, label: string) => page.locator(`#challenge-${label}`);

async function answerNumber(page: Page, label: string, answer: string) {
  const challenge = card(page, label);
  await challenge.getByLabel(/Your answer/).fill(answer);
  await challenge.getByRole('button', { name: 'Submit answer' }).click();
}

async function answerChoice(page: Page, label: string, option: RegExp) {
  const challenge = card(page, label);
  await challenge.getByRole('radio', { name: option }).check();
  await challenge.getByRole('button', { name: 'Submit answer' }).click();
}

test('challenge phase: shared penalty, mid-round reload, answer rule, shared progress and no key leaks', async ({ browser, viewport }) => {
  test.setTimeout(120_000);
  const responses: Promise<string>[] = [];
  const { contexts, pages } = await setUpRoom(browser, viewport);
  try {
    for (const page of pages) recordApiResponses(page, responses);
    const [first, second, third] = pages as [Page, Page, Page, Page];

    // ---- CHALLENGE opens for everyone, with the rules line and both cards ----
    for (const page of pages) {
      await expect(phaseOf(page)).toHaveText('Challenges', { timeout: 15_000 });
      await expect(page.getByText(/Each player gets one try per challenge/)).toBeVisible();
      await expect(card(page, 'C1')).toBeVisible();
      await expect(card(page, 'E2')).toBeVisible();
    }

    // ---- 1. A wrong answer cuts the SHARED timer: every browser is told ----
    const before = await secondsRemaining(first);
    await answerNumber(first, 'C1', '5');
    await expect(card(first, 'C1').getByText('Not quite. The team lost 15 seconds.')).toBeVisible();
    for (const page of pages) {
      await expect(page.getByText('−15 s: a wrong answer cost the team time.')).toBeVisible();
    }
    const after = await secondsRemaining(second);
    expect(before - after).toBeGreaterThanOrEqual(14); // 15 s penalty, minus a second of real time at most

    // ---- 2. Reload in the middle of the challenge phase keeps the server's state ----
    await first.reload();
    await expect(phaseOf(first)).toHaveText('Challenges');
    await expect(card(first, 'C1').getByText('2 team tries left')).toBeVisible();
    expect(await secondsRemaining(first)).toBeLessThanOrEqual(after);

    // ---- 3. The answer rule: 1 try per player (still true after the reload)... ----
    await expect(card(first, 'C1').getByText('You used your try. A teammate has to answer this one.')).toBeVisible();
    await expect(card(first, 'C1').getByRole('button', { name: 'Submit answer' })).toHaveCount(0);
    // ...and numbers are compared by value (" 6.0 " is 6).
    await answerNumber(second, 'C1', ' 6.0 ');
    await expect(card(second, 'C1').getByText('Correct! +1 toward your escape.')).toBeVisible();

    // ---- 4. A correct answer counts for everyone; both solved closes CHALLENGE early ----
    await answerChoice(third, 'E2', /SimpleImputer/);
    await expect(card(third, 'E2').getByText('Correct! +1 toward your escape.')).toBeVisible();
    for (const page of pages) {
      await expect(phaseOf(page)).toHaveText('Discussion', { timeout: 15_000 });
      await expect(page.getByText('2/10 solved · 8 to escape')).toBeVisible();
    }

    // ---- 5. No response ever contained an answer key; open challenges never revealed one ----
    const bodies = await Promise.all(responses);
    expect(bodies.length).toBeGreaterThan(8);
    for (const body of bodies) {
      expect(body).not.toContain('accepted_answers');
      expect(body).not.toContain('answer_key');
      let parsed: unknown;
      try {
        parsed = JSON.parse(body);
      } catch {
        continue;
      }
      const cards = (parsed as { challenges?: { status: string; correct_answer?: unknown; explanation?: unknown }[] })
        .challenges ?? [];
      for (const c of cards) {
        if (c.status === 'OPEN') {
          expect(c.correct_answer ?? null).toBeNull();
          expect(c.explanation ?? null).toBeNull();
        }
      }
    }
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
