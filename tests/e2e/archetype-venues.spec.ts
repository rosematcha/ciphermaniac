/**
 * The online archetype page's venue menu: online and in person together
 * or either alone, shared by its three tabs, over a fixture of two majors beside the online window.
 */

import { expect, type Page, test } from '@playwright/test';
import { localOnly } from '../__utils__/localOnly.ts';

const MAJORS = ['2026-06-12, International Championship New Orleans', '2026-05-30, Regional Championship Milwaukee'];

/** Dragapult's results against Crustle by list number (1 win, 0 loss, 2 tie). Every file counts its lists from 0. */
const ROUNDS: Record<string, [list: number, opponent: number, result: number][]> = {
  online: [
    [0, 0, 1],
    [1, 0, 0]
  ],
  [MAJORS[0]]: [
    [0, 0, 1],
    [0, 0, 2],
    [1, 0, 1]
  ],
  [MAJORS[1]]: [
    [0, 0, 0],
    [1, 0, 1]
  ]
};

const listIndex = (online: boolean) => ({
  schemaVersion: 1,
  tags: ['winner', 'top2', 'top4', 'top8'],
  archetypes: ['Dragapult'],
  events: [[online ? '0123456789abcdef01234567' : 'labs:1', 'Event', '2026-06-12', 64]],
  cards: [
    ['Iono', 'PAL', '185', 'trainer'],
    ["Boss's Orders", 'MEG', '114', 'trainer']
  ],
  decks: [
    ['Mew', 'US', 1, 0, 0, 0b1111, [0, 4]],
    ['Kai', 'US', 9, 0, 0, 0, [0, 2, 1, 1]]
  ]
});

function answer(path: string): unknown {
  if (path.endsWith('/standard-lists.json')) {
    return { schemaVersion: 1, majors: MAJORS, credits: {} };
  }
  const source = MAJORS.find(major => path.includes(major)) ?? (path.includes('/online/') ? 'online' : null);
  if (source && path.endsWith('/lists.json')) {
    return listIndex(source === 'online');
  }
  if (source && /\/dragapult\/rounds\.json$/i.test(path)) {
    return { schemaVersion: 1, opponents: ['Crustle'], rounds: ROUNDS[source] };
  }
  if (source && source !== 'online' && path.endsWith('/archetypes/index.json')) {
    return [
      { name: 'dragapult', label: 'Dragapult', deckCount: 60, percent: 0.6, thumbnails: [] },
      { name: 'crustle', label: 'Crustle', deckCount: 40, percent: 0.4, thumbnails: [] }
    ];
  }
  return undefined;
}

/** Serve the majors beside the fixtures. A path `down` matches fails; returns every data path asked for. */
async function routeMajors(page: Page, down: () => RegExp | null = () => null, status = 500): Promise<string[]> {
  const asked: string[] = [];
  await page.route('**/*.json', route => {
    const path = decodeURIComponent(new URL(route.request().url()).pathname);
    asked.push(path);
    if (down()?.test(path)) {
      return route.fulfill({ status, body: 'boom' });
    }
    const json = answer(path);
    return json === undefined ? route.fallback() : route.fulfill({ json });
  });
  return asked;
}

test.beforeEach(async ({ page }) => {
  await page.route('**/*', localOnly());
});

const venueMenu = (page: Page) => page.getByRole('combobox', { name: 'Venue', exact: true });
const onScreen = (page: Page) => venueMenu(page).locator('option:checked');
const tab = (page: Page, name: string) => page.getByRole('tab', { name, exact: true });
const record = (page: Page) => page.getByRole('row', { name: /^Crustle/ }).locator('.mx-rec');
/** A record, whatever range follows it. */
const counts = (wins: string) => new RegExp(`\\b${wins}\\b`);

test('Matchups opens on Both, the sum of Online and In person @mobile', async ({ page }) => {
  await routeMajors(page);
  await page.goto('/archetypes/Dragapult?tab=matchups');
  await expect(onScreen(page)).toHaveText('Online + in person');
  await expect(record(page)).toHaveText(counts('4-2-1'));
  await expect(page.getByRole('columnheader').first()).toHaveText('Deck');
  const width = (await venueMenu(page).boundingBox())?.width;
  await venueMenu(page).selectOption({ label: 'Online only' });
  await expect(record(page)).toHaveText(counts('1-1-0'));
  expect((await venueMenu(page).boundingBox())?.width, 'a pick keeps the menu its size').toBe(width);
  await venueMenu(page).selectOption({ label: 'In person only' });
  await expect(record(page)).toHaveText(counts('3-1-1'));
  await expect(page.getByRole('columnheader', { name: 'vs all' }), 'a venue is not a filter').toHaveCount(0);
});

test("a finish keeps each event's own lists in every choice", async ({ page }) => {
  await routeMajors(page);
  await page.goto('/archetypes/Dragapult?tab=matchups');
  await venueMenu(page).waitFor();
  await page.getByRole('combobox', { name: 'Finish', exact: true }).selectOption({ label: 'Winners' });
  await expect(page.locator('.arche-chips-count')).toHaveText('3 of 6 lists');
  await expect(record(page)).toHaveText(counts('2-1-1'));
  await venueMenu(page).selectOption({ label: 'In person only' });
  await expect(page.locator('.arche-chips-count')).toHaveText('2 of 4 lists');
  await expect(record(page)).toHaveText(counts('1-1-1'));
});

test('All cards opens on Online, one pick carries across the tabs, and Both counts both', async ({ page }) => {
  const asked = await routeMajors(page);
  await page.goto('/archetypes/Dragapult');
  await expect(onScreen(page)).toHaveText('Online only');
  await expect(page.locator('.arche-chips-count')).toHaveCount(0);
  await tab(page, 'Lists').click();
  await expect(onScreen(page)).toHaveText('Online + in person');
  await expect(page.locator('.lists-head h2')).toContainText('Lists 6');
  expect(asked.filter(path => /rounds\.json$|\/events\/.*\/index\.json$/.test(path))).toEqual([]);

  await venueMenu(page).selectOption({ label: 'In person only' });
  await tab(page, 'Matchups').click();
  await expect(onScreen(page)).toHaveText('In person only');
  await expect(record(page)).toHaveText(counts('3-1-1'));
  await tab(page, 'All cards').click();
  await expect(onScreen(page)).toHaveText('In person only');
  const boss = page.locator('.card-tile', { hasText: "Boss's Orders" });
  await expect(boss).toContainText('2 / 4 decks');
  await venueMenu(page).selectOption({ label: 'Online + in person' });
  await expect(boss).toContainText('3 / 6 decks');
});

/** Give every report the same two decks, spelled as the addresses are. */
const routeNames = (page: Page) =>
  page.route('**/archetypes/index.json', route =>
    route.fulfill({
      json: ['Dragapult', 'Crustle'].map(name => ({ name, label: name, deckCount: 9, percent: 0.1, thumbnails: [] }))
    })
  );

test("an opponent's page opens without the filters of the deck before it", async ({ page }) => {
  await routeMajors(page);
  await routeNames(page);
  await page.route('**/Crustle/cards.json', route => route.fulfill({ json: { deckTotal: 9, items: [] } }));
  await page.goto('/archetypes/Dragapult?tab=matchups');
  const finish = page.getByRole('combobox', { name: 'Finish', exact: true });
  await venueMenu(page).waitFor();
  await finish.selectOption({ label: 'Winners' });
  await expect(record(page)).toHaveText(counts('2-1-1'));
  await page
    .getByRole('row', { name: /^Crustle/ })
    .getByRole('link')
    .click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Crustle');
  await expect(finish.locator('option:checked')).toHaveText('All finishes');
});

test('another format opens without the venue picked in the last', async ({ page }) => {
  await routeMajors(page);
  await routeNames(page);
  await page.goto('/archetypes/Dragapult?tab=matchups');
  await venueMenu(page).selectOption({ label: 'Online only' });
  await expect(record(page)).toHaveText(counts('1-1-0'));
  await page.locator('.t-selector-trigger').click();
  await page.getByRole('button', { name: /New Orleans Internationals/ }).click();
  await expect(record(page)).toHaveText(counts('2-0-1'));
  await tab(page, 'Lists').click();
  await expect(page.locator('.lists-head h2')).toContainText('Lists 2');
  await tab(page, 'All cards').click();
  await expect(page.locator('.card-tile-name').first()).toBeVisible();
});

test('a venue that fails to load is named, never counted as part of Both', async ({ page }) => {
  let down: RegExp | null = /Milwaukee.*\/rounds\.json$/;
  await routeMajors(page, () => down);
  await page.goto('/archetypes/Dragapult?tab=matchups');
  await expect(page.getByText("The in-person results didn't load.")).toBeVisible();
  await expect(page.locator('.mx-table')).toHaveCount(0);
  await page.getByRole('button', { name: 'Show online' }).click();
  await expect(onScreen(page)).toHaveText('Online only');
  await expect(record(page)).toHaveText(counts('1-1-0'));

  await venueMenu(page).selectOption({ label: 'Online + in person' });
  down = null;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(record(page)).toHaveText(counts('4-2-1'));
});

for (const status of [500, 404]) {
  test(`online lists answering ${status} leave a filtered Both unshown, not short`, async ({ page }) => {
    await routeMajors(page, () => /\/online\/.*\/lists\.json$/, status);
    await page.goto('/archetypes/Dragapult?tab=matchups');
    await expect(record(page)).toHaveText(counts('4-2-1'));
    await page.getByRole('combobox', { name: 'Finish', exact: true }).selectOption({ label: 'Winners' });
    await expect(page.getByText("The online results didn't load.")).toBeVisible();
    await expect(page.locator('.mx-table')).toHaveCount(0);
    await page.getByRole('button', { name: 'Show in person' }).click();
    await expect(record(page)).toHaveText(counts('1-1-1'));
  });
}

test('without the code that reads lists, Matchups never shows online alone as both', async ({ page }) => {
  await routeMajors(page);
  let gone = 0;
  await page.route('**/assets/*.js', async route => {
    const response = await route.fetch();
    const code = await response.text();
    const readsLists =
      !route.request().url().includes('/index-') && /matchups\.json/.test(code) && /lists\.json/.test(code);
    gone += readsLists ? 1 : 0;
    await (readsLists ? route.fulfill({ status: 404, body: '' }) : route.fulfill({ response }));
  });
  await page.goto('/archetypes/Dragapult?tab=matchups');
  await expect(page.getByText("The in-person results didn't load.")).toBeVisible();
  expect(gone).toBeGreaterThan(0);
  await expect(page.locator('.mx-table')).toHaveCount(0);
  await page.getByRole('button', { name: 'Show online' }).click();
  await expect(page.locator('.mx-table')).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Venue' }).locator('option:checked')).toHaveText('Online only');
});

test('History has no venue menu, and nothing to say about a venue that failed to load', async ({ page }) => {
  await routeMajors(page, () => /Milwaukee.*\/lists\.json$/);
  const entries = { dragapult: { majors: [[0, 60]], rows: [] } };
  await page.route('**/history/decks.json', route =>
    route.fulfill({ json: { schemaVersion: 1, events: [[MAJORS[0], 100]], entries } })
  );
  await page.goto('/archetypes/Dragapult?tab=lists');
  const notice = page.getByText("The in-person results didn't load.");
  await expect(notice).toBeVisible();
  await tab(page, 'History').click();
  await expect(page.locator('.hx-panel')).toContainText('New Orleans');
  await expect(venueMenu(page)).toBeHidden();
  await expect(notice).toHaveCount(0);
  await tab(page, 'Lists').click();
  await expect(notice).toBeVisible();
});

/** Both's opponents by `[decks at each major, decks online]`. The online index leaves the rare ones out. */
const FIELD: Record<string, [major: number, online: number]> = {
  Crustle: [10, 20],
  ...Object.fromEntries([9, 8, 7, 6, 5, 4].map(n => [`Deck ${n}`, [2, n]])),
  'Rare Hit': [10, 30],
  'Known Fringe': [1, 2],
  'Rare Fringe': [2, 5]
};
const FIELD_NAMES = Object.keys(FIELD);
const isRare = (name: string) => name.startsWith('Rare');
const isFringe = (name: string) => name.endsWith('Fringe');

/** Serve {@link FIELD}, holding the online lists back until the returned call answers them. */
async function holdOnlineLists(page: Page): Promise<(status: number) => void> {
  await routeMajors(page);
  const rounds = FIELD_NAMES.flatMap((name, i) => (isFringe(name) ? [1] : [1, 0]).map(result => [0, i, result]));
  await page.route('**/dragapult/rounds.json', route =>
    route.fulfill({ json: { schemaVersion: 1, opponents: FIELD_NAMES, rounds } })
  );
  await page.route('**/archetypes/index.json', route => {
    const online = /\/online\//.test(route.request().url());
    const listed = FIELD_NAMES.filter(name => !(online && isRare(name)));
    const entry = (label: string, deckCount: number) => ({
      name: label.toLowerCase().replace(' ', '_'),
      label,
      deckCount,
      percent: deckCount / 100,
      thumbnails: []
    });
    const others = listed.map(name => entry(name, FIELD[name][online ? 1 : 0]));
    return route.fulfill({ json: [entry('Dragapult', 10), ...others] });
  });
  let answerLists = (_status: number) => {};
  const answered = new Promise<number>(resolve => {
    answerLists = resolve;
  });
  await page.route(/\/online\/.*\/lists\.json$/, async route => {
    const status = await answered;
    const { decks, ...index } = listIndex(true);
    const rare = FIELD_NAMES.filter(isRare);
    const theirs = rare.flatMap((name, i) =>
      Array.from({ length: FIELD[name][1] }, () => decks[1].map((value, at) => (at === 3 ? i + 1 : value)))
    );
    const json = { ...index, archetypes: ['Dragapult', ...rare], decks: [...decks, ...theirs] };
    await route.fulfill(status === 200 ? { json } : { status, body: 'boom' });
  });
  return answerLists;
}

/** Every row's deck and share, top to bottom. */
const field = async (page: Page) => {
  const rows = await page.locator('.mx-table tbody tr').all();
  return Promise.all(
    rows.map(async row => `${await row.locator('th').innerText()} ${await row.locator('.mx-share').innerText()}`.trim())
  );
};
const showMore = (page: Page) => page.getByRole('button', { name: 'Show 2 more' });
const KNOWN = ['Crustle 13%', 'Deck 9 4%', 'Deck 8 4%', 'Deck 7 4%', 'Deck 6 3%', 'Deck 5 3%', 'Deck 4 3%'];

test('late online lists fill shares in without moving a row', async ({ page }) => {
  const answerLists = await holdOnlineLists(page);
  await page.goto('/archetypes/Dragapult?tab=matchups');
  await showMore(page).click();
  expect(await field(page)).toEqual([...KNOWN, 'Rare Hit', 'Known Fringe 1%', 'Rare Fringe']);

  answerLists(200);
  await expect(page.getByRole('row', { name: /^Rare Hit/ }).locator('.mx-share')).toHaveText('17%');
  expect(await field(page)).toEqual([...KNOWN, 'Rare Hit 17%', 'Known Fringe 1%', 'Rare Fringe 3%']);

  const byShare = page.getByRole('button', { name: 'Share' });
  await byShare.click();
  await byShare.click();
  expect(await field(page)).toEqual(['Rare Hit 17%', ...KNOWN, 'Rare Fringe 3%', 'Known Fringe 1%']);
});

test('rows opened after the online lists land are in share order', async ({ page }) => {
  const answerLists = await holdOnlineLists(page);
  await page.goto('/archetypes/Dragapult?tab=matchups');
  await showMore(page).waitFor();
  answerLists(200);
  await expect(page.getByRole('row', { name: /^Rare Hit/ }).locator('.mx-share')).toHaveText('17%');
  expect(await field(page)).toEqual([...KNOWN, 'Rare Hit 17%']);
  await showMore(page).click();
  expect((await field(page)).slice(-2)).toEqual(['Rare Fringe 3%', 'Known Fringe 1%']);
});

test('online lists that fail leave the unknown shares blank and in place', async ({ page }) => {
  const answerLists = await holdOnlineLists(page);
  await page.goto('/archetypes/Dragapult?tab=matchups');
  await showMore(page).click();
  const before = await field(page);
  const failed = page.waitForResponse(response => /\/online\/.*\/lists\.json$/.test(response.url()));
  answerLists(500);
  await failed;
  await page.getByRole('combobox', { name: 'Finish', exact: true }).selectOption({ label: 'Winners' });
  await expect(page.getByText("The online results didn't load.")).toBeVisible();
  await page.getByRole('combobox', { name: 'Finish', exact: true }).selectOption({ index: 0 });
  await expect.poll(() => field(page)).toEqual(before);
});
