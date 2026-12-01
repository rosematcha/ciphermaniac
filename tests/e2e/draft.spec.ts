/**
 * Draft on a real event's published state: the server's season answer, the
 * card book beside the live rounds, and the session, all mocked, with the
 * page's clock under the test's control so a refresh or a round starting
 * happens on cue. These lock focus and keyboard behaviour as the event moves
 * under an open pick.
 */

import { readFileSync } from 'node:fs';

import { type BrowserContext, expect, type Page, test } from '@playwright/test';

import { deckMarket, type Market, openMarket } from '../../shared/draft/book';
import type { CardBook } from '../../shared/draft/cards';
import { PAIRED_MS } from '../../shared/draft/event';

const PICK = "Boss's Orders (MEG 114) makes the top cut";
const BOOK = JSON.parse(
  readFileSync(new URL('../fixtures/draft/sao-paulo-cards.json', import.meta.url), 'utf8')
) as CardBook;
const NOW = Date.parse('2026-12-05T16:00:00Z');
const REFRESH_MS = 60_000;
const SLUG = 'testcup-2027';

const PLAYERS = [
  ['Ines Varga', 'DE'],
  ['Tobias Wren', 'UK'],
  ['Mara Okafor', 'US']
];

function featured(): Market[] {
  const about = ([name, country]: string[]) => ({
    names: [name],
    keys: [`${name.toLowerCase()}|${country}`],
    records: ['1-0-0']
  });
  return [
    ...PLAYERS.map(p => openMarket('player', `player:${p[0]}`, [0.2, 0.8], about(p))),
    ...PLAYERS.map(p => openMarket('day2', `day2:${p[0]}`, [0.5, 0.5], about(p)))
  ];
}

const table = openMarket('match', 'match:1:301', [0.55, 0.45], {
  names: ['Ines Varga', 'Tobias Wren'],
  keys: ['ines varga|DE', 'tobias wren|UK'],
  records: ['0-0-0', '0-0-0'],
  round: 1,
  table: 301
});

interface Shape {
  round?: number;
  complete?: boolean;
  postedAt?: number;
  markets?: Market[];
}

function season({ round = 0, complete = false, postedAt = NOW, markets = [deckMarket(BOOK)] }: Shape = {}) {
  return {
    season: '2027',
    event: {
      slug: SLUG,
      name: 'Test Cup Regional Championships',
      kind: 'regional',
      rk9Id: 'TC001',
      firstDay: '2026-12-05',
      round,
      complete,
      postedAt,
      field: 512,
      finished: false,
      listed: false
    },
    upcoming: null,
    markets
  };
}

/** What the server publishes now; a test swaps it and lets the page's next refresh read it. */
class Server {
  state: unknown = season();
  picks: unknown[] = [];

  async serve(page: Page, signedIn = false) {
    await page.clock.install({ time: NOW });
    await page.route('**/api/me', route =>
      route.fulfill({ json: { user: signedIn ? { id: 'u1', handle: 'pat' } : null, providers: [], clerkKey: null } })
    );
    await page.route('**/api/draft/season**', route => route.fulfill({ json: this.state }));
    await page.route('**/live/v1/*/draft-cards.json', route => route.fulfill({ json: BOOK }));
    await page.route('**/live/v1/*/reports.json', route => route.fulfill({ status: 404, body: '' }));
  }

  /** Publishes a new state and runs the clock to the page's next read of it. */
  async publish(page: Page, state: unknown) {
    this.state = state;
    await page.clock.runFor(REFRESH_MS);
  }
}

async function open(page: Page, server = new Server()): Promise<Server> {
  await server.serve(page);
  await page.goto('/tools/draft');
  await expect(page.getByRole('heading', { name: 'Test Cup Regional Championships' })).toBeVisible();
  return server;
}

/** A second Draft page in the same browser, on the same published state and local season. */
async function secondPage(page: Page, context: BrowserContext, server: Server): Promise<Page> {
  await page.waitForFunction(() => localStorage.getItem('draft-season-v1') !== null);
  const other = await context.newPage();
  await open(other, server);
  return other;
}

test('a card pick opens in a dialog, places, and shows in My picks', async ({ page }) => {
  await open(page);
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
  await open(page);
  await page.getByRole('tab', { name: 'Cards' }).click();
  await page.getByRole('button', { name: `Pick: ${PICK}` }).click();
  const dialog = page.getByRole('dialog', { name: 'Your pick' });

  // Hold the season's save lock, so the pick waits while the form changes under it.
  await page.evaluate(
    () =>
      new Promise<void>(held => {
        void navigator.locks.request(
          'draft-season-v1',
          () =>
            new Promise<void>(release => {
              Object.assign(window, { releaseDraft: release });
              held();
            })
        );
      })
  );
  await dialog.getByRole('button', { name: 'Place pick' }).click();
  await dialog.getByRole('spinbutton', { name: 'Stake' }).fill('10');
  await page.evaluate(() => (window as unknown as { releaseDraft: () => void }).releaseDraft());

  await expect(dialog).toContainText('Pays at least 110 if it happens.');
});

test('Show more moves focus to the first new card, so Tab carries on through the results', async ({ page }) => {
  await open(page);
  await page.getByRole('tab', { name: 'Cards' }).click();
  await page.getByRole('button', { name: /^Show \d+ more of/ }).press('Enter');
  await expect(page.getByRole('button', { name: /^Pick: / }).nth(30)).toBeFocused();
});

test('on a closed board, Show more still moves focus to the first new card', async ({ page }) => {
  const server = new Server();
  server.state = season({ round: 1, postedAt: NOW - 2 * PAIRED_MS });
  await open(page, server);
  await page.getByRole('tab', { name: 'Cards' }).click();
  await expect(page.getByText('Closed when round 1 started')).toBeVisible();
  await page.getByRole('button', { name: /^Show \d+ more of/ }).press('Enter');
  await expect(page.getByRole('button', { name: /^Pick: / }).nth(30)).toBeFocused();
});

test('Escape from a card pick whose tile closed meanwhile puts focus on the Cards tab', async ({ page }) => {
  const server = new Server();
  server.state = season({ round: 1 });
  await open(page, server);
  const cards = page.getByRole('tab', { name: 'Cards' });
  await cards.click();
  await page.getByRole('button', { name: `Pick: ${PICK}` }).click();
  const dialog = page.getByRole('dialog', { name: 'Your pick' });
  // Round 1 starts a few minutes after it pairs.
  await page.clock.runFor(PAIRED_MS);
  await expect(dialog).toContainText('Closed when round 1 started');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(cards).toBeFocused();
});

test('a pick in another browser tab leaves focus on the Draft tab and the match pick', async ({ page, context }) => {
  const server = await open(page);
  const other = await secondPage(page, context, server);
  const cards = page.getByRole('tab', { name: 'Cards' });
  await cards.click();
  await other.getByRole('button', { name: /^Pick \d+: Dragapult wins$/ }).click();
  await other.getByRole('button', { name: 'Place pick' }).click();
  await expect(other.getByRole('button', { name: 'Done' })).toBeVisible();
  await expect(cards).toBeFocused();

  // Pairing unlocks Matches, which must not replace the focused tab.
  const paired = season({ round: 1, markets: [deckMarket(BOOK), ...featured(), table] });
  await server.publish(page, paired);
  await other.clock.runFor(REFRESH_MS);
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

test('when the price moves and then the round pairs, focus follows the strip action', async ({ page }) => {
  const server = new Server();
  const between = [deckMarket(BOOK), ...featured()];
  server.state = season({ round: 1, complete: true, markets: between });
  await open(page, server);
  const yes = /^Yes \d+: .+ makes the top 8$/;
  await page.getByRole('tab', { name: 'Players' }).click();
  await page.getByRole('button', { name: yes }).first().click();
  await page.getByRole('button', { name: 'Place pick' }).focus();

  // A signed-in pick elsewhere moves the market.
  const moved = between.map(m => (m.kind === 'player' ? { ...m, q: [m.q[0] + 1, m.q[1]], version: 1 } : m));
  await server.publish(page, season({ round: 1, complete: true, markets: moved }));
  await expect(page.getByRole('button', { name: 'Use the new price' })).toBeFocused();

  await server.publish(page, season({ round: 2, postedAt: NOW + REFRESH_MS, markets: moved }));
  await expect(page.getByRole('status').filter({ hasText: 'Reopens when round 2 finishes' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Cancel' })).toBeHidden();
});

test('handing focus to a closed strip never scrolls the page', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 500 });
  const server = new Server();
  const between = [deckMarket(BOOK), ...featured()];
  server.state = season({ round: 1, complete: true, markets: between });
  await open(page, server);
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
  await server.publish(page, season({ round: 2, postedAt: NOW + REFRESH_MS, markets: between }));
  await expect(page.getByRole('button', { name: 'Cancel' })).toBeFocused();
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});

test('a signed-in pick goes to the server, and My picks shows the season it answers with', async ({ page }) => {
  const server = new Server();
  await server.serve(page, true);
  let asked: unknown = null;
  const wallet = { season: '2027', balance: 1000, picks: [], cardPicks: [], house: [] };
  await page.route('**/api/draft/me', route => route.fulfill({ json: { wallet } }));
  await page.route('**/api/draft/pick', async route => {
    asked = route.request().postDataJSON();
    const pick = {
      id: 7,
      slug: SLUG,
      market: 'deck',
      about: { kind: 'deck', names: ['Dragapult'] },
      outcome: 0,
      shares: 4.5,
      charge: 100,
      payout: 450,
      average: 22.3,
      at: NOW
    };
    await route.fulfill({ json: { wallet: { ...wallet, balance: 900, picks: [pick] } } });
  });
  await page.goto('/tools/draft');
  await page.getByRole('button', { name: /^Pick \d+: Dragapult wins$/ }).click();
  await page.getByRole('button', { name: 'Place pick' }).click();
  await expect(page.getByText('Pays 450 if it happens.')).toBeVisible();
  expect(asked).toEqual({ event: SLUG, kind: 'market', market: 'deck', outcome: 0, stake: 100, version: 0 });
  await page.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('tab', { name: 'My picks' }).click();
  await expect(page.getByRole('cell', { name: 'Dragapult wins' })).toBeVisible();
});

test('with nothing scheduled, the boards show their closed states', async ({ page }) => {
  const server = new Server();
  server.state = { season: '', event: null, upcoming: null, markets: [] };
  await server.serve(page);
  await page.goto('/tools/draft');
  await expect(page.getByRole('heading', { name: 'Draft', exact: true })).toBeVisible();
  await expect(page.getByText('Picks are closed')).toBeVisible();
  await page.getByRole('tab', { name: 'Cards' }).click();
  await expect(page.getByText('Picks are closed')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Pick: / })).toHaveCount(0);
});

test('the day before round 1 at the venue, every page but Draft links to it', async ({ page }) => {
  // 06:00 on Friday in Brisbane, still Thursday in UTC.
  await page.clock.setFixedTime(new Date('2026-09-24T20:00:00Z'));
  const event = {
    slug: 'brisbane-2027',
    name: 'Brisbane Regional Championships',
    kind: 'regional',
    rk9Id: 'BR001',
    pod: 2,
    firstDay: '2026-09-26',
    lastDay: '2026-09-27',
    timeZone: 'Australia/Brisbane'
  };
  await page.route('**/live/v1/schedule.json', route =>
    route.fulfill({ json: { generatedAt: '2026-09-24T00:00:00Z', events: [event] } })
  );
  await page.goto('/trends');
  const notice = page.getByRole('link', { name: 'Draft is open for Brisbane Regional Championships' });
  await expect(notice).toHaveAttribute('href', '/tools/draft');
  // The design package's 16 px chevron-right.
  await expect(notice.locator('svg.icon')).toBeVisible();
  await expect(notice.locator('svg.icon path')).toHaveAttribute('d', 'M9 6l6 6-6 6');
  await notice.click();
  await expect(page).toHaveURL(/\/tools\/draft$/);
  await expect(page.getByRole('tab', { name: 'Cards' })).toBeVisible();
  await expect(notice).toHaveCount(0);
});
