/**
 * Draft on a real event's published state: the server's season answer, the
 * card book beside the live rounds, and the session, all mocked, with the
 * page's clock under the test's control so a refresh or a round starting
 * happens on cue. These lock focus and keyboard behaviour as the event moves
 * under an open pick.
 */

import { readFileSync } from 'node:fs';

import { type BrowserContext, expect, type Page, test } from '@playwright/test';

import * as draftSeason from '../../functions/api/draft/season';
import { cardSizes, type Market, openMarket } from '../../shared/draft/book';
import { type CardBook, cardList, cardOdds, maxMultiplier, tierOf } from '../../shared/draft/cards';
import { type EventState, PAIRED_MS } from '../../shared/draft/event';
import { draftCardsKey, type FeaturedFile } from '../../shared/draft/files';
import { fieldMarket } from '../../shared/draft/sync';
import { LIVE_SCHEDULE_KEY } from '../../shared/live/schedule';
import { encodeSlimIndex } from '../../shared/playerTypes';
import { sqliteD1 } from '../__utils__/sqliteD1';

const PICK = "Boss's Orders (MEG 114) makes the top cut";
const SAO_PAULO = JSON.parse(
  readFileSync(new URL('../fixtures/draft/sao-paulo-cards.json', import.meta.url), 'utf8')
) as CardBook;
/** São Paulo's book, each deck predicted to make every finish at its field share. */
const BOOK: CardBook = {
  ...SAO_PAULO,
  tiers: { day2: SAO_PAULO.shares, t128: SAO_PAULO.shares, cut: SAO_PAULO.shares }
};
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
  const key = ([name, country]: string[]) => `${name.toLowerCase()}|${country}`;
  const about = (p: string[]) => ({ names: [p[0]], keys: [key(p)], records: ['1-0-0'], par: 1.5 });
  return [
    ...PLAYERS.map(p => openMarket('day2', `day2:${key(p)}`, [0.5, 0.5], about(p))),
    ...PLAYERS.map(p => openMarket('t128', `t128:${key(p)}`, [0.3, 0.7], about(p))),
    ...PLAYERS.map(p => openMarket('cut', `cut:${key(p)}`, [0.2, 0.8], about(p)))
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

function season({ round = 0, complete = false, postedAt = NOW, markets = [] as Market[] }: Shape = {}) {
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
      listed: []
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
    // An index no board matches, so every look at it reads the season: a read a minute, as `publish` expects.
    await page.route('**/live/v1/*/index.json', route => route.fulfill({ json: { round: -1, hash: '' } }));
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
  await page.waitForFunction(() => localStorage.getItem('draft-season-v2') !== null);
  const other = await context.newPage();
  await open(other, server);
  return other;
}

test('the page reads the season only when the live index moves past it, or after ten quiet looks', async ({ page }) => {
  const server = new Server();
  await server.serve(page);
  let index: unknown = null;
  let looks = 0;
  let answered = 0;
  let reads = 0;
  await page.route('**/live/v1/*/index.json', async route => {
    looks += 1;
    await (index ? route.fulfill({ json: index }) : route.fulfill({ status: 404, body: '' }));
    answered += 1;
  });
  page.on('request', request => void (request.url().includes('/api/draft/season') && (reads += 1)));
  await page.goto('/tools/draft');
  await expect(page.getByRole('heading', { name: 'Test Cup Regional Championships' })).toBeVisible();
  // A look counts once the page has its answer: the data client shares a request until it resolves, so a look made
  // while the last is still loading would reuse it. A message to itself lets the page finish what it was doing.
  const settled = () =>
    page.evaluate(
      () =>
        new Promise<void>(done => {
          const channel = new MessageChannel();
          channel.port1.onmessage = () => done();
          channel.port2.postMessage(null);
        })
    );
  const look = async (n: number) => {
    await page.clock.runFor(REFRESH_MS);
    await expect.poll(() => answered).toBe(n);
    await settled();
    expect(looks).toBe(n);
  };
  await look(1);
  await look(2);
  expect(reads).toBe(1);
  // Round 1 pairs: the next look reads the season, under the index it saw.
  index = { round: 1, playing: 3, hash: 'a', updatedAt: new Date(NOW).toISOString() };
  server.state = season({ round: 1 });
  await look(3);
  await expect.poll(() => reads).toBe(2);
  // Results coming in move the index's hash, not where the event is: no read until ten looks have passed.
  for (let n = 4; n < 13; n += 1) {
    index = { round: 1, playing: 13 - n, hash: `r${n}`, updatedAt: new Date(NOW).toISOString() };
    await look(n);
  }
  expect(reads).toBe(2);
  await look(13);
  await expect.poll(() => reads).toBe(3);
});

test('the head keeps its height when the season arrives, from the schedule the banner stored', async ({ page }) => {
  const server = new Server();
  await server.serve(page);
  const event = { slug: SLUG, name: 'Test Cup Regional Championships', kind: 'regional', firstDay: '2026-12-05' };
  const schedule = { generatedAt: '2026-12-01T00:00:00Z', events: [{ ...event, lastDay: '2026-12-06' }] };
  await page.route('**/live/v1/schedule.json', route => route.fulfill({ json: schedule }));
  // As the live banner stores it when the site starts.
  await page.addInitScript(
    stored => localStorage.setItem('cm-live-schedule', stored),
    JSON.stringify({ fetchedAt: NOW, schedule })
  );
  let release = () => undefined as void;
  const held = new Promise<void>(resolve => {
    release = resolve;
  });
  await page.route('**/api/draft/season**', async route => {
    await held;
    await route.fulfill({ json: server.state });
  });
  await page.goto('/tools/draft');
  const tabs = page.getByRole('tablist', { name: 'Draft' });
  await expect(page.getByRole('heading', { name: 'Test Cup Regional Championships' })).toBeVisible();
  // Until the season says whether picks are open, the board says nothing about it.
  await expect(page.getByText('Picks are closed')).toHaveCount(0);
  const before = (await tabs.boundingBox())?.y;
  release();
  await expect(page.getByText(/^Starts /)).toBeVisible();
  expect((await tabs.boundingBox())?.y).toBe(before);
});

test('a card pick opens in a dialog, places, and shows in My picks led by its art', async ({ page }) => {
  await open(page);
  await page.getByRole('tab', { name: 'Cards' }).click();
  const tile = page.getByRole('button', { name: `Pick: ${PICK}` });
  await expect(tile).toHaveAccessibleName(/In \d+% of lists, odds 1 to 10 on a hit$/);
  await expect(tile).toContainText('1/10');
  await tile.click();

  const dialog = page.getByRole('dialog', { name: 'Your pick' });
  await expect(dialog).toContainText(PICK);
  await dialog.getByRole('spinbutton', { name: 'Stake' }).fill('100');
  await dialog.getByRole('button', { name: 'Place pick' }).click();
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(dialog).toBeHidden();
  await expect(tile).toBeFocused();

  await page.getByRole('tab', { name: 'My picks' }).click();
  // Screen readers hear the dialog's one sentence; the row shows the card's art, its name, then the ask.
  const cell = page.getByRole('cell', { name: PICK, exact: true });
  await expect(cell).toBeVisible();
  await expect(cell.locator('.dr-art .card-crop-art img')).toHaveAttribute('alt', '');
  await expect(cell.locator('b')).toHaveText("Boss's Orders MEG 114");
});

test('the Cards board leaves off a card whose hit can only pay the floor', async ({ page }) => {
  await open(page);
  await page.getByRole('tab', { name: 'Cards' }).click();
  // Energy Switch is in 16% of lists: nearly sure to make the cut, so a hit pays ×1.02.
  await page.getByRole('searchbox', { name: 'Find a card' }).fill('MEG 115');
  await expect(page.getByText('No card by that name.')).toBeVisible();
});

test('Find a card searches both groups, and a card from the other opens its own pick', async ({ page }) => {
  await open(page);
  await page.getByRole('tab', { name: 'Cards' }).click();
  const sizes = cardSizes(season().event as never);
  const rare = cardList(BOOK).find(c => tierOf(c) === 'day2' && cardOdds(c, sizes).hit > 1.02)!;
  await expect(page.getByRole('radio', { name: 'Top cut' })).toBeChecked();
  await page.getByRole('searchbox', { name: 'Find a card' }).fill(rare.name);
  await page.getByRole('button', { name: `Pick: ${rare.name} (${rare.uid}) makes day 2` }).click();
  await expect(page.getByRole('dialog', { name: 'Your pick' })).toContainText('makes day 2');
});

test('search finds the cards and decks the book leaves off the boards, and they open their own picks', async ({
  page
}) => {
  // As the producer writes it: its rate rides on other decks alone.
  const other = 0.0005 / (1 - BOOK.shares.reduce((sum, share) => sum + share, 0));
  const odd = { name: 'Oddish', set: 'ODD', number: '001', copies: [1, 0, 0, 0], decks: [], other };
  const rogue = {
    decks: ['Rogue Box'],
    icons: [[]],
    shares: [0.001],
    tiers: { day2: [0.01], t128: [0.01], cut: [0.01] }
  };
  const book = { ...BOOK, cards: [...BOOK.cards, { ...odd, unlisted: true }], unlisted: rogue };
  await open(page);
  await page.route('**/live/v1/*/draft-cards.json', route => route.fulfill({ json: book }));
  await page.reload();
  await page.getByRole('tab', { name: 'Decks' }).click();
  const deck = page.getByRole('button', { name: /Rogue Box/ });
  await expect(page.getByRole('searchbox', { name: 'Find a deck' })).toBeVisible();
  await expect(deck).toHaveCount(0);
  await page.getByRole('searchbox', { name: 'Find a deck' }).fill('rogue');
  await deck.click();
  await expect(page.getByRole('dialog', { name: 'Your pick' })).toContainText('Rogue Box');
  await page.keyboard.press('Escape');

  await page.getByRole('tab', { name: 'Cards' }).click();
  await page.getByRole('radio', { name: 'Day 2' }).click();
  const tile = page.getByRole('button', { name: 'Pick: Oddish (ODD 001) makes day 2' });
  await expect(page.locator('.dr-tile').first()).toBeVisible();
  await expect(tile).toHaveCount(0);
  await page.getByRole('searchbox', { name: 'Find a card' }).fill('oddish');
  await expect(tile).not.toHaveAccessibleName(/×250/);
  await tile.click();
  await expect(page.getByRole('dialog', { name: 'Your pick' })).toContainText('Oddish');
});

test('a settled pick stays on its row with how it ended, and a seat links to its live page', async ({ page }) => {
  const server = new Server();
  server.state = season({ round: 1, markets: [...featured(), table] });
  await open(page, server);
  await page.getByRole('tab', { name: 'Matches' }).click();
  await expect(page.getByRole('link', { name: 'Ines Varga' })).toHaveAttribute(
    'href',
    '/live/testcup-2027/player/ines-varga--de'
  );
  await page.getByRole('button', { name: /: Ines Varga wins table 301$/ }).click();
  await page.getByRole('spinbutton', { name: 'Stake' }).fill('100');
  await page.getByRole('button', { name: 'Place pick' }).click();
  await page.getByRole('button', { name: 'Done' }).click();
  const held = page.locator('.dr-seat', { hasText: 'Ines Varga' }).locator('.dr-held');
  const pays = /^You: pays ([\d,]+)$/.exec(await held.innerText())![1];
  await server.publish(
    page,
    season({
      round: 1,
      complete: true,
      markets: [...featured(), { ...table, status: 'settled', result: 0 }]
    })
  );
  await expect(held).toHaveText(`You: won ${pays}`);
  await expect(held).toHaveClass(/is-up/);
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
          'draft-season-v2',
          () =>
            new Promise<void>(release => {
              Object.assign(window, { releaseDraft: release });
              held();
            })
        );
      })
  );
  await dialog.getByRole('spinbutton', { name: 'Stake' }).fill('100');
  await dialog.getByRole('button', { name: 'Place pick' }).click();
  await dialog.getByRole('spinbutton', { name: 'Stake' }).fill('10');
  await page.evaluate(() => (window as unknown as { releaseDraft: () => void }).releaseDraft());

  await expect(dialog).toContainText('Pays 110 if it happens.');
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
  await other.getByRole('button', { name: 'Pick: Dragapult', exact: true }).click();
  await other.getByRole('spinbutton', { name: 'Stake' }).fill('100');
  await other.getByRole('button', { name: 'Place pick' }).click();
  await expect(other.getByRole('button', { name: 'Done' })).toBeVisible();
  await expect(cards).toBeFocused();
  await other.getByRole('button', { name: 'Done' }).click();

  // Pairing unlocks Matches, which must not replace the focused tab.
  const paired = season({ round: 1, markets: [...featured(), table] });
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
  await other.getByRole('spinbutton', { name: 'Stake' }).fill('100');
  await other.getByRole('button', { name: 'Place pick' }).click();
  await expect(other.getByRole('button', { name: 'Done' })).toBeVisible();
  await expect(seat).toBeFocused();
});

test('when the price moves and then the round starts, focus follows the strip action', async ({ page }) => {
  const server = new Server();
  server.state = season({ round: 1, markets: [table] });
  await open(page, server);
  await page.getByRole('tab', { name: 'Matches' }).click();
  await page.getByRole('button', { name: /: Ines Varga wins table 301$/ }).click();
  await page.getByRole('spinbutton', { name: 'Stake' }).fill('100');
  await page.getByRole('button', { name: 'Place pick' }).focus();

  // A signed-in pick elsewhere moves the market.
  const moved = { ...table, q: [table.q[0] + 1, table.q[1]], version: 1 };
  await server.publish(page, season({ round: 1, markets: [moved] }));
  await expect(page.getByRole('button', { name: 'Use the new price' })).toBeFocused();

  await server.publish(page, season({ round: 1, postedAt: NOW - PAIRED_MS, markets: [moved] }));
  await expect(page.getByRole('status').filter({ hasText: 'Closed when the round started' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Cancel' })).toBeHidden();
});

test('handing focus to a closed strip never scrolls the page', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 500 });
  const server = new Server();
  server.state = season({ round: 1, markets: [table] });
  await open(page, server);
  await page.getByRole('tab', { name: 'Matches' }).click();
  await page.getByRole('button', { name: /: Ines Varga wins table 301$/ }).click();
  // Safari leaves a tapped button unfocused, so focus sits on the body with the page scrolled to the top.
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    window.scrollTo(0, 0);
  });
  await server.publish(page, season({ round: 1, postedAt: NOW - PAIRED_MS, markets: [table] }));
  await expect(page.getByRole('button', { name: 'Cancel' })).toBeFocused();
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});

test('a signed-in pick goes to the server, and My picks shows the season it answers with', async ({ page }) => {
  const server = new Server();
  await server.serve(page, true);
  let asked: unknown = null;
  const wallet = { season: '2027', balance: 1000, picks: [], deckPicks: [], cardPicks: [], house: [] };
  await page.route('**/api/draft/me', route => route.fulfill({ json: { wallet } }));
  await page.route('**/api/draft/pick', async route => {
    asked = route.request().postDataJSON();
    const pick = {
      id: 7,
      slug: SLUG,
      deck: 'Dragapult',
      tier: 'day2',
      stake: 100,
      predicted: 0.15,
      copies: [13.8],
      at: NOW
    };
    await route.fulfill({ json: { wallet: { ...wallet, balance: 900, deckPicks: [pick] } } });
  });
  await page.goto('/tools/draft');
  await page.getByRole('button', { name: 'Pick: Dragapult', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Your pick' });
  await expect(dialog).toContainText('Dragapult makes day 2');
  await dialog.getByRole('spinbutton', { name: 'Stake' }).fill('100');
  await dialog.getByRole('button', { name: 'Place pick' }).click();
  await expect(dialog.getByText('Pays about 7.2 a copy.')).toBeVisible();
  const revision = BOOK.revision ?? '';
  expect(asked).toEqual({ event: SLUG, kind: 'deck', deck: 'Dragapult', tier: 'day2', stake: 100, revision });
  await dialog.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('tab', { name: 'My picks' }).click();
  await expect(page.getByRole('cell', { name: 'Dragapult makes day 2', exact: true })).toBeVisible();
});

test('a signed-in pick another tab spent the wallet under says the balance the server holds now', async ({ page }) => {
  const server = new Server();
  await server.serve(page, true);
  const wallet = { season: '2027', balance: 1000, picks: [], deckPicks: [], cardPicks: [], house: [] };
  let spent = false;
  await page.route('**/api/draft/me', route =>
    route.fulfill({ json: { wallet: { ...wallet, balance: spent ? 50 : 1000 } } })
  );
  await page.route('**/api/draft/pick', async route => {
    spent = true;
    await route.fulfill({ status: 409, json: { error: 'Not enough points', reason: 'funds' } });
  });
  await page.goto('/tools/draft');
  await page.getByRole('button', { name: 'Pick: Dragapult', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Your pick' });
  await dialog.getByRole('spinbutton', { name: 'Stake' }).fill('100');
  await dialog.getByRole('button', { name: 'Place pick' }).click();
  await expect(dialog.getByText('You have 50 points.')).toBeVisible();
});

test('a pick that lands while a refused pick reads the wallet again keeps its own wallet', async ({ page }) => {
  const server = new Server();
  await server.serve(page, true);
  const wallet = { season: '2027', balance: 1000, picks: [], deckPicks: [], cardPicks: [], house: [] };
  const pick = {
    id: 7,
    slug: SLUG,
    deck: 'Dragapult',
    tier: 'day2',
    stake: 25,
    predicted: 0.15,
    copies: [13.8],
    at: NOW
  };
  let release = () => {};
  let reads = 0;
  await page.route('**/api/draft/me', async route => {
    reads += 1;
    if (reads > 1) {
      // The read after the refusal answers late, with the wallet from before the second pick.
      await new Promise<void>(resolve => {
        release = resolve;
      });
    }
    await route.fulfill({ json: { wallet: { ...wallet, balance: reads > 1 ? 50 : 1000 } } });
  });
  let picks = 0;
  await page.route('**/api/draft/pick', async route => {
    picks += 1;
    await (picks === 1
      ? route.fulfill({ status: 409, json: { error: 'Not enough points', reason: 'funds' } })
      : route.fulfill({ json: { wallet: { ...wallet, balance: 25, deckPicks: [pick] } } }));
  });
  await page.goto('/tools/draft');
  await page.getByRole('button', { name: 'Pick: Dragapult', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Your pick' });
  const stake = dialog.getByRole('spinbutton', { name: 'Stake' });
  await stake.fill('100');
  await dialog.getByRole('button', { name: 'Place pick' }).click();
  await expect.poll(() => reads).toBe(2);
  // Picked again from a fresh slip while the read is out.
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Pick: Dragapult', exact: true }).click();
  await stake.fill('25');
  await dialog.getByRole('button', { name: 'Place pick' }).click();
  await expect(dialog.getByRole('heading', { name: 'Picked' })).toBeVisible();
  release();
  await dialog.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('tab', { name: 'My picks' }).click();
  await expect(page.getByRole('cell', { name: 'Dragapult makes day 2', exact: true })).toBeVisible();
});

test("an open pick's menu in My picks changes its stake to a new total, or cancels it", async ({ page }) => {
  const server = new Server();
  await server.serve(page, true);
  const asked: unknown[] = [];
  const pick = {
    id: 7,
    slug: SLUG,
    deck: 'Dragapult',
    tier: 'day2',
    stake: 100,
    predicted: 0.15,
    copies: [13.8],
    at: NOW
  };
  const wallet = { season: '2027', balance: 900, picks: [], deckPicks: [pick], cardPicks: [], house: [] };
  await page.route('**/api/draft/me', route => route.fulfill({ json: { wallet } }));
  await page.route('**/api/draft/pick', async route => {
    const body = route.request().postDataJSON() as { stake: number };
    asked.push(body);
    const deckPicks = body.stake > 0 ? [{ ...pick, stake: body.stake }] : [];
    await route.fulfill({ json: { wallet: { ...wallet, balance: 1000 - body.stake, deckPicks } } });
  });
  await page.goto('/tools/draft');
  await page.getByRole('tab', { name: 'My picks' }).click();
  const more = page.getByRole('button', { name: 'Change or cancel: Dragapult makes day 2' });
  await more.click();
  await page.getByRole('menuitem', { name: 'Change stake' }).click();
  const dialog = page.getByRole('dialog', { name: 'Your pick' });
  await expect(dialog.getByRole('spinbutton', { name: 'Stake' })).toHaveValue('100');
  await expect(dialog.getByRole('button', { name: 'Cancel pick' })).toHaveCount(0);
  await dialog.getByRole('spinbutton', { name: 'Stake' }).fill('40');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toHaveCount(0);
  const revision = BOOK.revision ?? '';
  const order = { event: SLUG, kind: 'deck', deck: 'Dragapult', tier: 'day2', total: true, revision };
  expect(asked).toEqual([{ ...order, stake: 40 }]);
  const row = page.locator('tr', { hasText: 'Dragapult makes day 2' });
  await expect(row.locator('td').nth(1)).toHaveText('40');
  await expect(more).toBeFocused();

  await more.click();
  await page.getByRole('menuitem', { name: 'Cancel pick' }).click();
  await expect(row).toHaveCount(0);
  expect(asked[1]).toEqual({ ...order, stake: 0 });
  await expect(page.getByRole('tab', { name: 'My picks' })).toBeFocused();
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
  await page.route('**/api/draft/leaderboard**', route => route.fulfill({ json: LEADERS }));
  await page.goto('/tools/draft');
  await page.getByRole('tab', { name: 'Leaderboard' }).click();
  await expect(
    page.getByText('to sync your picks across multiple devices and appear on the leaderboard.')
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: '2027 season' })).toBeVisible();
  await expect(page.getByText('412 players')).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Total points' })).toBeVisible();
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
    route.fulfill({
      json: { wallet: { season: '2027', balance: 1240, picks: [], deckPicks: [], cardPicks: [], house: [] } }
    })
  );
  await page.route('**/api/draft/leaderboard**', route =>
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
    route.fulfill({
      json: { wallet: { season: '2027', balance: 2615, picks: [], deckPicks: [], cardPicks: [], house: [] } }
    })
  );
  await page.route('**/api/draft/leaderboard**', route =>
    route.fulfill({ json: { ...LEADERS, mine: { handle: 'tidepool_k', points: 2615, rank: 2 } } })
  );
  await page.goto('/tools/draft');
  await page.getByRole('tab', { name: 'Leaderboard' }).click();
  await expect(page.getByRole('row', { name: '2 tidepool_k 2,615' })).toHaveAttribute('aria-current', 'true');
  await expect(page.getByRole('row', { name: '1 ashgrove 2,840' })).not.toHaveAttribute('aria-current', 'true');
  await expect(page.getByRole('row', { name: '…' })).toHaveCount(0);
});

/** Forty-five ranked seasons, points falling by 10, with weekend nets that rank them another way once it has picks. */
function field(weekend: { slugs: string[]; done: boolean } | null, mine: string | null = null) {
  const top = Array.from({ length: 45 }, (_, i) => ({
    handle: `player${i + 1}`,
    points: 2000 - i * 10,
    rank: i + 1,
    week: !weekend || i % 5 === 4 ? null : ((i * 37) % 23) * 10 - 100
  }));
  const own = top.find(row => row.handle === mine);
  return { season: '2027', players: top.length, top, weekend, mine: own ? { ...own, week: undefined } : null };
}

test('the weekend column has dashes and no sort before its first pick; sorted, it ranks the weekend, in pages of 20', async ({
  page
}) => {
  await new Server().serve(page);
  let weekend: { slugs: string[]; done: boolean } | null = null;
  await page.route('**/api/draft/leaderboard**', route => route.fulfill({ json: field(weekend) }));
  await page.goto('/tools/draft');
  await page.getByRole('tab', { name: 'Leaderboard' }).click();
  await expect(page.getByRole('row', { name: '1 player1 2,000 –' })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'This weekend' }).getByRole('button')).toHaveCount(0);
  await expect(page.getByRole('row')).toHaveCount(21);
  await page.getByRole('button', { name: '3', exact: true }).click();
  await expect(page.getByRole('row', { name: '41 player41 1,600 –' })).toBeVisible();
  await expect(page.getByRole('row')).toHaveCount(6);

  weekend = { slugs: [SLUG], done: false };
  await page.reload();
  await page.getByRole('tab', { name: 'Leaderboard' }).click();
  await page.getByRole('button', { name: 'This weekend' }).click();
  await expect(page.getByRole('columnheader', { name: 'This weekend' })).toHaveAttribute('aria-sort', 'descending');
  // Two net the most, 120, and share first; the next is third.
  await expect(page.getByRole('row').nth(1)).toHaveAccessibleName('1 player19 1,820 +120');
  await expect(page.getByRole('row').nth(2)).toHaveAccessibleName('1 player42 1,590 +120');
  await expect(page.getByRole('row').nth(3)).toHaveAccessibleName('3 player14 1,870 +110');
  // Nine without a weekend pick aren't on its ranking: 36 rows make two pages.
  await expect(page.getByRole('button', { name: '3', exact: true })).toHaveCount(0);
});

test('signed in off the page, your own row follows it after a gap, on the weekend ranking too', async ({ page }) => {
  const server = new Server();
  await server.serve(page, true);
  await page.route('**/api/draft/me', route =>
    route.fulfill({
      json: { wallet: { season: '2027', balance: 1600, picks: [], deckPicks: [], cardPicks: [], house: [] } }
    })
  );
  await page.route('**/api/draft/leaderboard**', route =>
    route.fulfill({ json: field({ slugs: [SLUG], done: false }, 'player41') })
  );
  await page.goto('/tools/draft');
  await page.getByRole('tab', { name: 'Leaderboard' }).click();
  await expect(page.getByRole('row').nth(20)).toHaveAccessibleName('20 player20 1,810 –');
  await expect(page.getByRole('row').nth(21)).toHaveAccessibleName('…');
  await expect(page.getByRole('row').nth(22)).toHaveAccessibleName('41 player41 1,600 −20');
  await expect(page.getByRole('row').nth(22)).toHaveAttribute('aria-current', 'true');
  await page.getByRole('button', { name: 'This weekend' }).click();
  await expect(page.getByRole('row', { name: /player41/ })).toHaveAccessibleName('19 player41 1,600 −20');
  await expect(page.getByRole('row', { name: '…' })).toHaveCount(0);
});

test("a player's row opens their picks, open and settled: the season's or the weekend's", async ({ page }) => {
  await new Server().serve(page);
  let weekend = { slugs: [SLUG], done: false };
  await page.route('**/api/draft/leaderboard**', route => route.fulfill({ json: field(weekend) }));
  const won = {
    id: 1,
    slug: SLUG,
    card: 'MEG 114',
    name: "Boss's Orders",
    tier: 'cut',
    stake: 50,
    odds: { hit: 1.1, decks: [], finish: [] },
    safe: true,
    at: 0,
    result: 'won',
    paid: 55
  };
  const pending = { ...won, id: 4, stake: 20, result: undefined, paid: undefined };
  const earlier = { ...won, id: 2, slug: 'earlier-2027', stake: 80, result: 'lost', paid: 0 };
  const earlierDeck = {
    id: 3,
    slug: 'earlier-2027',
    deck: 'Dragapult',
    tier: 'cut',
    stake: 40,
    predicted: 0.1,
    copies: [1.3],
    at: 0,
    result: 'lost',
    paid: 0,
    made: [0]
  };
  const asked: string[] = [];
  await page.route('**/api/draft/picks**', route => {
    asked.push(new URL(route.request().url()).searchParams.get('player') ?? '');
    return route.fulfill({
      json: {
        wallet: {
          season: '2027',
          balance: 0,
          picks: [],
          deckPicks: [earlierDeck],
          cardPicks: [won, earlier, pending],
          house: []
        },
        events: [
          { slug: SLUG, name: 'Testcup Regional Championships' },
          { slug: 'earlier-2027', name: 'Earlier Regional Championships' }
        ]
      }
    });
  });
  await page.goto('/tools/draft');
  await page.getByRole('tab', { name: 'Leaderboard' }).click();
  await page.getByRole('row', { name: /player2 / }).click();
  const dialog = page.getByRole('dialog', { name: "player2's picks" });
  await expect(dialog.getByRole('heading', { name: 'Testcup Regional Championships' })).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'Earlier Regional Championships' })).toBeVisible();
  await expect(dialog.getByRole('row', { name: /80 −80$/ })).toBeVisible();
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button', { name: 'player2', exact: true })).toBeFocused();

  // Mid-weekend, its ranking's rows open too, open picks and all.
  await page.getByRole('button', { name: 'This weekend' }).click();
  await page.getByRole('button', { name: 'player19', exact: true }).click();
  const mid = page.getByRole('dialog', { name: "player19's picks" });
  await expect(mid.getByRole('columnheader', { name: 'Pays' })).toBeVisible();
  await expect(mid.getByRole('row', { name: /^Boss's Orders.* 20 / })).toBeVisible();
  await mid.getByRole('button', { name: 'Close' }).click();

  weekend = { slugs: [SLUG], done: true };
  await page.reload();
  await page.getByRole('tab', { name: 'Leaderboard' }).click();
  await page.getByRole('button', { name: 'Last weekend' }).click();
  await page.getByRole('button', { name: 'player18', exact: true }).click();
  const last = page.getByRole('dialog', { name: "player18's picks" });
  await expect(last.getByRole('row', { name: /50 \+5$/ })).toBeVisible();
  await expect(last.getByRole('heading', { name: 'Earlier Regional Championships' })).toHaveCount(0);
  // An earlier weekend's deck pick stays under its own weekend.
  await expect(last.getByRole('row', { name: /Dragapult/ })).toHaveCount(0);
  expect(asked).toEqual(['player2', 'player19', 'player18']);
});

test('a sign-in comes back to the tab it started from, and the address drops it', async ({ page }) => {
  await new Server().serve(page);
  await page.route('**/api/draft/leaderboard**', route => route.fulfill({ json: LEADERS }));
  await page.goto('/tools/draft?tab=leaders');
  await expect(page.getByRole('tab', { name: 'Leaderboard' })).toHaveAttribute('aria-selected', 'true');
  await expect(page).toHaveURL(/\/tools\/draft$/);
});

test('opening the Leaderboard or Players, and every other tab, never takes the header and tabs off the page', async ({
  page
}) => {
  const server = new Server();
  // Day 2's second round (512 play eight on day 1), when the Players board shows decks.
  server.state = season({ round: 10, complete: true, markets: [...featured(), table] });
  await open(page, server);
  let release = () => {};
  const asked = { leaders: false, reports: false };
  const held = new Promise<void>(resolve => {
    release = resolve;
  });
  await page.route('**/api/draft/leaderboard**', async route => {
    asked.leaders = true;
    await held;
    await route.fulfill({ json: LEADERS });
  });
  // The deck cells' reports, which Players reads.
  await page.route('**/live/v1/*/reports.json', async route => {
    asked.reports = true;
    await held;
    await route.fulfill({ json: { decks: { 'ines varga|DE': 'Dragapult' } } });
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
  await expect.poll(() => asked.leaders).toBe(true);
  await page.getByRole('tab', { name: 'Players' }).click();
  // While the deck reports load, the players show without them.
  await expect.poll(() => asked.reports).toBe(true);
  await expect(page.getByRole('row', { name: /Ines Varga/ })).toBeVisible();
  release();
  await expect(page.getByRole('row', { name: /Ines Varga/ })).toContainText('Dragapult');
  await page.getByRole('tab', { name: 'Leaderboard' }).click();
  await expect(page.getByRole('row', { name: '1 ashgrove 2,840' })).toBeVisible();
  for (const name of ['Decks', 'Cards', 'Matches', 'Players', 'Leaderboard', 'My picks']) {
    await page.getByRole('tab', { name }).click();
    await expect(page.getByRole('tab', { name })).toHaveAttribute('aria-selected', 'true');
  }
  const kept = await page.evaluate(() => {
    const state = window as unknown as { head: Element | null; lost: boolean };
    return { same: state.head === document.querySelector('.dr-head'), lost: state.lost };
  });
  expect(kept).toEqual({ same: true, lost: false });
});

test('a pick the server refuses as closed says why in its dialog, and the board reads the event again', async ({
  page
}) => {
  const server = new Server();
  await server.serve(page, true);
  await page.route('**/api/draft/me', route =>
    route.fulfill({
      json: { wallet: { season: '2027', balance: 1000, picks: [], deckPicks: [], cardPicks: [], house: [] } }
    })
  );
  // The event moved on before the page read it: round 1 has paired, then it has started.
  await page.route('**/api/draft/pick', route => {
    const card = (route.request().postDataJSON() as { kind: string }).kind === 'card';
    server.state = season({ round: 1, postedAt: card ? NOW - 2 * PAIRED_MS : NOW });
    return route.fulfill({ status: 409, json: { error: 'Pick refused', reason: 'closed' } });
  });
  await page.goto('/tools/draft');
  await page.getByRole('button', { name: 'Pick: Dragapult', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Your pick' });
  await dialog.getByRole('spinbutton', { name: 'Stake' }).fill('100');
  await dialog.getByRole('button', { name: 'Place pick' }).click();
  await expect(dialog.getByRole('status')).toHaveText('Closed when round 1 paired');
  await expect(dialog.getByRole('button', { name: 'Place pick' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Cancel' }).click();

  await page.getByRole('tab', { name: 'Cards' }).click();
  await page.getByRole('button', { name: `Pick: ${PICK}` }).click();
  await dialog.getByRole('spinbutton', { name: 'Stake' }).fill('100');
  await dialog.getByRole('button', { name: 'Place pick' }).click();
  await expect(dialog.getByRole('status')).toHaveText('Closed when round 1 started');
  await expect(dialog.getByRole('button', { name: 'Place pick' })).toBeDisabled();
});

test('on a phone, pressing a locked tab shows why under the strip, in full', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await open(page);
  // A locked tab is aria-disabled, which Playwright won't press without force.
  const players = page.getByRole('tab', { name: 'Players' });
  await players.click({ force: true });
  const hint = page.locator('.dr-tab-hint');
  await expect(hint).toHaveText('Opens when round 1 pairs');
  await expect(hint).toBeInViewport({ ratio: 1 });
  await players.click({ force: true });
  await expect(hint).toBeHidden();
});

test('My picks ends with the way to sign in, signed out', async ({ page }) => {
  await open(page);
  await page.getByRole('tab', { name: 'My picks' }).click();
  await expect(
    page.getByText('to sync your picks across multiple devices and appear on the leaderboard.')
  ).toBeVisible();
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Sign in' })).toBeVisible();
});

test('My picks says who is signed in, and Sign out ends the session', async ({ page }) => {
  const server = new Server();
  await server.serve(page, true);
  await page.route('**/api/draft/me', route =>
    route.fulfill({
      json: { wallet: { season: '2027', balance: 1000, picks: [], deckPicks: [], cardPicks: [], house: [] } }
    })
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
    route.fulfill({
      json: { wallet: { season: '2027', balance: 1000, picks: [], deckPicks: [], cardPicks: [], house: [] } }
    })
  );
  await page.route('**/api/draft/pick', route => route.fulfill({ status: 500, body: '' }));
  await page.goto('/tools/draft');
  await page.getByRole('button', { name: 'Pick: Dragapult', exact: true }).click();
  await page.getByRole('spinbutton', { name: 'Stake' }).fill('100');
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
  // A username alone: the events site asks for the name and Player ID at its sign-in.
  await expect(page.getByLabel('First name')).toHaveCount(0);
  await page.getByLabel('Username').fill('quietfern');
  await page.getByLabel('Birth date').fill('1990-04-02');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page).toHaveURL(/\/tools\/draft$/);
  expect(sent).toEqual({ handle: 'quietfern', birthDate: '1990-04-02' });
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

test('a weekend with two events is one board: the header names both, and each lists its own players', async ({
  page
}) => {
  const server = new Server();
  const first = season({ round: 1, complete: true, markets: featured() });
  const second = {
    event: {
      ...first.event,
      slug: 'secondcup-2027',
      name: 'Second Cup Regional Championships',
      round: 0,
      complete: false
    },
    upcoming: null,
    markets: [
      openMarket('day2', 'day2:lena ruiz|ES', [0.5, 0.5], { names: ['Lena Ruiz'], keys: ['lena ruiz|ES'] }),
      openMarket('cut', 'cut:lena ruiz|ES', [0.3, 0.7], { names: ['Lena Ruiz'], keys: ['lena ruiz|ES'] })
    ]
  };
  server.state = {
    ...first,
    event: { ...first.event, with: [{ slug: 'secondcup-2027', rk9Id: 'SC1', kind: 'regional' }] },
    more: [second]
  };
  await server.serve(page);
  await page.goto('/tools/draft');
  await expect(
    page.getByRole('heading', { name: 'Test Cup Regional Championships and Second Cup Regional Championships' })
  ).toBeVisible();
  await expect(page.getByText('Second Cup: Starts Saturday, December 5')).toBeVisible();
  await page.getByRole('tab', { name: 'Players' }).click();
  await expect(page.getByRole('heading', { name: 'Second Cup Regional Championships', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Second Cup Regional Championships Players' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Test Cup Regional Championships Players' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Pick: Lena Ruiz' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Pick: Ines Varga' })).toBeVisible();
});

test('the notice leads to open picks: from it, a card pick places at the same instant', async ({ page }) => {
  // The notice test's instant: 06:00 on Friday in Brisbane, when its notice first shows.
  const at = Date.parse('2026-09-24T20:00:00Z');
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
  const schedule = { generatedAt: '2026-09-24T00:00:00Z', events: [event] };
  const files = new Map([
    [LIVE_SCHEDULE_KEY, JSON.stringify(schedule)],
    [draftCardsKey(event.slug), JSON.stringify(BOOK)]
  ]);
  // The server's own season answer, from Draft's tables and these files, at that instant.
  const env = {
    LIVE_DB: sqliteD1('live.sql'),
    REPORTS: {
      get: (key: string) => Promise.resolve(files.has(key) ? { text: () => Promise.resolve(files.get(key)!) } : null)
    }
  };
  await page.clock.setFixedTime(new Date(at));
  await page.route('**/live/v1/schedule.json', route => route.fulfill({ json: schedule }));
  await page.route('**/live/v1/*/draft-cards.json', route => route.fulfill({ json: BOOK }));
  await page.route('**/api/me', route => route.fulfill({ json: { user: null, providers: [], clerkKey: null } }));
  await page.route('**/api/draft/season**', async route => {
    const realNow = Date.now;
    Date.now = () => at;
    // The handler reads the clock before its first await.
    const answer = draftSeason.onRequestGet({ request: new Request(route.request().url()), env });
    Date.now = realNow;
    await route.fulfill({ json: await (await answer).json() });
  });
  await page.goto('/trends');
  await page.getByRole('link', { name: 'Draft is open for Brisbane Regional Championships' }).click();
  await page.getByRole('tab', { name: 'Cards' }).click();
  await page.getByRole('button', { name: `Pick: ${PICK}` }).click();
  const dialog = page.getByRole('dialog', { name: 'Your pick' });
  await dialog.getByRole('spinbutton', { name: 'Stake' }).fill('100');
  await dialog.getByRole('button', { name: 'Place pick' }).click();
  await expect(dialog.getByRole('heading', { name: 'Picked' })).toBeVisible();
});

test('before round 1 pairs, Players is locked as Matches is', async ({ page }) => {
  await open(page);
  await expect(page.getByRole('tab', { name: 'Players' })).toHaveAttribute('aria-disabled', 'true');
  const server = new Server();
  server.state = season({ round: 1, markets: featured() });
  await open(page, server);
  await expect(page.getByRole('tab', { name: 'Players' })).not.toHaveAttribute('aria-disabled', 'true');
});

test('the roster says it grows until round 1 pairs, and not after', async ({ page }) => {
  const note =
    "Players appear on the roster as they submit their decklist. Check back later to see more players if your favorites aren't here!";
  const server = new Server();
  server.state = season({ round: 0, markets: featured() });
  await open(page, server);
  await page.getByRole('tab', { name: 'Players' }).click();
  await expect(page.getByText(note)).toBeVisible();
  server.state = season({ round: 1, markets: featured() });
  await page.reload();
  await page.getByRole('tab', { name: 'Players' }).click();
  await expect(page.getByRole('link', { name: 'Ines Varga' })).toBeVisible();
  await expect(page.getByText(note)).toHaveCount(0);
});

test("a player's name links to their career, or to the live page without one", async ({ page }) => {
  const career = {
    name: 'Ines Varga',
    country: 'DE',
    eventCount: 4,
    wins: 20,
    losses: 9,
    day2s: 2,
    topCuts: 1,
    tournamentWins: 0
  };
  await page.route('**/index-slim.json', route =>
    route.fulfill({ json: encodeSlimIndex([{ playerId: '474', ...career }]) })
  );
  const server = new Server();
  server.state = season({ round: 1, markets: featured() });
  await open(page, server);
  await page.getByRole('tab', { name: 'Players' }).click();
  await expect(page.getByRole('link', { name: 'Ines Varga' })).toHaveAttribute('href', '/players/474');
  await expect(page.getByRole('link', { name: 'Tobias Wren' })).toHaveAttribute('href', /^\/live\//);
});

test('Players finds a player by name', async ({ page }) => {
  const server = new Server();
  server.state = season({ round: 1, markets: featured() });
  await open(page, server);
  await page.getByRole('tab', { name: 'Players' }).click();
  await page.getByRole('searchbox', { name: 'Find a player' }).fill('varg');
  await expect(page.getByRole('link', { name: 'Ines Varga' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Tobias Wren' })).toHaveCount(0);
});

/** `n` players priced at 0-0 before round 1, best chance of the cut first, as the poller publishes the field. */
function rosterField(n: number): FeaturedFile {
  const players = Array.from({ length: n }, (_, i) => ({
    key: `player ${i + 1}|US`,
    name: `Player ${i + 1}`,
    season: { events: 0, day2s: 0, topCuts: 0 },
    record: '0-0-0',
    day2: 0.5,
    t128: 0.3,
    cut: 0.2 - i * 0.001
  }));
  return { field: 512, round: 0, at: 7, players };
}

test('Players lists the whole field 48 at a time, and a local pick on a player nobody has picked opens their market', async ({
  page
}) => {
  const field = rosterField(60);
  const opened: unknown[] = [];
  await page.route('**/live/v1/*/draft-featured.json', route => route.fulfill({ json: field }));
  await page.route('**/api/draft/open', async route => {
    const body = route.request().postDataJSON() as { market: string };
    opened.push(body);
    await route.fulfill({ json: { market: fieldMarket(season().event as EventState, field, body.market) } });
  });
  await open(page);
  await page.getByRole('tab', { name: 'Players' }).click();
  const rows = page.locator('.dr-table tbody tr');
  await expect(rows).toHaveCount(48);
  await expect(page.getByText('1–48 of 60')).toBeVisible();
  await page.getByRole('button', { name: 'Next page' }).click();
  await expect(page.getByText('49–60 of 60')).toBeVisible();
  await expect(rows).toHaveCount(12);
  // A search starts from its first page: Player 5, and 50 to 59, on one.
  await page.getByRole('searchbox', { name: 'Find a player' }).fill('Player 5');
  await expect(rows).toHaveCount(11);
  await expect(page.getByRole('navigation', { name: 'Pagination' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Pick: Player 50' }).click();
  const dialog = page.getByRole('dialog', { name: 'Your pick' });
  await expect(dialog).toContainText('Player 50 makes day 2');
  await dialog.getByRole('spinbutton', { name: 'Stake' }).fill('100');
  await dialog.getByRole('button', { name: 'Place pick' }).click();
  await expect(dialog.getByText(/^Pays at least \d+ if it happens\.$/)).toBeVisible();
  expect(opened).toEqual([{ event: SLUG, market: 'day2:player 50|US' }]);
});

test("a local first pick on a player the field priced again since shows the new price, and takes it once it's accepted", async ({
  page
}) => {
  const field = rosterField(60);
  const newer = { ...field, at: 8 };
  await page.route('**/live/v1/*/draft-featured.json', route => route.fulfill({ json: field }));
  await page.route('**/api/draft/open', async route => {
    const { market } = route.request().postDataJSON() as { market: string };
    await route.fulfill({ json: { market: fieldMarket(season().event as EventState, newer, market) } });
  });
  await open(page);
  await page.getByRole('tab', { name: 'Players' }).click();
  await page.getByRole('button', { name: 'Pick: Player 2', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Your pick' });
  await dialog.getByRole('spinbutton', { name: 'Stake' }).fill('100');
  await dialog.getByRole('button', { name: 'Place pick' }).click();
  await expect(dialog.getByText('The price moved. Check the new numbers.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Use the new price' }).click();
  await dialog.getByRole('button', { name: 'Place pick' }).click();
  await expect(dialog.getByText(/^Pays at least \d+ if it happens\.$/)).toBeVisible();
});

test('a player pick is that they make it, and pays more the higher they finish', async ({ page }) => {
  const server = new Server();
  server.state = season({ round: 1, complete: true, markets: featured() });
  await open(page, server);
  await page.getByRole('tab', { name: 'Players' }).click();
  await page.getByRole('button', { name: 'Pick: Ines Varga' }).click();
  const dialog = page.getByRole('dialog', { name: 'Your pick' });
  await expect(dialog).toContainText('Ines Varga makes day 2');
  await expect(dialog.getByRole('button', { name: /^(Yes|No)\b/ })).toHaveCount(0);
  await dialog.getByRole('spinbutton', { name: 'Stake' }).fill('100');
  // 100 at 50 buys about 190 at the line's price; a par of 1.5 pays two thirds of it at the line, twice that for 1st.
  const pays = dialog.locator('.dr-slip-row', { hasText: 'Pays if right' }).locator('b');
  await expect(pays).toHaveText(/^\d+–\d+$/);
  const [least, most] = ((await pays.textContent()) ?? '').split('–').map(Number);
  expect(Math.abs(most - 2 * least)).toBeLessThanOrEqual(1);
  await dialog.getByRole('button', { name: 'Place pick' }).click();
  await expect(dialog.getByText(`Pays at least ${least} if it happens.`)).toBeVisible();
});

test('Shift+Tab from a tier chosen with the arrows stays in the player dialog', async ({ page }) => {
  const server = new Server();
  server.state = season({ round: 1, complete: true, markets: featured() });
  await open(page, server);
  await page.getByRole('tab', { name: 'Players' }).click();
  await page.getByRole('button', { name: 'Pick: Ines Varga' }).click();
  const dialog = page.getByRole('dialog', { name: 'Your pick' });
  await dialog.getByRole('spinbutton', { name: 'Stake' }).fill('100');
  await dialog.getByRole('radio', { name: 'Day 2' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(dialog.getByRole('radio', { name: 'Top 128' })).toBeChecked();
  await expect(dialog.getByRole('radio', { name: 'Top 128' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('button', { name: 'Place pick' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('radio', { name: 'Top 128' })).toBeFocused();
});

test('while a round is paired, a player already in day 2 shows the record of their open finish', async ({ page }) => {
  const server = new Server();
  const markets = featured().map(m =>
    m.id.startsWith('day2:')
      ? { ...m, status: 'settled' as const, result: 0, records: ['6-0-0'] }
      : { ...m, records: ['8-1-0'] }
  );
  server.state = season({ round: 10, markets });
  await open(page, server);
  await page.getByRole('tab', { name: 'Players' }).click();
  await expect(page.locator('tr', { hasText: 'Ines Varga' }).locator('td.num').first()).toHaveText('8-1-0');
});

/** A weekend board: Test Cup first, carrying the deck and card picks, with Second Cup. */
function weekend() {
  const first = season();
  const board = [first.event.name, 'Second Cup'];
  const second = {
    event: { ...first.event, slug: 'secondcup-2027', name: 'Second Cup', board },
    upcoming: null,
    markets: []
  };
  return {
    ...first,
    event: { ...first.event, board, with: [{ slug: 'secondcup-2027', rk9Id: 'SC1', kind: 'regional' }] },
    more: [second]
  };
}

test('on a weekend board, a deck pick counts copies at both events, and a card pick leads with what it pays at one', async ({
  page
}) => {
  const server = new Server();
  server.state = weekend();
  await open(page, server);
  await page.getByRole('button', { name: 'Pick: Dragapult', exact: true }).click();
  const deck = page.getByRole('dialog', { name: 'Your pick' });
  // Its predicted share of the top cut, at both events' 13 seats.
  const share = BOOK.tiers!.cut[BOOK.decks.indexOf('Dragapult')];
  // As the dialog shows them: to a tenth under ten, rounded down.
  const tenths = (n: number) => (n < 10 ? (Math.floor(n * 10) / 10).toFixed(1) : String(Math.floor(n)));
  const each = tenths(100 / (share * 26));
  await deck.getByRole('radio', { name: 'Top cut' }).click();
  await expect(deck).toContainText('Dragapult makes the top cut');
  await deck.getByRole('spinbutton', { name: 'Stake' }).fill('100');
  await deck.getByRole('button', { name: 'Place pick' }).click();
  // A copy at either event is worth half what one at a lone event would be.
  await expect(deck.getByText(`Pays about ${each} a copy at Test Cup, ${each} at Second Cup.`)).toBeVisible();
  await deck.getByRole('button', { name: 'Done' }).click();
  await expect(page.locator('.dr-row', { hasText: 'Dragapult' }).locator('.dr-held')).toHaveText(
    `You, the top cut: pays about ${each} a copy at Test Cup, ${each} at Second Cup`
  );

  await page.getByRole('tab', { name: 'Cards' }).click();
  await page.getByRole('button', { name: `Pick: ${PICK}` }).click();
  const dialog = page.getByRole('dialog', { name: 'Your pick' });
  await dialog.getByRole('spinbutton', { name: 'Stake' }).fill('90');
  // A safe pick pays one figure, so the form shows one row for it, named as a deck pick's.
  await expect(dialog.locator('.dr-slip-row', { hasText: 'If right at both events' })).toContainText('99');
  await expect(dialog.locator('.dr-slip-row', { hasText: 'Pays at' })).toHaveCount(0);
  await expect(dialog.locator('.dr-slip-row', { hasText: 'If right at one event' })).toContainText('49');
  await dialog.getByRole('button', { name: 'Place pick' }).click();
  // A safe pick pays one figure, so its receipt shows one, in the form's words.
  await expect(dialog.locator('.dr-slip-row', { hasText: 'If right at both events' })).toContainText('99');
  await expect(dialog.locator('.dr-slip-row', { hasText: 'Pays at' })).toHaveCount(0);
  await expect(dialog.locator('.dr-slip-row', { hasText: 'If right at one event' }).locator('b')).toHaveText('49');
  await dialog.getByRole('button', { name: 'Done' }).click();

  await page.getByRole('tab', { name: 'My picks' }).click();
  const row = page.locator('tr', { hasText: 'Dragapult makes the top cut' });
  await expect(row.locator('td').nth(2)).toHaveText(each);
  // A deck pick leads with its icons on a tile.
  await expect(row.locator('.dr-art.is-tile .arche-icons')).toHaveCount(1);
  await expect(page.locator('td', { hasText: PICK })).toContainText(
    'If right at one event: 49. If right at both events: 99.'
  );
});

test('on a weekend board, a card pick that pays a range at both events shows its range at one', async ({ page }) => {
  const server = new Server();
  server.state = weekend();
  await open(page, server);
  // A top cut card whose bonuses pay well past its least.
  const sizes = cardSizes(weekend().event as never);
  const card = cardList(BOOK).find(c => tierOf(c) === 'cut' && maxMultiplier(c, sizes) > 2 * cardOdds(c, sizes).hit)!;
  await page.getByRole('tab', { name: 'Cards' }).click();
  await page.getByRole('searchbox', { name: 'Find a card' }).fill(card.uid);
  await page.getByRole('button', { name: `Pick: ${card.name} (${card.uid}) makes the top cut` }).click();
  const dialog = page.getByRole('dialog', { name: 'Your pick' });
  await dialog.getByRole('spinbutton', { name: 'Stake' }).fill('90');
  const figure = async (label: string) =>
    Number((await dialog.locator('.dr-slip-row', { hasText: label }).locator('b').innerText()).replace(/,/g, ''));
  const least = await figure('Pays at least at both events');
  const most = await figure('Pays at most at both events');
  const range = `${Math.floor(least / 2)}–${Math.floor(most / 2)}`;
  await expect(dialog.locator('.dr-slip-row', { hasText: 'If right at one event' }).locator('b')).toHaveText(range);
  await dialog.getByRole('button', { name: 'Place pick' }).click();
  await expect(dialog.getByRole('heading', { name: 'Picked' })).toBeVisible();
  await expect(dialog.locator('.dr-slip-row', { hasText: 'Pays at least at both events' })).toContainText(
    least.toLocaleString('en-US')
  );
  await expect(dialog.locator('.dr-slip-row', { hasText: 'If right at one event' }).locator('b')).toHaveText(range);
});

/** Picks from last weekend's board of two, Stuttgart and Sydney: a settled card pick, an open deck pick and a match. */
function lastWeekend() {
  const board = ['Stuttgart Regional Championships', 'Sydney Regional Championships'];
  const card = {
    id: 1,
    slug: 'stuttgart-2027',
    board,
    card: 'MEG 114',
    name: "Boss's Orders",
    tier: 'cut',
    stake: 50,
    odds: { hit: 1.1, decks: [], finish: [] },
    safe: true,
    at: NOW,
    result: 'won',
    paid: 27,
    outcome: { decks: 9, placement: 'finals', copies: 2 },
    outcomes: [
      { decks: 9, placement: 'finals', copies: 2 },
      { decks: 0, placement: 'cut', copies: 0 }
    ]
  };
  const pick = { outcome: 0, shares: 1, charge: 10, average: 55, at: NOW };
  const deck = {
    id: 1,
    slug: 'stuttgart-2027',
    board,
    deck: 'Dragapult',
    tier: 'cut',
    stake: 10,
    predicted: 0.1,
    copies: [1.3, 1.3],
    at: NOW
  };
  const match = {
    ...pick,
    id: 2,
    slug: 'sydney-2027',
    board: [board[1], board[0]],
    market: 'match:1:301',
    about: { kind: 'match', names: ['Ines Varga', 'Tobias Wren'], round: 1, table: 301 },
    payout: 18
  };
  return { season: '2027', balance: 947, picks: [match], deckPicks: [deck], cardPicks: [card], house: [] };
}

for (const signedIn of [false, true]) {
  test(`after the board moves on, My picks still names each pick's events and what it pays (${signedIn ? 'signed in' : 'signed out'})`, async ({
    page
  }) => {
    const wallet = lastWeekend();
    const server = new Server();
    await server.serve(page, signedIn);
    await page.route('**/api/draft/me', route => route.fulfill({ json: { wallet } }));
    await page.addInitScript(
      saved => localStorage.setItem('draft-season-v2', saved),
      JSON.stringify({ rev: 1, wallet })
    );
    await page.goto('/tools/draft');
    await page.getByRole('tab', { name: 'My picks' }).click();
    await expect(
      page.getByRole('cell', { name: `${PICK}: Stuttgart: 9 decks, best made the final; Sydney: no deck ran it` })
    ).toBeVisible();
    // Match and player picks name their event too, since both events can share a table.
    await expect(page.getByRole('cell', { name: 'Sydney: Ines Varga wins table 301, round 1' })).toBeVisible();
    await expect(page.locator('tr', { hasText: 'Dragapult makes the top cut' }).locator('td').nth(2)).toHaveText('3.8');
  });
}

test('signed out, a pick has no price-move limit, since a local pick moves no price', async ({ page }) => {
  const server = new Server();
  server.state = season({ round: 1, complete: true, markets: featured() });
  await open(page, server);
  await page.getByRole('tab', { name: 'Players' }).click();
  await page.getByRole('button', { name: 'Pick: Ines Varga' }).click();
  await page.getByRole('radio', { name: 'Top cut' }).click();
  // Signed in, 300 on a 20% player would be past what one account may move it.
  await page.getByRole('spinbutton', { name: 'Stake' }).fill('300');
  await expect(page.getByText('Your picks can move a price')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Place pick' })).toBeEnabled();
});

test('on a weekend board, Cancel hands focus back to the pick on its own event when both share a table', async ({
  page
}) => {
  const server = new Server();
  const board = weekend();
  const paired = { ...board.event, round: 1 };
  server.state = {
    ...board,
    event: paired,
    markets: [table],
    more: [{ ...board.more[0], event: { ...board.more[0].event, round: 1 }, markets: [table] }]
  };
  await open(page, server);
  await page.getByRole('tab', { name: 'Matches' }).click();
  const second = page
    .getByRole('region', { name: 'Second Cup Matches' })
    .getByRole('button', { name: /Ines Varga wins table 301$/ });
  await second.click();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(second).toBeFocused();
});

test('on a weekend board, an event without player picks yet says when they open', async ({ page }) => {
  const server = new Server();
  const board = weekend();
  server.state = {
    ...board,
    event: { ...board.event, round: 1, complete: true },
    markets: featured()
  };
  await open(page, server);
  await page.getByRole('tab', { name: 'Players' }).click();
  const second = page.getByRole('region', { name: 'Second Cup Players' });
  await expect(second).toContainText('Player picks open when round 1 pairs.');
  await expect(second.getByRole('table')).toHaveCount(0);
  await expect(
    page.getByRole('region', { name: 'Test Cup Regional Championships Players' }).getByRole('table')
  ).toBeVisible();
});

test('a tab open across a new season shows its fresh wallet, and saves only to it', async ({ page }) => {
  const server = await open(page);
  await page.getByRole('button', { name: 'Pick: Dragapult', exact: true }).click();
  await page.getByRole('spinbutton', { name: 'Stake' }).fill('100');
  await page.getByRole('button', { name: 'Place pick' }).click();
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page.locator('.dr-balance')).toHaveText('900 points');
  const next = season();
  await server.publish(page, { ...next, season: '2028', event: { ...next.event, slug: 'testcup-2028' } });
  await expect(page.locator('.dr-balance')).toHaveText('1,000 points');
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('draft-season-v2') ?? '{}') as unknown);
  expect(saved).toMatchObject({ wallet: { season: '2028', balance: 1000, picks: [] } });
});

test('a failed account lookup keeps the wallet loading and asks again, rather than starting local play', async ({
  page
}) => {
  const server = new Server();
  await server.serve(page, true);
  await page.addInitScript(() => {
    const wallet = { season: '2027', balance: 400, picks: [], deckPicks: [], cardPicks: [], house: [] };
    localStorage.setItem('draft-season-v2', JSON.stringify({ rev: 1, wallet }));
  });
  let asks = 0;
  await page.route('**/api/me', route => {
    asks += 1;
    return asks === 1
      ? route.fulfill({ status: 503, json: { error: 'Unavailable' } })
      : route.fulfill({ json: { user: { id: 'u1', handle: 'pat' }, providers: ['google'], clerkKey: CLERK } });
  });
  await page.route('**/api/draft/me', route =>
    route.fulfill({
      json: { wallet: { season: '2027', balance: 1240, picks: [], deckPicks: [], cardPicks: [], house: [] } }
    })
  );
  await page.goto('/tools/draft');
  await expect(page.getByRole('heading', { name: 'Test Cup Regional Championships' })).toBeVisible();
  await expect.poll(() => asks).toBe(1);
  // Not this browser's local season.
  await expect(page.locator('.dr-balance')).toHaveText('');
  await page.clock.runFor(1000);
  await expect(page.locator('.dr-balance')).toHaveText('1,240 points');
  expect(asks).toBe(2);
});

test("signed in, the header waits for the server's season rather than showing this browser's", async ({ page }) => {
  const server = new Server();
  await server.serve(page, true);
  await page.addInitScript(() => {
    const wallet = { season: '2027', balance: 400, picks: [], deckPicks: [], cardPicks: [], house: [] };
    localStorage.setItem('draft-season-v2', JSON.stringify({ rev: 1, wallet }));
  });
  let answer = () => {};
  const asked = new Promise<void>(resolve => {
    answer = resolve;
  });
  await page.route('**/api/draft/me', async route => {
    await asked;
    await route.fulfill({
      json: { wallet: { season: '2027', balance: 1240, picks: [], deckPicks: [], cardPicks: [], house: [] } }
    });
  });
  await page.goto('/tools/draft');
  await expect(page.getByRole('heading', { name: 'Test Cup Regional Championships' })).toBeVisible();
  await expect(page.locator('.dr-balance')).toHaveText('');
  answer();
  await expect(page.locator('.dr-balance')).toHaveText('1,240 points');
});

test('an open leaderboard reads again when a pick settles', async ({ page }) => {
  const server = new Server();
  await server.serve(page, true);
  const wallet = { season: '2027', balance: 1000, picks: [], deckPicks: [], cardPicks: [], house: [] };
  await page.route('**/api/draft/me', route => route.fulfill({ json: { wallet } }));
  let points = 1000;
  const at: string[] = [];
  await page.route('**/api/draft/leaderboard**', route => {
    at.push(new URL(route.request().url()).searchParams.get('at') ?? '');
    return route.fulfill({ json: { ...LEADERS, top: [{ handle: 'pat', points, rank: 1 }], mine: null } });
  });
  await page.goto('/tools/draft');
  await page.getByRole('tab', { name: 'Leaderboard' }).click();
  await expect(page.getByRole('row', { name: '1 pat 1,000' })).toBeVisible();
  points = 1024;
  const settled = { ...featured()[0], status: 'settled' as const, result: 0 };
  await server.publish(page, season({ markets: [settled] }));
  await expect(page.getByRole('row', { name: '1 pat 1,024' })).toBeVisible();
  // The shared ranks are keyed on what the page saw settle, every part of it a value.
  expect(at.at(-1)).toBe(`${SLUG}::0:1`);
});

test('a lists file that fails to load leaves a local card pick open, and the next read settles it', async ({
  page
}) => {
  const server = new Server();
  const done = season({ round: 18, complete: true });
  server.state = { ...done, event: { ...done.event, finished: true, listed: ['day2', 't128', 'cut'] } };
  const pick = {
    id: 1,
    slug: SLUG,
    card: 'MEG 114',
    name: "Boss's Orders",
    tier: 'cut',
    stake: 50,
    odds: { hit: 1.1, decks: [], finish: [] },
    safe: true,
    at: NOW
  };
  await page.addInitScript(
    saved => localStorage.setItem('draft-season-v2', saved),
    JSON.stringify({
      rev: 1,
      wallet: { season: '2027', balance: 950, picks: [], deckPicks: [], cardPicks: [pick], house: [] }
    })
  );
  const lists = {
    cards: { 'MEG 114': { cut: { decks: 9, placement: 'finals', copies: 2 } } },
    decks: { day2: {}, t128: {}, cut: {} },
    coverage: { day2: 1, t128: 1, cut: 1 },
    final: true
  };
  let reads = 0;
  await page.route('**/live/v1/draft/lists/TC001.json', route => {
    reads += 1;
    return reads === 1 ? route.fulfill({ status: 404, body: '' }) : route.fulfill({ json: lists });
  });
  await open(page, server);
  await expect.poll(() => reads).toBe(1);
  await page.getByRole('tab', { name: 'My picks' }).click();
  // Still open, not refunded: the server settled from this file.
  await expect(page.getByRole('heading', { name: 'Open' })).toBeVisible();
  await expect(page.locator('.dr-balance')).toHaveText('950 points');
  await page.clock.runFor(REFRESH_MS);
  await expect(page.locator('.dr-balance')).toHaveText('1,005 points');
  await expect(page.getByRole('heading', { name: 'Open' })).toHaveCount(0);
});

test('signed in, a pick open on an earlier board settles in the header on the next minute', async ({ page }) => {
  const server = new Server();
  await server.serve(page, true);
  const pick = {
    id: 1,
    slug: 'earlier-2027',
    market: 'cut:ines varga|DE',
    about: { kind: 'cut', names: ['Ines Varga'] },
    outcome: 0,
    shares: 1,
    charge: 100,
    payout: 324,
    average: 30,
    at: NOW
  };
  const pending = { season: '2027', balance: 811, picks: [pick], deckPicks: [], cardPicks: [], house: [] };
  const settled = { ...pending, balance: 1135, picks: [{ ...pick, result: 'won' }] };
  let reads = 0;
  await page.route('**/api/draft/me', route => {
    reads += 1;
    return route.fulfill({ json: { wallet: reads === 1 ? pending : settled } });
  });
  await page.goto('/tools/draft');
  await expect(page.locator('.dr-balance')).toHaveText('811 points');
  // Nothing on this board changed; the server settled the earlier one.
  await server.publish(page, server.state);
  await expect(page.locator('.dr-balance')).toHaveText('1,135 points');
});
