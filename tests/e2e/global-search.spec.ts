/**
 * Global search in the top nav, against the fixture dataset.
 *
 * Desktop drives the inline field from the keyboard; the phone project opens
 * the bottom sheet from the nav button, since phones have no `/` key to press.
 */

import { expect, type Page, test } from '@playwright/test';
import { localOnly } from '../__utils__/localOnly.ts';

test.beforeEach(async ({ page }) => {
  await page.route('**/*', localOnly());
});

async function gotoHome(page: Page): Promise<void> {
  await page.goto('/', { waitUntil: 'load' });
  await page.locator('main').first().waitFor({ state: 'attached', timeout: 15_000 });
}

test('slash focuses the box and Enter opens the top archetype', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'phones open the search sheet instead');
  const playerIndex: string[] = [];
  page.on('request', r => {
    if (r.url().includes('/players/index')) {
      playerIndex.push(r.url());
    }
  });
  await gotoHome(page);
  const box = page.getByRole('combobox', { name: /Search cards/ });
  await expect(box).toBeVisible();
  expect(playerIndex, 'players index must not load with the page').toEqual([]);

  await page.locator('body').press('/');
  await expect(box).toBeFocused();
  await box.fill('Dragapult');

  const results = page.getByRole('listbox', { name: 'Search results' });
  await expect(results.getByRole('group', { name: 'Archetypes' })).toBeVisible();
  await expect(results.getByRole('option').first()).toContainText('Dragapult');
  await expect(results.getByRole('option').first()).toHaveAttribute('aria-selected', 'true');

  await box.press('Enter');
  await expect(page).toHaveURL(/\/archetypes\/Dragapult(\?|$)/);
});

test('Enter right after typing opens the match for the full query', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'desktop field only');
  await gotoHome(page);
  const box = page.getByRole('combobox', { name: /Search cards/ });
  await box.click();
  await box.fill('Slowking');
  await expect(page.getByRole('option').first()).toContainText('Slowking');
  // Faster than the debounce: the list on screen is still for "Slowking".
  await box.fill('Dragapult');
  await box.press('Enter');
  await expect(page).toHaveURL(/\/archetypes\/Dragapult(\?|$)/);
});

test('a rotated card is found through the archive and opens its page', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'desktop field only');
  await gotoHome(page);
  const box = page.getByRole('combobox', { name: /Search cards/ });
  await box.click();
  await box.fill('Gardevoir ex');
  const option = page.getByRole('option').first();
  await expect(option).toContainText('Gardevoir ex');
  await expect(option).toContainText(/SVI 086 · last major/);
  await box.press('Enter');
  await expect(page).toHaveURL(/\/cards\/SVI\/086(\?|$)/);
});

test('a tool is found by another word for it, and Enter opens it', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'desktop field only');
  await gotoHome(page);
  const box = page.getByRole('combobox', { name: /Search cards/ });
  await box.click();
  await box.fill('prize money');
  await expect(page.getByRole('group', { name: 'Pages' }).getByRole('option')).toHaveText(['Earnings']);
  await box.press('Enter');
  await expect(page).toHaveURL(/\/tools\/earnings$/);
});

test("search's code failing to load keeps a tool's unfinished work, and search says so", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'desktop field only');
  let blocked = true;
  let fail = () => {};
  const edited = new Promise<void>(resolve => {
    fail = resolve;
  });
  await page.route('**/assets/*.js', async route => {
    const response = await route.fetch();
    // Chunks are named by hash alone, so the ranking's is known by a string only it holds.
    if (blocked && (await response.text()).includes('last major ')) {
      await edited;
      return route.abort();
    }
    return route.fulfill({ response });
  });
  let loads = 0;
  page.on('load', () => loads++);
  await page.goto('/tools/tier-list', { waitUntil: 'load' });
  const field = page.locator('main [contenteditable]').first();
  await field.fill('My list');
  const status = page.locator('.gsearch').getByRole('status');
  const box = page.getByRole('combobox', { name: /Search cards/ });
  await box.click();
  await box.fill('Dragapult');
  await expect(status).toHaveText('Loading');
  fail();
  await expect(status).toHaveText("Search didn't load. Reload the page.");
  await expect(page.locator('.gsearch-empty')).toHaveText("Search didn't load. Reload the page.");
  await expect(field).toHaveText('My list');
  expect(loads, 'a failed search must not reload the page').toBe(1);

  blocked = false;
  await page.reload();
  await box.click();
  await box.fill('Dragapult');
  await expect(status).toHaveText(/^\d+ results?$/);
});

test('search tells screen readers the outcome, and never "No matches" while it is still ranking', async ({
  page
}, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'desktop field only');
  await gotoHome(page);
  const box = page.getByRole('combobox', { name: /Search cards/ });
  const status = page.locator('.gsearch').getByRole('status');
  await box.click();
  await box.fill('Dragapult');
  await expect(status).toHaveText(/^\d+ results?$/);
  await box.fill('');
  await expect(status).toHaveText('');
  const said = await status.evaluateHandle(region => {
    const texts: string[] = [];
    new MutationObserver(() => texts.push(region.textContent ?? '')).observe(region, {
      subtree: true,
      childList: true,
      characterData: true
    });
    return texts;
  });
  await box.fill('Dragapult');
  await expect(status).toHaveText(/^\d+ results?$/);
  expect(await said.jsonValue()).not.toContain('No matches');
  await box.fill('zzzzqq');
  await expect(status).toHaveText('No matches');
});

test('Escape clears and closes the results', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'desktop field only');
  await gotoHome(page);
  const box = page.getByRole('combobox', { name: /Search cards/ });
  await box.click();
  await box.fill('Dragapult');
  await expect(page.getByRole('listbox', { name: 'Search results' })).toBeVisible();
  await box.press('Escape');
  await expect(box).toHaveValue('');
  await expect(page.getByRole('listbox', { name: 'Search results' })).toHaveCount(0);
});

test('the phone nav opens search in a sheet @mobile', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'phone layout only');
  await gotoHome(page);
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'Search' });
  await expect(sheet).toBeVisible();
  const box = sheet.getByRole('combobox');
  await expect(box).toBeFocused();
  await box.fill('Dragapult');
  await sheet.getByRole('option').first().click();
  await expect(page).toHaveURL(/\/archetypes\/Dragapult(\?|$)/);
  await expect(sheet).toHaveCount(0);
});
