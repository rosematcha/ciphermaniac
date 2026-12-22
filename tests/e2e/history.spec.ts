import { expect, type Page, test } from '@playwright/test';

/** Eight majors, enough for the chart; the newest is the one with fixtures. */
const events = [
  ...Array.from({ length: 7 }, (_, index): [string, number] => [
    `2025-0${index + 1}-10, Regional Championship City${index}`,
    1000
  ]),
  ['2026-06-12, International Championship New Orleans', 1000]
];
const majors = events.map((_, index) => [index, 100 + index]);

/** History isn't in the fixtures, so every other test runs as a release without it does. */
async function serveHistory(page: Page, file: string, id: string, entry: object): Promise<void> {
  const body = { schemaVersion: 1, events, entries: { [id]: entry } };
  await page.route(`**/history/${file}.json`, route => route.fulfill({ json: body }));
}

/** Distance from the nav down to an element. */
const underNav = (page: Page, selector: string) =>
  page.evaluate(target => {
    const nav = document.querySelector('.topnav')!.getBoundingClientRect().bottom;
    return document.querySelector(target)!.getBoundingClientRect().top - nav;
  }, selector);

test('a History row lands on Copies per deck once its report is in, and Back returns to the row @mobile', async ({
  page
}, testInfo) => {
  await page.setViewportSize({ width: testInfo.project.name === 'mobile' ? 390 : 1024, height: 500 });
  await serveHistory(page, 'MEG', '114', {
    majors,
    rows: [{ key: 'format:rspk', decks: 90, pct: 42.9, copies: [1], with: [{ name: 'Bombtar' }] }]
  });
  await page.route('**/rspk/master.json', async route => {
    await page.waitForTimeout(700);
    await route.continue();
  });
  await page.goto('/cards/MEG/114', { waitUntil: 'load' });
  const row = page.locator('[data-history-row="format:rspk"]');
  await expect(row).toContainText('RS-PK');
  await expect(row).toContainText('43% of decks, usually 1 copy');
  await row.scrollIntoViewIfNeeded();
  const left = await page.evaluate(() => window.scrollY);

  await row.click();
  await expect(page).toHaveURL(/\?scope=rspk$/);
  await expect(page.locator('.card-section[aria-busy="true"]')).toContainText('Copies per deck');
  await expect(page.getByRole('heading', { name: 'Copies per deck' })).toBeFocused();
  await expect.poll(() => underNav(page, '.card-page-right > .card-section')).toBeCloseTo(12, 0);

  await page.goBack();
  await expect(row).toBeFocused();
  await expect(row).toBeInViewport();
  expect(Math.abs((await page.evaluate(() => window.scrollY)) - left)).toBeLessThanOrEqual(1);

  await page.goForward();
  await expect(page.getByRole('heading', { name: 'Copies per deck' })).toBeFocused();
  await expect.poll(() => underNav(page, '.card-page-right > .card-section')).toBeCloseTo(12, 0);
});

/** Opens RS-PK from its row with the report held back; `release` lets it in, with figures of its own. */
async function chooseSlowReport(page: Page) {
  await page.setViewportSize({ width: 1024, height: 500 });
  await serveHistory(page, 'MEG', '114', { majors: [], rows: [{ key: 'format:rspk', decks: 90, pct: 42.9 }] });
  let release = () => {};
  const held = new Promise<void>(resolve => {
    release = resolve;
  });
  await page.route('**/rspk/master.json', async route => {
    const report = await (await route.fetch()).json();
    await held;
    await route.fulfill({ json: { ...report, items: report.items.map((item: object) => ({ ...item, found: 1569 })) } });
  });
  await page.goto('/cards/MEG/114', { waitUntil: 'load' });
  await page.locator('[data-history-row="format:rspk"]').click();
  await expect(page.locator('.card-section[aria-busy="true"]')).toBeVisible();
  return async () => {
    release();
    await expect(page.locator('main')).toContainText('12.3%');
  };
}

test('a reader who scrolls while the report loads keeps their place', async ({ page }) => {
  const release = await chooseSlowReport(page);
  await page.mouse.wheel(0, -40);
  await page.waitForTimeout(300);
  const place = await page.evaluate(() => window.scrollY);
  await release();
  await page.waitForTimeout(600);
  expect(await page.evaluate(() => window.scrollY)).toBe(place);
  await expect(page.getByRole('heading', { name: 'Copies per deck' })).not.toBeFocused();
});

test('a report that takes too long no longer moves the page', async ({ page }) => {
  await page.clock.install();
  const release = await chooseSlowReport(page);
  await page.clock.runFor(11_000);
  const place = await page.evaluate(() => window.scrollY);
  await release();
  await page.clock.runFor(1000);
  expect(await page.evaluate(() => window.scrollY)).toBe(place);
  await expect(page.getByRole('heading', { name: 'Copies per deck' })).not.toBeFocused();
});

test('the majors chart opens the bar picked last, by pointer or keys', async ({ page }) => {
  await serveHistory(page, 'MEG', '114', { majors, rows: [] });
  const item = { name: 'Boss’s Orders', set: 'MEG', number: '114', found: 10, total: 100, pct: 10 };
  await page.route('**/2026-06-12*/*/master.json', route =>
    route.fulfill({ json: { deckTotal: 100, items: [{ ...item, dist: [{ copies: 1, players: 10, percent: 100 }] }] } })
  );
  await page.goto('/cards/MEG/114', { waitUntil: 'load' });
  const chart = page.locator('.hx-majors');
  const header = chart.locator('.hx-place');
  await expect(header).toContainText('up to 11% of decks');
  const slider = chart.getByRole('slider', { name: 'Major' });
  await slider.scrollIntoViewIfNeeded();
  const box = (await slider.boundingBox())!;
  await page.mouse.move(box.x + 2, box.y + 20);
  await expect(header).toHaveAttribute('href', /2025-01-10/);
  await page.mouse.move(box.x + box.width - 2, box.y + 20);
  await expect(header).toHaveAttribute('href', /2026-06-12/);
  await page.mouse.move(2, 2);
  await expect(header).toContainText('up to 11% of decks');

  // The slider rests on the newest major: the first arrow picks it, the next moves.
  await slider.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(header).toHaveAttribute('href', /2026-06-12/);
  await page.keyboard.press('ArrowLeft');
  await expect(header).toHaveAttribute('href', /2025-07-10/);
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/scope=2026-06-12/);
  await expect(page.getByRole('heading', { name: 'Copies per deck' })).toBeFocused();
});

test('a deck’s History row opens its cards there, and Back returns to the row on History', async ({ page }) => {
  await serveHistory(page, 'decks', 'dragapult', {
    majors: [
      [6, 50],
      [7, 90]
    ],
    rows: []
  });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  // RS-PK has no Dragapult, so the page shows Standard's, and has to find it again on Back.
  await page.goto('/archetypes/Dragapult?scope=rspk', { waitUntil: 'load' });
  await expect(page.locator('.archive-banner')).toHaveText('Not in this report. Showing Online events.');
  await page.getByRole('tab', { name: 'History' }).click();
  const row = page.locator('[data-history-row^="2026-06-12"]');
  await expect(row).toContainText('New Orleans');
  await expect(row).toContainText('9%');
  await row.click();
  await expect(page).toHaveURL(/\/archetypes\/Dragapult\?scope=2026-06-12/);
  const cards = page.getByRole('tab', { name: 'All cards' });
  await expect(cards).toBeFocused();
  await expect(cards).toHaveAttribute('aria-selected', 'true');
  await page.goBack();
  await expect(page.getByRole('tab', { name: 'History' })).toHaveAttribute('aria-selected', 'true');
  await expect(row).toBeFocused();
  await expect(page).toHaveURL(/\/archetypes\/Dragapult\?scope=rspk&tab=history$/);
  await page.goForward();
  await expect(cards).toBeFocused();
  await expect(cards).toHaveAttribute('aria-selected', 'true');
  expect(errors).toEqual([]);

  // The address opens History by itself.
  await page.goto('/archetypes/Dragapult?tab=history', { waitUntil: 'load' });
  await expect(page.getByRole('tab', { name: 'History' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.hx-panel')).toBeVisible();
});

test('without the files there is no History', async ({ page }) => {
  await page.goto('/cards/MEG/114', { waitUntil: 'load' });
  await expect(page.getByRole('heading', { name: 'Played in' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'History' })).toHaveCount(0);
  await page.goto('/archetypes/Dragapult?tab=history', { waitUntil: 'load' });
  await expect(page.getByRole('tab', { name: 'All cards' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tab', { name: 'History' })).toHaveCount(0);
});
