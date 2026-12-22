/** What a Matchups link waits for, with the per-deck files the daily job publishes. */

import { expect, type Page, test } from '@playwright/test';
import { localOnly } from '../__utils__/localOnly.ts';

const MAJORS = ['2026-06-12, International Championship New Orleans', '2026-05-30, Regional Championship Milwaukee'];
const majors = MAJORS.map(key => [key, `/releases/v1/events/${key}/aaaaaaaaaaaa`, 'dragapult']);
const totals = {
  schemaVersion: 1,
  majors,
  online: { decks: 100, opponents: [['Crustle', 20, 1, 1, 0, 0]] },
  live: { decks: 100, opponents: [['Crustle', 20, 1, 3, 1, 0]] }
};
const lists = {
  schemaVersion: 1,
  tags: ['winner', 'top2', 'top4', 'top8'],
  archetypes: ['Dragapult'],
  events: [['0123456789abcdef01234567', 'Event', '2026-06-12', 64]],
  cards: [['Iono', 'PAL', '185', 'trainer']],
  decks: [['Mew', 'US', 1, 0, 0, 0b1111, [0, 4]]],
  ids: [0]
};

/** Serve the deck's files, holding the card names until the returned call; `asked` collects every data path. */
async function serve(page: Page) {
  const asked: string[] = [];
  let sendNames = () => {};
  const names = new Promise<void>(resolve => {
    sendNames = resolve;
  });
  await page.route('**/*', localOnly());
  page.on('request', request => asked.push(decodeURIComponent(new URL(request.url()).pathname)));
  await page.route('**/archetypes/Dragapult/matchups.json', route => route.fulfill({ json: totals }));
  await page.route('**/archetypes/Dragapult/lists.json', route =>
    route.fulfill({ json: { schemaVersion: 1, majors, online: lists, live: [lists, lists] } })
  );
  await page.route('**/rounds.json', route =>
    route.fulfill({ json: { schemaVersion: 1, opponents: ['Crustle'], rounds: [[0, 0, 1]] } })
  );
  await page.route('**/card-synonyms-slim.json', async route => {
    await names;
    await route.fallback();
  });
  return { asked, sendNames: () => sendNames() };
}

const record = (page: Page) => page.getByRole('row', { name: /^Crustle/ }).locator('.mx-rec');
const count = (asked: string[], file: string) => asked.filter(path => path.endsWith(file)).length;

test('a Matchups link shows its table and menu without the card names @mobile', async ({ page }) => {
  const { asked, sendNames } = await serve(page);
  await page.goto('/archetypes/Dragapult?tab=matchups');
  await expect(record(page)).toHaveText(/\b4-2-1\b/);
  await expect(page.getByRole('combobox', { name: 'Venue' }).locator('option:checked')).toHaveText(
    'Online + in person'
  );
  expect(count(asked, '/rounds.json'), 'only a filter recounts rounds').toBe(0);
  expect(count(asked, '/tournaments.json'), 'the app uses the preloaded event list').toBe(1);

  await page.getByRole('tab', { name: 'All cards' }).click();
  await expect(page.locator('.card-tile-name')).toHaveCount(0);
  sendNames();
  await expect(page.locator('.card-tile-name').first()).toBeVisible();
});

test("the table stays as it is when the deck's report lands", async ({ page }) => {
  const { sendNames } = await serve(page);
  await page.goto('/archetypes/Dragapult?tab=matchups');
  await expect(record(page)).toHaveText(/\b4-2-1\b/);
  await record(page).evaluate(row => row.setAttribute('data-drawn', 'first'));
  const cost = page.locator('.arche-fig', { hasText: 'Typical list' }).locator('.skeleton');
  await expect(cost).toBeVisible();
  sendNames();
  await expect(cost).toHaveCount(0);
  await expect(record(page)).toHaveAttribute('data-drawn', 'first');
});

test('opening the finish menu starts the rounds a pick recounts', async ({ page }) => {
  const { asked, sendNames } = await serve(page);
  sendNames();
  await page.goto('/archetypes/Dragapult?tab=matchups');
  await expect(record(page)).toHaveText(/\b4-2-1\b/);
  await page.getByRole('combobox', { name: 'Finish' }).focus();
  await expect.poll(() => count(asked, '/rounds.json')).toBe(3);
  await page.getByRole('combobox', { name: 'Finish' }).selectOption({ label: 'Winners' });
  await expect(record(page)).toHaveText(/\b3-0-0\b/);
  expect(count(asked, '/rounds.json')).toBe(3);
});
