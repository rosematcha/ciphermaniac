import { expect, type Page, type Route, test } from '@playwright/test';

/** Opens a page whose `file` fails, sees it say so, then asks again once `answer` is there to give. */
async function failThenRetry(page: Page, path: string, file: string, answer = (route: Route) => route.fallback()) {
  let down = true;
  await page.route(file, route => (down ? route.fulfill({ status: 503, body: 'down' }) : answer(route)));
  await page.goto(path);
  const failed = page.locator('main').getByRole('heading', { name: 'Something went wrong' });
  await expect(failed).toBeVisible();
  down = false;
  await page.locator('main').getByRole('button', { name: 'Try again' }).click();
  await expect(failed).toHaveCount(0);
}

test('home and Archetypes say so when the decks fail, and ask again @mobile', async ({ page }) => {
  for (const path of ['/', '/archetypes']) {
    await failThenRetry(page, path, '**/archetypes/index.json');
    await expect(
      page
        .locator('.arche-gallery')
        .getByRole('link', { name: /Dragapult/ })
        .first()
    ).toBeVisible();
  }
});

test('Recent majors says so when the event list fails, and asks again', async ({ page }) => {
  await failThenRetry(page, '/', '**/tournaments.json');
  await expect(page.locator('.home-major').filter({ hasText: 'New Orleans' })).toBeVisible();
});

test('Trends says so when a file fails, and asks again', async ({ page }) => {
  await failThenRetry(page, '/trends', '**/trends.json');
  await expect(page.getByText('No online trend data yet.')).toBeVisible();
  await page.evaluate(() => localStorage.setItem('cm:trendsSource', 'majors'));
  await failThenRetry(page, '/trends', '**/majors-trends.json');
  await expect(page.getByText('Not enough major events.')).toBeVisible();
});

test('Compare players says so when a profile fails, and asks again', async ({ page }) => {
  await failThenRetry(page, '/players/compare?a=1272&b=999', '**/999/profile.json');
  await expect(page.locator('.compare-slot-name')).toHaveCount(2);
});

test('In Loving Memory says so when its files fail, and asks again @mobile', async ({ page }) => {
  const deck = { name: 'Lost Box', slug: 'lost', archetypeId: 1, listCount: 3, thumbnail: '', rotations: [] };
  const card = { name: 'Comfey', set: 'LOR', number: '079', category: 'pokemon', found: 3, pct: 100, dist: [] };
  await page.route('**/in-loving-memory/data/lost/master.json', route =>
    route.fulfill({ json: { deckTotal: 3, items: [card] } })
  );
  const index = (route: Route) => route.fulfill({ json: { archetypes: [deck] } });
  await failThenRetry(page, '/tools/in-loving-memory', '**/in-loving-memory/data/index.json', index);
  await expect(page.getByRole('radio', { name: /Lost Box/ })).toBeVisible();

  await failThenRetry(page, '/tools/in-loving-memory?a=lost', '**/in-loving-memory/data/lost/master.json', route =>
    route.fulfill({ json: { deckTotal: 3, items: [card] } })
  );
  await expect(page.locator('.ilm-card-name')).toHaveText('Comfey');
});
