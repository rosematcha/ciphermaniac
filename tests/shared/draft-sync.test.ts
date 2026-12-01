/**
 * The house settling a real event: Stuttgart 2027's live rounds as the poller
 * published them (trimmed to the top tables and ten players' tables), its
 * players file, and its lists' outcomes from the production release.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  cardGate,
  DECK_ID,
  deckMarket,
  type Market,
  newWallet,
  outcomeOf,
  type Pick,
  quoteCard,
  settleCard,
  settleHouse,
  settlePick
} from '../../shared/draft/book.ts';
import { cardList } from '../../shared/draft/cards.ts';
import { chancesOf, weigh, winChance } from '../../shared/draft/chances.ts';
import { type EventState, structureFor } from '../../shared/draft/event.ts';
import type { LiveMatch, LiveRound } from '../../shared/live/types.ts';
import { prices } from '../../shared/draft/lmsr.ts';
import { advance, nextState, RESULT_LAG_MS, roundsWanted } from '../../shared/draft/sync.ts';
import { seatKey } from '../../shared/live/view.ts';
import { eventState } from '../__utils__/draft/state.ts';
import {
  BOOK_JSON,
  FIXTURE,
  indexAt,
  LISTS,
  paired,
  RECORDS,
  ROUND_MS,
  roundOf
} from '../__utils__/draft/stuttgart.ts';

const BOOK = BOOK_JSON;
const STRUCTURE = structureFor(FIXTURE.field);
const updatedAt = (n: number) => Date.parse(FIXTURE.rounds[n].updatedAt);

interface Step {
  event: EventState;
  markets: Market[];
}

/** One house step at round `n`, reading only the round files it asks for, at `now`. */
function stepTo(
  before: Step,
  n: number,
  complete: boolean,
  now = updatedAt(n) - (complete ? 0 : ROUND_MS) + 60_000
): Step {
  const index = indexAt(n, complete);
  const wanted = roundsWanted(before.event, before.markets, index);
  const rounds = new Map(wanted.map(r => [r, roundOf(r, r !== n || complete)]));
  return advance(
    before.event,
    before.markets,
    { index, rounds, records: RECORDS, lists: complete && n === 18 ? LISTS : null },
    now
  );
}

const START: Step = { event: eventState({ field: FIXTURE.field }), markets: [deckMarket(BOOK)] };
const byId = (step: Step, id: string) => step.markets.find(m => m.id === id)!;
const result = (step: Step, id: string) => {
  const m = byId(step, id);
  return m.status === 'open' ? null : m.status === 'void' ? 'void' : m.result;
};

function walk(to: number): Step[] {
  const steps = [stepTo(START, 1, false)];
  for (let n = 1; n <= to; n += 1) {
    if (n > 1) {
      steps.push(stepTo(steps.at(-1)!, n, false));
    }
    steps.push(stepTo(steps.at(-1)!, n, true));
  }
  return steps;
}

const FULL = walk(18);
const at = (n: number, complete = true) => FULL[complete ? 2 * n - 1 : 2 * n - 2];

const PATZ = 'julian patz|DE';
const MAZUR = 'colin mazur|AT';
const QUINNEY = 'mcelroy quinney|UK';
const KAYAER = 'barkin kayaer|CH';
const GUERRERO = 'raul guerrero solano|ES';

test("the field is round 1's players, and Stuttgart's day 1 is eight rounds to 16 points", () => {
  const matches = FIXTURE.rounds[1].matches.slice(0, 3);
  const fresh = nextState(eventState(), {
    index: indexAt(1, false),
    rounds: new Map([[1, { ...FIXTURE.rounds[1], matches }]]),
    records: null,
    lists: null
  });
  assert.equal(fresh.field, matches.flatMap(m => m.seats).length);
  assert.deepEqual(STRUCTURE, { field: 2698, day1: 8, line: 16, swiss: 14 });
});

test('when round 1 pairs, the house features players from their records and opens the top tables', () => {
  const first = at(1, false);
  const featured = first.markets.filter(m => m.kind === 'player');
  assert.equal(featured.length, RECORDS.size);
  assert.equal(first.markets.filter(m => m.kind === 'day2').length, RECORDS.size);
  const patz = byId(first, `player:${PATZ}`);
  const chances = chancesOf(RECORDS.get(PATZ)!, STRUCTURE, { points: 0, played: 0 });
  // Openers under the market's 3% floor are lifted to it.
  assert.ok(Math.abs(prices(patz.q, patz.b)[0] - Math.max(0.03, chances.top8)) < 1e-9);
  const tables = first.markets.filter(m => m.kind === 'match');
  assert.deepEqual(
    tables.map(m => m.table),
    [301, 302, 303, 304]
  );
});

test('without the players file, the top tables still open, priced as the field, and nobody is featured yet', () => {
  const index = indexAt(1, false);
  const live = { index, rounds: new Map([[1, roundOf(1, false)]]), records: null, lists: null };
  const opened = advance(START.event, START.markets, live, updatedAt(1) - ROUND_MS + 60_000);
  assert.equal(opened.markets.filter(m => m.kind === 'player').length, 0);
  const tables = opened.markets.filter(m => m.kind === 'match');
  assert.equal(tables.length, 4);
  assert.ok(tables.every(m => Math.abs(prices(m.q, m.b)[0] - 0.5) < 0.2));
});

test("match picks open from the players' records and standings", () => {
  const table = at(9, false).markets.find(m => m.id === 'match:9:301')!;
  const [a, b] = paired(FIXTURE.rounds[9]).matches.find(m => m.table === 301)!.seats;
  const guess = (seat: typeof a) =>
    weigh(
      RECORDS.get(table.keys![table.names.indexOf(seat.name)]) ?? { events: 0, day2s: 0, topCuts: 0 },
      { points: seat.points, played: seat.wins + seat.losses + seat.ties },
      STRUCTURE
    );
  const chance = winChance(guess(a), guess(b));
  assert.ok(Math.abs(prices(table.q, table.b)[0] - Math.max(0.1, Math.min(0.9, chance))) < 1e-9);
});

test('a match result settles its table, and a tie refunds', () => {
  // Round 9, table 301: Julian Patz beat Achille Poupard. Table 303 was a tie.
  assert.equal(result(at(9, false), 'match:9:301'), null);
  assert.equal(result(at(9), 'match:9:301'), 0);
  assert.equal(result(at(9), 'match:9:303'), 'void');
});

test('a match pick placed after its table could show a result is refunded', () => {
  const market = byId(at(9), 'match:9:301');
  assert.equal(market.voidAfter, updatedAt(9) - RESULT_LAG_MS);
  const pick = (time: number): Pick => ({
    id: 1,
    slug: 'stuttgart-2027',
    market: market.id,
    about: { kind: 'match', names: market.names },
    outcome: 0,
    shares: 1,
    charge: 60,
    payout: 100,
    average: 60,
    at: time
  });
  assert.equal(settlePick(pick(at(9, false).event.postedAt + 1000), market).result, 'won');
  assert.equal(settlePick(pick(market.voidAfter!), market).result, 'refunded');
});

test('a player who drops settles as no, at once', () => {
  // Barkin Kayaer dropped after round 4.
  assert.equal(result(at(3), `day2:${KAYAER}`), null);
  assert.equal(result(at(4), `day2:${KAYAER}`), 1);
  assert.equal(result(at(4), `player:${KAYAER}`), 1);
});

test('a player who can no longer reach the day 2 line misses day 2 and the top 8 straight away', () => {
  const settledAt = FULL.findIndex(s => result(s, `day2:${QUINNEY}`) !== null);
  assert.ok(settledAt > 0 && settledAt <= 16, `settled at step ${settledAt}`);
  assert.equal(result(FULL[settledAt], `day2:${QUINNEY}`), 1);
  assert.equal(result(FULL[settledAt], `player:${QUINNEY}`), 1);
});

test("day 2 settles yes as soon as a player is on the line's points in day 1", () => {
  // Julian Patz went 6-0 (18 points) in round 6; Colin Mazur reached 16 in round 8, the last of day 1.
  assert.equal(result(at(6, false), `day2:${PATZ}`), null);
  assert.equal(result(at(6), `day2:${PATZ}`), 0);
  assert.equal(result(at(6), `player:${PATZ}`), null);
  assert.equal(result(at(8, false), `day2:${MAZUR}`), null);
  assert.equal(result(at(8), `day2:${MAZUR}`), 0);
});

test('a player who drops in day 2 misses the top 8', () => {
  assert.equal(result(at(9), `player:${GUERRERO}`), null);
  assert.equal(result(at(10), `player:${GUERRERO}`), 1);
});

test('a confirmed bye at round 1 pairing is not play: the top tables open', () => {
  const round = roundOf(1, false);
  const [seat] = round.matches[0].seats;
  const bye = { table: 0, seats: [{ ...seat, name: 'Bye Taker', result: 'win' as const }], complete: true };
  const live = {
    index: indexAt(1, false),
    rounds: new Map([[1, { ...round, matches: [...round.matches, bye] }]]),
    records: RECORDS,
    lists: null
  };
  const first = advance(START.event, START.markets, live, updatedAt(1) - ROUND_MS + 60_000);
  assert.ok(first.event.postedAt > 0);
  assert.equal(first.markets.filter(m => m.kind === 'match').length, 4);
});

test('results only submitted keep player picks shut and unpriced until the poller confirms the round', () => {
  const playing = at(2, false);
  const round = roundOf(2, true);
  const submitted = {
    ...round,
    matches: round.matches.map(m => ({ ...m, complete: false, submitted: 'p1' as const }))
  };
  const live = {
    index: { ...indexAt(2, false), playing: 0 },
    rounds: new Map([[2, submitted]]),
    records: RECORDS,
    lists: null
  };
  const next = advance(playing.event, playing.markets, live, updatedAt(2));
  assert.equal(next.event.complete, false);
  assert.equal(byId(next, `day2:${PATZ}`).version, byId(playing, `day2:${PATZ}`).version);
  assert.equal(byId(at(2), `day2:${PATZ}`).version, byId(playing, `day2:${PATZ}`).version + 1);
});

test('the top 8 settles from the top cut: in it is yes, missing the cut is no', () => {
  assert.equal(result(at(15, false), `player:${MAZUR}`), 1);
  assert.equal(result(at(15), `player:${PATZ}`), null);
  assert.equal(result(at(16, false), `player:${PATZ}`), 0);
});

test('when results post, the house moves each open player pick to its fair price before picks reopen', () => {
  const playing = at(2, false);
  const done = at(2);
  const before = byId(playing, `day2:${PATZ}`);
  const after = byId(done, `day2:${PATZ}`);
  assert.equal(after.version, before.version + 1);
  const seat = FIXTURE.rounds[2].matches.flatMap(m => m.seats).find(s => s.name === 'Julian Patz')!;
  const fair = chancesOf(RECORDS.get(PATZ)!, STRUCTURE, { points: seat.points, played: 2 });
  assert.ok(Math.abs(prices(after.q, after.b)[0] - Math.min(0.97, Math.max(0.03, fair.day2))) < 1e-9);
  // Nothing moves while a round is only paired.
  assert.equal(byId(at(3, false), `day2:${PATZ}`).version, after.version);
});

test('once the final is over, a market the rounds never decided is refunded', () => {
  // The top 8's tables paired, then the poller skipped to the final: their results never showed.
  const paired16 = stepTo(at(15), 16, false);
  const rounds = new Map([
    [15, roundOf(15, true)],
    [16, roundOf(16, false)],
    [18, roundOf(18, true)]
  ]);
  const live = { index: indexAt(18, true), rounds, records: RECORDS, lists: LISTS };
  const ended = advance(paired16.event, paired16.markets, live, updatedAt(18));
  const tables = ended.markets.filter(m => m.round === 16);
  assert.equal(tables.length, 4);
  assert.ok(paired16.markets.filter(m => m.round === 16).every(m => m.status === 'open'));
  assert.ok(tables.every(m => m.status === 'void'));
  assert.equal(result(ended, DECK_ID), 0 + BOOK.decks.indexOf('Slowking'));
});

test('the deck market settles on the champion deck once the lists are in', () => {
  const last = FULL.at(-1)!;
  assert.equal(result(at(18, false), DECK_ID), null);
  assert.equal(last.event.listed, true);
  assert.equal(byId(last, DECK_ID).result, BOOK.decks.indexOf('Slowking'));
});

test('a card pick and the house offer settle from the lists', () => {
  const cards = cardList(BOOK);
  const boss = cards.find(c => c.name === "Boss's Orders")!;
  const quoted = quoteCard({ event: START.event, now: 0 }, boss, { stake: 100 }, newWallet('2027'));
  assert.ok(quoted.ok);
  const settled = settleCard({ ...quoted.pick, id: 1 }, outcomeOf(LISTS, boss.uid, quoted.pick.tier));
  // Nine of Stuttgart's thirteen cut decks ran it; the best of them made the final.
  assert.deepEqual(settled.outcome, { decks: 9, placement: 'finals', copies: 3 });
  assert.equal(settled.result, 'won');
  assert.equal(settled.paid, Math.floor(100 * quoted.pick.odds.hit));
  const missed = cards.find(c => !LISTS.cards[c.uid] && c.decks.some(rate => rate > 0))!;
  assert.equal(settleCard({ ...quoted.pick, card: missed.uid, id: 2 }, outcomeOf(LISTS, missed.uid, 'cut')).paid, 0);
  assert.equal(
    settleHouse({ slug: 'stuttgart-2027', card: boss.uid }, outcomeOf(LISTS, boss.uid, 'cut')).result,
    'won'
  );
});

/** Round 1 complete, with table 301 changed by `change`. */
const withTable301 = (change: (m: LiveMatch) => LiveMatch): LiveRound => ({
  ...FIXTURE.rounds[1],
  matches: FIXTURE.rounds[1].matches.map(m => (m.table === 301 ? change(m) : m))
});

test('a match pays the player who won it, though the result lists the seats the other way round', () => {
  const paired = at(1, false);
  const keys = byId(paired, 'match:1:301').keys!;
  const live = (round: LiveRound) => ({
    index: indexAt(1, true),
    rounds: new Map([[1, round]]),
    records: null,
    lists: null
  });
  const reversed = advance(
    paired.event,
    paired.markets,
    live(withTable301(m => ({ ...m, seats: [...m.seats].reverse() }))),
    updatedAt(1)
  );
  const winner = FIXTURE.rounds[1].matches.find(m => m.table === 301)!.seats.find(s => s.result === 'win')!;
  assert.equal(result(reversed, 'match:1:301'), keys.indexOf(seatKey(winner)));
  // A table whose players changed is refunded.
  const changed = advance(
    paired.event,
    paired.markets,
    live(withTable301(m => ({ ...m, seats: [m.seats[0], { ...m.seats[1], name: 'Someone Else' }] }))),
    updatedAt(1)
  );
  assert.equal(result(changed, 'match:1:301'), 'void');
});

test("card picks close at round 1's first result, though its pairings posted a minute ago", () => {
  const paired = at(1, false);
  const now = paired.event.postedAt + 60_000;
  const played = FIXTURE.rounds[1].matches.find(m => m.seats.length === 2 && m.complete)!;
  const first = {
    ...roundOf(1, false),
    matches: roundOf(1, false).matches.map(m => (m.table === played.table ? played : m))
  };
  const index = { ...indexAt(1, false), hash: 'r1-first-result' };
  const next = advance(
    paired.event,
    paired.markets,
    { index, rounds: new Map([[1, first]]), records: null, lists: null },
    now
  );
  assert.equal(cardGate(paired.event, now).open, true);
  assert.deepEqual(cardGate(next.event, now), { open: false, note: 'Closed when round 1 started' });
});
