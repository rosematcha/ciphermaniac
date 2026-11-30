import { type BrowserContext, expect, type Page, test } from '@playwright/test';

const PICK = "Boss's Orders (MEG 114) makes the top cut";

/**
 * A second Draft page in the same browser, on the first page's event. The first page saves its event only
 * once the route renders, after load, so without the wait and the copy the second could deal its own.
 */
async function secondPage(page: Page, context: BrowserContext): Promise<Page> {
  await page.waitForFunction(() => localStorage.getItem('draft-prototype-v6') !== null);
  const saved = await page.evaluate(() => localStorage.getItem('draft-prototype-v6') ?? '');
  const other = await context.newPage();
  await other.addInitScript(value => localStorage.setItem('draft-prototype-v6', value), saved);
  await other.goto('/tools/draft');
  return other;
}

/** Pairs and starts round 1. The replay button ignores a press for a moment after each step, so Start retries. */
async function startRound1(page: Page) {
  await page.getByRole('button', { name: 'Pair round 1' }).click();
  const start = page.getByRole('button', { name: 'Start round 1' });
  await expect(start).toBeVisible();
  await expect(async () => {
    if (await start.isVisible()) {
      await start.click();
    }
    await expect(start).toBeHidden({ timeout: 500 });
  }).toPass();
}

test('a card pick opens in a dialog, places, and shows in My picks', async ({ page }) => {
  await page.goto('/tools/draft');
  await page.getByRole('tab', { name: 'Cards' }).click();
  const tile = page.getByRole('button', { name: `Pick: ${PICK}` });
  await expect(tile).toHaveAccessibleName(/In \d+% of lists, pays ×1\.10 on a hit$/);
  await tile.click();

  const dialog = page.getByRole('dialog', { name: 'Your pick' });
  await expect(dialog).toContainText(PICK);
  await dialog.getByRole('button', { name: 'Place pick' }).click();
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(dialog).toBeHidden();
  await expect(tile).toBeFocused();

  await page.getByRole('tab', { name: 'My picks' }).click();
  await expect(page.getByRole('cell', { name: PICK })).toBeVisible();
});

test('a card receipt shows the pick that was saved, even if the form changes while it saves', async ({ page }) => {
  await page.goto('/tools/draft');
  await page.getByRole('tab', { name: 'Cards' }).click();
  await page.getByRole('button', { name: `Pick: ${PICK}` }).click();
  const dialog = page.getByRole('dialog', { name: 'Your pick' });

  // Hold the draft's save lock, so the pick waits while the form changes under it.
  await page.evaluate(
    () =>
      new Promise<void>(held => {
        void navigator.locks.request(
          'draft-prototype-v6',
          () =>
            new Promise<void>(release => {
              Object.assign(window, { releaseDraft: release });
              held();
            })
        );
      })
  );
  await dialog.getByRole('button', { name: 'Place pick' }).click();
  await dialog.getByRole('button', { name: /^1 ×/ }).click();
  await dialog.getByRole('spinbutton', { name: 'Stake' }).fill('10');
  await page.evaluate(() => (window as unknown as { releaseDraft: () => void }).releaseDraft());

  await expect(dialog).toContainText('Pays at least 110 if it happens.');
  await expect(dialog).not.toContainText('exactly');
});

test('Show more moves focus to the first new card, so Tab carries on through the results', async ({ page }) => {
  await page.goto('/tools/draft');
  await page.getByRole('tab', { name: 'Cards' }).click();
  await page.getByRole('button', { name: /^Show \d+ more of/ }).press('Enter');
  await expect(page.getByRole('button', { name: /^Pick: / }).nth(30)).toBeFocused();
});

test('on a closed board, Show more still moves focus to the first new card', async ({ page }) => {
  await page.goto('/tools/draft');
  await startRound1(page);
  await page.getByRole('tab', { name: 'Cards' }).click();
  await expect(page.getByText('Closed when round 1 started')).toBeVisible();
  await page.getByRole('button', { name: /^Show \d+ more of/ }).press('Enter');
  await expect(page.getByRole('button', { name: /^Pick: / }).nth(30)).toBeFocused();
});

test('Escape from a card pick whose tile closed meanwhile puts focus on the Cards tab', async ({ page, context }) => {
  await page.goto('/tools/draft');
  const other = await secondPage(page, context);
  const cards = page.getByRole('tab', { name: 'Cards' });
  await cards.click();
  await page.getByRole('button', { name: `Pick: ${PICK}` }).click();
  const dialog = page.getByRole('dialog', { name: 'Your pick' });
  await startRound1(other);
  await expect(dialog).toContainText('Closed when round 1 started');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(cards).toBeFocused();
});

test('a pick in another browser tab leaves focus on the Draft tab and the match pick', async ({ page, context }) => {
  await page.goto('/tools/draft');
  const other = await secondPage(page, context);
  const cards = page.getByRole('tab', { name: 'Cards' });
  await cards.click();
  await other.getByRole('button', { name: /^Pick \d+: Dragapult wins$/ }).click();
  await other.getByRole('button', { name: 'Place pick' }).click();
  await expect(other.getByRole('button', { name: 'Done' })).toBeVisible();
  await expect(cards).toBeFocused();

  // Pairing unlocks Matches, which must not replace the focused tab.
  await other.getByRole('button', { name: 'Pair round 1' }).click();
  await expect(page.getByRole('tab', { name: 'Matches' })).not.toHaveAttribute('aria-disabled', 'true');
  await expect(cards).toBeFocused();
  await page.getByRole('tab', { name: 'Matches' }).click();
  const seat = page.getByRole('button', { name: /wins table/ }).first();
  await seat.focus();
  await other.getByRole('tab', { name: 'Matches' }).click();
  await other
    .getByRole('button', { name: /wins table/ })
    .first()
    .click();
  await other.getByRole('button', { name: 'Place pick' }).click();
  await expect(other.getByRole('button', { name: 'Done' })).toBeVisible();
  await expect(seat).toBeFocused();
});

test('when another tab reprices and then closes an open pick, focus follows the strip action', async ({
  page,
  context
}) => {
  await page.goto('/tools/draft');
  const other = await secondPage(page, context);
  const yes = /^Yes \d+: .+ makes the top 8$/;
  await page.getByRole('tab', { name: 'Players' }).click();
  await page.getByRole('button', { name: yes }).first().click();
  await page.getByRole('button', { name: 'Place pick' }).focus();

  await other.getByRole('tab', { name: 'Players' }).click();
  await other.getByRole('button', { name: yes }).first().click();
  await other.getByRole('button', { name: 'Place pick' }).click();
  await expect(page.getByRole('button', { name: 'Use the new price' })).toBeFocused();

  await other.getByRole('button', { name: 'Done' }).click();
  await startRound1(other);
  await expect(page.getByRole('status').filter({ hasText: 'Reopens when round 1 finishes' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Cancel' })).toBeHidden();
});

test('handing focus to a closed strip never scrolls the page', async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 500 });
  await page.goto('/tools/draft');
  const other = await secondPage(page, context);
  await page.getByRole('tab', { name: 'Players' }).click();
  await page
    .getByRole('button', { name: /^Yes \d+: .+ makes the top 8$/ })
    .first()
    .click();
  // Safari leaves a tapped button unfocused, so focus sits on the body with the page scrolled to the top.
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    window.scrollTo(0, 0);
  });
  await startRound1(other);
  await expect(page.getByRole('button', { name: 'Cancel' })).toBeFocused();
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});
