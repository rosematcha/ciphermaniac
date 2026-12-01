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
/** A publishable key naming a made-up Clerk instance, so the password option shows; nothing loads Clerk here. */
const CLERK = `pk_test_${Buffer.from('clerk.example.test$').toString('base64')}`;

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
      route.fulfill({
        json: { user: signedIn ? { id: 'u1', handle: 'pat' } : null, providers: ['google', 'discord'], clerkKey: CLERK }
      })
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

const LEADERS = {
  season: '2027',
  players: 412,
  top: [
    { handle: 'ashgrove', points: 2840, rank: 1 },
    { handle: 'tidepool_k', points: 2615, rank: 2 }
  ],
  mine: null
};

test('signed out, the leaderboard says the season is local, and Sign in opens a dialog Escape closes', async ({
  page
}) => {
  const server = new Server();
  await server.serve(page);
  await page.route('**/api/draft/leaderboard', route => route.fulfill({ json: LEADERS }));
  await page.goto('/tools/draft');
  await page.getByRole('tab', { name: 'Leaderboard' }).click();
  await expect(
    page.getByText("You're not signed in. Signing in starts a new, ranked season; this browser's season stays here.")
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: '2027 season' })).toBeVisible();
  await expect(page.getByText('412 players')).toBeVisible();
  // Ranked on points plus what's riding, so it says so rather than reading as the header's points.
  await expect(page.getByRole('columnheader', { name: 'Points and riding' })).toBeVisible();
  await expect(page.getByRole('row', { name: '1 ashgrove 2,840' })).toBeVisible();

  const signIn = page.getByRole('button', { name: 'Sign in', exact: true });
  await signIn.click();
  const dialog = page.getByRole('dialog', { name: 'Sign in' });
  const google = dialog.getByRole('link', { name: 'Sign in with Google' });
  await expect(google).toBeFocused();
  // Signing in comes back to the tab it started from.
  await expect(google).toHaveAttribute('href', '/api/auth/login/google?next=%2Ftools%2Fdraft%3Ftab%3Dleaders');
  await expect(dialog.getByRole('link', { name: 'Sign in with Discord' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Sign in with username and password' })).toBeVisible();
  // Tab stays inside: from Cancel, the last control, it wraps to the first.
  await dialog.getByRole('button', { name: 'Cancel' }).focus();
  await page.keyboard.press('Tab');
  await expect(google).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(signIn).toBeFocused();
});

test('signed in, your own place shows under the top rows after a gap', async ({ page }) => {
  const server = new Server();
  await server.serve(page, true);
  await page.route('**/api/draft/me', route =>
    route.fulfill({ json: { wallet: { season: '2027', balance: 1240, picks: [], cardPicks: [], house: [] } } })
  );
  await page.route('**/api/draft/leaderboard', route =>
    route.fulfill({ json: { ...LEADERS, mine: { handle: 'pat', points: 1240, rank: 14 } } })
  );
  await page.goto('/tools/draft');
  await page.getByRole('tab', { name: 'Leaderboard' }).click();
  await expect(page.getByRole('row', { name: '14 pat 1,240' })).toBeVisible();
  await expect(page.getByRole('row', { name: '…' })).toBeVisible();
  await expect(page.getByText("You're not signed in")).toHaveCount(0);
});

test('signed in among the top rows, your own row is marked', async ({ page }) => {
  const server = new Server();
  await server.serve(page, true);
  await page.route('**/api/draft/me', route =>
    route.fulfill({ json: { wallet: { season: '2027', balance: 2615, picks: [], cardPicks: [], house: [] } } })
  );
  await page.route('**/api/draft/leaderboard', route =>
    route.fulfill({ json: { ...LEADERS, mine: { handle: 'tidepool_k', points: 2615, rank: 2 } } })
  );
  await page.goto('/tools/draft');
  await page.getByRole('tab', { name: 'Leaderboard' }).click();
  await expect(page.getByRole('row', { name: '2 tidepool_k 2,615' })).toHaveAttribute('aria-current', 'true');
  await expect(page.getByRole('row', { name: '1 ashgrove 2,840' })).not.toHaveAttribute('aria-current', 'true');
  await expect(page.getByRole('row', { name: '…' })).toHaveCount(0);
});

test('a sign-in comes back to the tab it started from, and the address drops it', async ({ page }) => {
  await new Server().serve(page);
  await page.route('**/api/draft/leaderboard', route => route.fulfill({ json: LEADERS }));
  await page.goto('/tools/draft?tab=leaders');
  await expect(page.getByRole('tab', { name: 'Leaderboard' })).toHaveAttribute('aria-selected', 'true');
  await expect(page).toHaveURL(/\/tools\/draft$/);
});

test('opening the Leaderboard, and leaving it, never takes the header and tabs off the page', async ({ page }) => {
  await open(page);
  let release = () => {};
  let asked = false;
  const held = new Promise<void>(resolve => {
    release = resolve;
  });
  await page.route('**/api/draft/leaderboard', async route => {
    asked = true;
    await held;
    await route.fulfill({ json: LEADERS });
  });
  await page.evaluate(() => {
    const state = window as unknown as { head: Element | null; lost: boolean };
    state.head = document.querySelector('.dr-head');
    state.lost = false;
    new MutationObserver(() => {
      state.lost ||= !document.querySelector('.dr-head') || !document.querySelector('.dr-tabs');
    }).observe(document.body, { childList: true, subtree: true });
  });
  await page.getByRole('tab', { name: 'Leaderboard' }).click();
  // While the leaderboard loads.
  await expect.poll(() => asked).toBe(true);
  release();
  await expect(page.getByRole('row', { name: '1 ashgrove 2,840' })).toBeVisible();
  await page.getByRole('tab', { name: 'Decks' }).click();
  await expect(page.getByRole('button', { name: /^Pick \d+: Dragapult wins$/ })).toBeVisible();
  const kept = await page.evaluate(() => {
    const state = window as unknown as { head: Element | null; lost: boolean };
    return { same: state.head === document.querySelector('.dr-head'), lost: state.lost };
  });
  expect(kept).toEqual({ same: true, lost: false });
});

test('My picks ends with the way to sign in, signed out', async ({ page }) => {
  await open(page);
  await page.getByRole('tab', { name: 'My picks' }).click();
  await expect(
    page.getByText("Signing in starts a new season on the leaderboard. This browser's season stays here.")
  ).toBeVisible();
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Sign in' })).toBeVisible();
});

test('My picks says who is signed in, and Sign out ends the session', async ({ page }) => {
  const server = new Server();
  await server.serve(page, true);
  await page.route('**/api/draft/me', route =>
    route.fulfill({ json: { wallet: { season: '2027', balance: 1000, picks: [], cardPicks: [], house: [] } } })
  );
  let out = false;
  await page.route('**/api/auth/logout', route => {
    out = true;
    return route.fulfill({ status: 204, body: '' });
  });
  await page.goto('/tools/draft');
  await page.getByRole('tab', { name: 'My picks' }).click();
  await expect(page.getByText('Signed in as pat')).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect.poll(() => out).toBe(true);
});

test('a sign-in that came back failed says so, and the address drops it', async ({ page }) => {
  await new Server().serve(page);
  await page.goto('/tools/draft?signin=failed');
  await expect(page.getByRole('alert')).toHaveText('Sign-in didn’t go through. Try again.');
  await expect(page).toHaveURL(/\/tools\/draft$/);
});

test('a signed-in pick the server fails says the pick did not go through', async ({ page }) => {
  const server = new Server();
  await server.serve(page, true);
  await page.route('**/api/draft/me', route =>
    route.fulfill({ json: { wallet: { season: '2027', balance: 1000, picks: [], cardPicks: [], house: [] } } })
  );
  await page.route('**/api/draft/pick', route => route.fulfill({ status: 500, body: '' }));
  await page.goto('/tools/draft');
  await page.getByRole('button', { name: /^Pick \d+: Dragapult wins$/ }).click();
  await page.getByRole('button', { name: 'Place pick' }).click();
  await expect(page.getByText("The pick didn't go through, so nothing was charged. Try again.")).toBeVisible();
});

test('the age check makes the account and goes where sign-in started', async ({ page }) => {
  let sent: unknown = null;
  await page.route('**/api/auth/age', async route => {
    if (route.request().method() === 'GET') {
      return route.fulfill({ status: 204, body: '' });
    }
    sent = route.request().postDataJSON();
    return route.fulfill({ json: { next: '/tools/draft' } });
  });
  await new Server().serve(page);
  await page.goto('/welcome');
  await expect(page.getByRole('heading', { name: 'Set up your account' })).toBeVisible();
  await page.getByLabel('Username').fill('quietfern');
  await page.getByLabel('Birth date').fill('1990-04-02');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page).toHaveURL(/\/tools\/draft$/);
  expect(sent).toEqual({ handle: 'quietfern', firstName: '', lastName: '', birthDate: '1990-04-02' });
});

test('the age check refuses someone too young in its own words', async ({ page }) => {
  await page.route('**/api/auth/age', route =>
    route.request().method() === 'GET'
      ? route.fulfill({ status: 204, body: '' })
      : route.fulfill({
          status: 403,
          json: { error: 'Ciphermaniac accounts are for people 16 and older.', minor: true }
        })
  );
  await page.goto('/welcome');
  await page.getByLabel('Birth date').fill('2015-01-01');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('alert')).toHaveText('Ciphermaniac accounts are for people 16 and older.');
  await expect(page.getByRole('link', { name: 'Find an event' })).toBeVisible();
});
