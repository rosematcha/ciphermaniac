/**
 * Same-weekend events as one Draft board: the deck and card picks they share
 * are priced on both events' fields and pay the average of the two, and close
 * when round 1 pairs or starts at any of them.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { boardBook } from '../../shared/draft/board.ts';
import {
  boardCardGate,
  cardRoom,
  deckGate,
  deckList,
  type ListOutcomes,
  newWallet,
  quoteCard,
  settleCard,
  settleWallet
} from '../../shared/draft/book.ts';
import { type CardBook, cardList, isSafe } from '../../shared/draft/cards.ts';
import type { EventState } from '../../shared/draft/event.ts';
import { weekendOf } from '../../shared/live/draftDay.ts';
import { cardOutcome, playOut } from '../__utils__/draft/replay.ts';
import { BOOK, CARD_LIST } from '../__utils__/draft/sim.ts';
import { eventState, REPLAY_EVENT } from '../__utils__/draft/state.ts';

test('Atlanta and Sydney, whose round 1s are on January 16, are one weekend; Las Vegas is not', () => {
  const atlanta = weekendOf({ kind: 'regional', firstDay: '2027-01-15' });
  assert.equal(atlanta, '2027-01-16');
  assert.equal(weekendOf({ kind: 'regional', firstDay: '2027-01-16' }), atlanta);
  // An international's round 1 is a Friday: the same weekend's Saturday.
  assert.equal(weekendOf({ kind: 'international', firstDay: '2027-01-15' }), atlanta);
  assert.notEqual(weekendOf({ kind: 'regional', firstDay: '2026-12-04' }), atlanta);
});

/** A second event's book: the first deck twice as common, the rest scaled to fit. */
function otherBook(): CardBook {
  const first = BOOK.shares[0] * 2;
  const scale = (BOOK.shares.reduce((a, b) => a + b) - first) / (BOOK.shares.reduce((a, b) => a + b) - BOOK.shares[0]);
  return { ...BOOK, shares: BOOK.shares.map((share, i) => (i === 0 ? first : share * scale)) };
}

test("a board prices each card at the average of its chance at each event, weighted by the events' fields", () => {
  const other = otherBook();
  const rates = (book: CardBook) => new Map(cardList(book).map(c => [c.uid, c.rate]));
  const [a, b] = [rates(BOOK), rates(other)];
  const regionals = new Map(cardList(boardBook([BOOK, other], ['regional', 'regional'])).map(c => [c.uid, c.rate]));
  for (const [uid, rate] of regionals) {
    assert.ok(Math.abs(rate - ((a.get(uid) ?? 0) + (b.get(uid) ?? 0)) / 2) < 1e-9, uid);
  }
  // An international draws more players than a regional, so its field counts for more.
  const mixed = boardBook([BOOK, other], ['regional', 'international']);
  assert.ok(Math.abs(mixed.shares[0] - (450 * BOOK.shares[0] + 550 * other.shares[0]) / 1000) < 1e-9);
  assert.equal(boardBook([BOOK], ['regional']), BOOK);
});

test("a board predicts each deck's finishes at the average of its events' predictions", () => {
  const tiered = (book: CardBook, scale: number): CardBook => ({
    ...book,
    tiers: { day2: book.shares.map(x => x * scale), t128: book.shares, cut: book.shares }
  });
  const board = deckList(boardBook([tiered(BOOK, 1), tiered(otherBook(), 2)], ['regional', 'regional']));
  const other = otherBook();
  assert.ok(Math.abs(board[0].tiers.day2 - (BOOK.shares[0] + 2 * other.shares[0]) / 2) < 1e-9);
  // A book without predictions offers no deck picks, and nor does a board with one.
  assert.deepEqual(deckList(boardBook([tiered(BOOK, 1), other], ['regional', 'regional'])), []);
});

test('a card in one top cut and not the other pays half its hit', () => {
  const boss = CARD_LIST.find(c => c.name === "Boss's Orders")!;
  const quoted = quoteCard({ event: REPLAY_EVENT, now: 0 }, boss, { stake: 100 }, newWallet('2027'));
  assert.ok(quoted.ok);
  const pick = { ...quoted.pick, id: 1 };
  const hit = { decks: 1, placement: 'cut' as const, copies: 2 };
  const miss = { decks: 0, placement: 'cut' as const, copies: 0 };
  const one = settleCard(pick, [hit]).paid ?? 0;
  const half = settleCard(pick, [hit, miss]);
  assert.equal(half.paid, Math.floor((100 * pick.odds.hit) / 2));
  assert.ok(Math.abs((half.paid ?? 0) - one / 2) <= 1);
  assert.deepEqual(half.outcomes, [hit, miss]);
  const full = { coverage: { cut: 1, t128: 1, day2: 1 }, final: true };
  const lists: ListOutcomes[] = [
    { cards: { [boss.uid]: { cut: hit } }, decks: { day2: {}, t128: {}, cut: {} }, ...full },
    { cards: {}, decks: { day2: {}, t128: {}, cut: {} }, ...full }
  ];
  const wallet = { ...newWallet('2027'), cardPicks: [pick] };
  const listed = new Map([[pick.slug, { lists, tiers: ['cut' as const] }]]);
  assert.equal(settleWallet(wallet, new Map(), listed).cardPicks[0].paid, half.paid);
});

test('over many weekends, no tier of board card picks pays back more than was staked', () => {
  const sizes = { cut: 8, day2: 92 };
  const returned = { cut: 0, day2: 0 };
  const staked = { cut: 0, day2: 0 };
  const cards = cardList(boardBook([BOOK, BOOK], ['regional', 'regional']));
  for (let seed = 1; seed <= 12; seed += 2) {
    const played = [playOut(seed), playOut(seed + 1)];
    let wallet = { ...newWallet('2027'), balance: 10_000_000 };
    for (const [i, card] of cards.entries()) {
      const stake = Math.min(100, cardRoom(wallet, REPLAY_EVENT.slug, isSafe(card, sizes)));
      const quoted = stake > 0 ? quoteCard({ event: REPLAY_EVENT, now: 0 }, card, { stake }, wallet) : null;
      if (!quoted?.ok) {
        continue;
      }
      const pick = { ...quoted.pick, id: i + 1 };
      wallet = { ...wallet, cardPicks: [...wallet.cardPicks, pick] };
      const index = CARD_LIST.findIndex(c => c.uid === card.uid);
      const settled = settleCard(
        pick,
        played.map(p => cardOutcome(p, index))
      );
      returned[settled.tier] += settled.paid ?? 0;
      staked[settled.tier] += settled.stake;
    }
  }
  assert.ok(returned.cut / staked.cut <= 1, `top cut returns ${returned.cut / staked.cut}`);
  assert.ok(returned.day2 / staked.day2 <= 1, `day 2 returns ${returned.day2 / staked.day2}`);
});

test("a board's shared picks close with its event furthest along", () => {
  const atlanta = eventState({ slug: 'atlanta-2027' });
  const sydney = eventState({ slug: 'sydney-2027', round: 3, complete: true, field: 600 });
  assert.equal(deckGate([atlanta]).open, true);
  assert.equal(deckGate([atlanta, sydney]).open, false);
  const boss = CARD_LIST.find(c => c.name === "Boss's Orders")!;
  assert.deepEqual(
    quoteCard({ event: atlanta, now: 0, board: [atlanta, sydney] }, boss, { stake: 50 }, newWallet('2027')),
    {
      ok: false,
      reason: 'closed'
    }
  );
});

test("a board's card picks close when round 1 starts at any of its events, even one level with the lead", () => {
  // Both on round 1 with no results: Atlanta, the lead, paired a minute ago; Sydney paired ten minutes ago and is playing.
  const now = 3_600_000;
  const atlanta = eventState({ slug: 'atlanta-2027', round: 1, postedAt: now - 60_000, field: 600 });
  const sydney = eventState({ slug: 'sydney-2027', round: 1, postedAt: now - 600_000, field: 600 });
  assert.deepEqual(boardCardGate([atlanta, sydney], now), { open: false, note: 'Closed when round 1 started' });
  assert.equal(boardCardGate([atlanta], now).open, true);
  const boss = CARD_LIST.find(c => c.name === "Boss's Orders")!;
  const quote = (board: EventState[]) =>
    quoteCard({ event: atlanta, now, board }, boss, { stake: 50 }, newWallet('2027'));
  assert.equal(quote([atlanta]).ok, true);
  assert.deepEqual(quote([atlanta, sydney]), { ok: false, reason: 'closed' });
});
