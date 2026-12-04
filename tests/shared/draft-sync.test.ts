/**
 * The house settling a real event: Stuttgart 2027's live rounds as the poller
 * published them (trimmed to the top tables and ten players' tables), its
 * players file, and its lists' outcomes from the production release.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  cardGate,
  type CardPick,
  deckGate,
  gate,
  hitKeys,
  houseListed,
  type ListOutcomes,
  type Market,
  newWallet,
  NO_LISTS,
  outcomeOf,
  type Pick,
  quoteCard,
  settleCard,
  settleDeck,
  settleHouse,
  settleListed,
  settlePick
} from '../../shared/draft/book.ts';
import { type CardInfo, cardList, type CardOutcome, type CardTier, tierOf } from '../../shared/draft/cards.ts';
import { chancesOf, weigh, winChance } from '../../shared/draft/chances.ts';
import { type EventState, LIST_TIERS, structureFor } from '../../shared/draft/event.ts';
import type { LiveMatch, LiveRound, LiveSeat } from '../../shared/live/types.ts';
import { readLists } from '../../shared/draft/files.ts';
import { prices } from '../../shared/draft/lmsr.ts';
import {
  advance,
  fieldMarket,
  fieldMarkets,
  listsFinal,
  listsWanted,
  nextState,
  priceField,
  RESULT_LAG_MS,
  roundsWanted,
  seatsOf,
  tiersListed
} from '../../shared/draft/sync.ts';
import { seatKey } from '../../shared/live/view.ts';
import { eventState } from '../__utils__/draft/state.ts';
import {
  BOOK_JSON,
  FIXTURE,
  indexAt,
  LISTS,
  LISTS_JSON,
  paired,
  PLAYER_ROWS,
  RECORDS,
  ROUND_MS,
  roundOf
} from '../__utils__/draft/stuttgart.ts';

const BOOK = BOOK_JSON;
/** The field as the poller priced it from the roster before round 1: round 1's players, at 0-0. */
const FIELD = { ...priceField(seatsOf(roundOf(1, false)), RECORDS), round: 0, at: 1 };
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
    { index, rounds, records: RECORDS, lists: complete && n === 18 ? [LISTS] : null },
    now
  );
}

const PRE = eventState({ field: FIXTURE.field });
/** Every finish of a player's, opened from the field as a first pick on each opens it. */
const opened = (event: EventState, field: typeof FIELD, key: string) =>
  LIST_TIERS.flatMap(tier => fieldMarket(event, field, `${tier}:${key}`) ?? []);
/** Before round 1, the players file's players picked: their markets open from the field. */
const START: Step = {
  event: PRE,
  markets: FIELD.players.filter(p => RECORDS.has(p.key)).flatMap(p => opened(PRE, FIELD, p.key))
};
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

test('the field prices every player round 1 seats, one the players file lacks as the field, best chance of the cut first', () => {
  const seats = seatsOf(roundOf(1, false)).filter(seat => !seat.dropped);
  assert.equal(FIELD.players.length, seats.length);
  assert.equal(FIELD.field, seats.length);
  const unknown = FIELD.players.find(p => !RECORDS.has(p.key));
  assert.deepEqual(unknown?.season, { events: 0, day2s: 0, topCuts: 0 });
  assert.ok(FIELD.players.every((p, i) => i === 0 || FIELD.players[i - 1].cut >= p.cut));
});

test("a player's first pick opens their market at the field's price, and round 1's tables open where picked players have the most chance", () => {
  const first = at(1, false);
  const picked = first.markets.filter(m => m.kind === 'cut');
  assert.equal(picked.length, PLAYER_ROWS);
  const patz = byId(first, `cut:${PATZ}`);
  // The poller prices from round 1's field: here the trimmed fixture's, in production every player.
  const chances = chancesOf(RECORDS.get(PATZ)!, structureFor(FIELD.field), { points: 0, played: 0 });
  // Openers under the market's 3% floor are lifted to it.
  assert.ok(Math.abs(prices(patz.q, patz.b)[0] - Math.max(0.03, chances.cut)) < 1e-9);
  assert.equal(patz.pricedAt, FIELD.at);
  const chance = new Map(picked.map(m => [m.keys![0], prices(m.q, m.b)[0]]));
  const pull = (m: LiveMatch) => m.seats.reduce((sum, seat) => sum + (chance.get(seatKey(seat)) ?? 0), 0);
  const tables = first.markets.filter(m => m.kind === 'match').map(m => m.table);
  const pulls = FIXTURE.rounds[1].matches.map(m => ({ table: m.table, pull: pull(m) }));
  const least = Math.min(...pulls.filter(p => tables.includes(p.table)).map(p => p.pull));
  assert.equal(tables.length, 4);
  assert.ok(least > 0);
  assert.ok(pulls.every(p => tables.includes(p.table) || p.pull <= least));
  assert.notDeepEqual(tables, [301, 302, 303, 304]);
});

test("a player's market opens only from a field priced as the event stands, and only on a finish still in play", () => {
  const id = `cut:${PATZ}`;
  assert.ok(fieldMarket(PRE, FIELD, id));
  assert.equal(fieldMarket(PRE, FIELD, 'cut:nobody here|US'), null);
  const r1 = at(1).event;
  assert.equal(fieldMarket(r1, FIELD, id), null, 'priced before round 1');
  const after = { ...FIELD, round: 1, complete: true };
  assert.ok(fieldMarket(r1, after, id));
  assert.equal(fieldMarket(r1, { ...after, complete: false }, id), null);
  const day2 = at(9).event;
  assert.equal(fieldMarket(day2, { ...after, round: 9 }, `day2:${PATZ}`), null);
  assert.ok(fieldMarket(day2, { ...after, round: 9 }, id));
  // A browser quotes those nobody has opened alike; from a field priced before the latest results, they take no picks.
  const quoted = fieldMarkets(r1, FIELD, new Set([id]));
  assert.ok(quoted.length > 0 && quoted.every(m => m.unopened === 'stale' && m.id !== id));
  assert.equal(gate(r1, quoted[0], updatedAt(1) + 60_000).open, false);
  assert.ok(fieldMarkets(r1, after, new Set()).every(m => m.unopened === 'current'));
});

test("a finish a player's standing already decides doesn't open: none short of day 2's line, no day 2 for one on it", () => {
  const r6 = at(6).event;
  const seats = seatsOf(roundOf(6, true)).filter(seat => !seat.dropped);
  const field = { ...priceField(seats, RECORDS, FIXTURE.field), round: 6, complete: true, at: 1 };
  const reach = (seat: LiveSeat) => seat.points + 3 * (STRUCTURE.day1 - seat.wins - seat.losses - seat.ties);
  const short = seatKey(seats.find(seat => reach(seat) < STRUCTURE.line)!);
  const made = seatKey(seats.find(seat => seat.points >= STRUCTURE.line)!);
  assert.deepEqual(opened(r6, field, short), []);
  assert.deepEqual(
    opened(r6, field, made).map(m => m.kind),
    ['t128', 'cut']
  );
  const quoted = fieldMarkets(r6, field, new Set()).map(m => m.id);
  assert.ok(!quoted.some(id => id.endsWith(`:${short}`) || id === `day2:${made}`));
});

test('the top cut opens every table', () => {
  const cut = at(15, false).markets.filter(m => m.kind === 'match' && m.round === 15);
  // The trimmed fixture's round 15 has five tables, more than Swiss opens, and byes at table 0.
  const tables = FIXTURE.rounds[15].matches.filter(m => m.table > 0 && m.seats.length === 2);
  assert.equal(tables.length, 5);
  assert.deepEqual(
    cut.map(m => m.table),
    tables.map(m => m.table)
  );
});

test("the house opens no player's market itself, and the top tables open priced as the field without records", () => {
  const index = indexAt(1, false);
  const live = { index, rounds: new Map([[1, roundOf(1, false)]]), records: null, lists: null };
  const step = advance(PRE, [], live, updatedAt(1) - ROUND_MS + 60_000);
  assert.equal(step.markets.filter(m => m.kind !== 'match').length, 0);
  const tables = step.markets.filter(m => m.kind === 'match');
  assert.equal(tables.length, 4);
  assert.ok(tables.every(m => Math.abs(prices(m.q, m.b)[0] - 0.5) < 0.2));
});

test("a finish the field prices as sure doesn't open, though its sum of guesses falls a rounding short of 1", () => {
  const r13 = at(13).event;
  const field = { ...priceField(seatsOf(roundOf(13, true)), RECORDS, FIXTURE.field), round: 13, complete: true, at: 1 };
  const patz = field.players.find(p => p.key === PATZ)!;
  assert.ok(patz.cut > 0.999999 && patz.cut < 1, 'the model all but rules it in');
  assert.equal(fieldMarket(r13, field, `cut:${PATZ}`), null);
});

test('in day 2, a player is out of the cut on points counting players who dropped from the round, as the house counts them', () => {
  const seats = seatsOf(roundOf(12, true)).filter(seat => !seat.dropped);
  const priced = (counted: LiveSeat[]) =>
    priceField(seats, RECORDS, FIXTURE.field, counted).players.find(p => p.key === PATZ)!.cut;
  const patz = seats.find(seat => seatKey(seat) === PATZ)!;
  // Sixteen who dropped with more points than Patz can still reach.
  const ahead = Array.from({ length: 16 }, (_, i): LiveSeat => ({
    ...patz,
    name: `Gone ${i}`,
    points: patz.points + 9,
    dropped: true
  }));
  assert.ok(priced(seats) > 0);
  assert.equal(priced([...seats, ...ahead]), 0);
});

test('a Swiss round opens the tables with the most points between their players, whoever has been picked', () => {
  const opened = new Set(at(6, false).markets.flatMap(m => (m.kind === 'match' && m.round === 6 ? [m.table] : [])));
  const points = (m: LiveMatch) => m.seats.reduce((sum, seat) => sum + seat.points, 0);
  const tables = roundOf(6, false).matches.filter(m => m.seats.length === 2 && m.table > 0);
  const least = Math.min(...tables.filter(m => opened.has(m.table)).map(points));
  assert.equal(opened.size, 4);
  assert.ok(tables.filter(m => !opened.has(m.table)).every(m => points(m) <= least));
});

test("a roster player's market a step passed round 1 without still reads round 1, to refund them if it didn't seat them", () => {
  const ghost = { ...FIELD.players[0], key: 'nobody here|US', name: 'Nobody Here' };
  const late = opened(PRE, { ...FIELD, players: [ghost] }, ghost.key);
  const r1 = at(1);
  assert.ok(!roundsWanted(r1.event, r1.markets, indexAt(2, false)).includes(1));
  assert.ok(roundsWanted(r1.event, [...r1.markets, ...late], indexAt(2, false)).includes(1));
  const r2 = stepTo({ event: r1.event, markets: [...r1.markets, ...late] }, 2, false);
  assert.ok(r2.markets.filter(m => m.keys?.[0] === ghost.key).every(m => m.status === 'void'));
});

test("a market opened after round 1 isn't refunded for missing round 1 when another's roster market reads it", () => {
  const ghost = { ...FIELD.players[0], key: 'nobody here|US', name: 'Nobody Here' };
  const markets = [...at(2).markets, ...opened(PRE, { ...FIELD, players: [ghost] }, ghost.key)];
  const index = indexAt(3, false);
  const wanted = roundsWanted(at(2).event, markets, index);
  assert.ok(wanted.includes(1));
  // Patz as a player round 1 didn't list, whose market opened at a later round's price.
  const first = roundOf(1, true);
  const unlisted = {
    ...first,
    matches: first.matches.map(m => ({ ...m, seats: m.seats.filter(s => seatKey(s) !== PATZ) }))
  };
  const rounds = new Map(wanted.map(r => [r, r === 1 ? unlisted : roundOf(r, r !== 3)]));
  const r3 = advance(
    at(2).event,
    markets,
    { index, rounds, records: RECORDS, lists: null },
    updatedAt(3) - ROUND_MS + 60_000
  );
  assert.equal(result(r3, `cut:${PATZ}`), null);
  assert.equal(result(r3, `cut:${ghost.key}`), 'void');
});

test("a player picked from the roster whom round 1 doesn't pair is refunded", () => {
  const ghost = { ...FIELD.players[0], key: 'nobody here|US', name: 'Nobody Here' };
  const now = updatedAt(1) - 86_400_000;
  const roster = { ...FIELD, players: [...FIELD.players, ghost] };
  const ghosted = opened(PRE, roster, ghost.key);
  assert.equal(ghosted.length, 3);
  assert.equal(gate(PRE, ghosted[0], now).open, true);
  assert.equal(ghosted[0].records?.[0], '0-0-0');
  const pick: Pick = {
    id: 1,
    slug: 'stuttgart-2027',
    market: 'cut:nobody here|US',
    about: { kind: 'cut', names: ['Nobody Here'] },
    outcome: 1,
    shares: 1,
    charge: 60,
    payout: 100,
    average: 60,
    at: now
  };
  const paired1 = stepTo({ event: PRE, markets: [...START.markets, ...ghosted] }, 1, false);
  assert.equal(result(paired1, 'cut:nobody here|US'), 'void');
  assert.equal(result(paired1, 't128:nobody here|US'), 'void');
  assert.equal(result(paired1, 'day2:nobody here|US'), 'void');
  assert.equal(settlePick(pick, byId(paired1, pick.market)).result, 'refunded');
  assert.equal(result(paired1, `cut:${PATZ}`), null);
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
  // Round 9, table 301: Julian Patz beat Achille Poupard. Round 14's table 301 was a tie.
  assert.equal(result(at(9, false), 'match:9:301'), null);
  assert.equal(result(at(9), 'match:9:301'), 0);
  assert.equal(result(at(14), 'match:14:301'), 'void');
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
  assert.equal(result(at(4), `cut:${KAYAER}`), 1);
  // Day 2 is expected to seat 128 or more, so missing it misses the top 128 at once.
  assert.equal(result(at(4), `t128:${KAYAER}`), 1);
});

test('a player who can no longer reach the day 2 line misses day 2, the top 128 and the cut straight away', () => {
  const settledAt = FULL.findIndex(s => result(s, `day2:${QUINNEY}`) !== null);
  assert.ok(settledAt > 0 && settledAt <= 16, `settled at step ${settledAt}`);
  assert.equal(result(FULL[settledAt], `day2:${QUINNEY}`), 1);
  assert.equal(result(FULL[settledAt], `cut:${QUINNEY}`), 1);
});

test("day 2 is in once a player is on the line's points in day 1, and settles at their place in the final standings", () => {
  // Julian Patz went 6-0 (18 points) in round 6; Colin Mazur reached 16 in round 8, the last of day 1.
  assert.equal(byId(at(6, false), `day2:${PATZ}`).made, undefined);
  const made = byId(at(6), `day2:${PATZ}`);
  assert.equal(made.made, true);
  assert.equal(result(at(6), `day2:${PATZ}`), null);
  assert.equal(gate(at(6).event, made, updatedAt(6) + 60_000).open, false);
  assert.equal(result(at(6), `cut:${PATZ}`), null);
  assert.equal(byId(at(8), `day2:${MAZUR}`).made, true);
  // Placed once the cut begins, over day 2's size.
  assert.equal(result(at(14), `day2:${PATZ}`), null);
  const day2 = byId(at(15, false), `day2:${PATZ}`);
  assert.deepEqual([day2.result, day2.place, day2.line], [0, 1, seatsOf(FIXTURE.rounds[9]).length]);
  assert.equal(byId(at(15, false), `day2:${MAZUR}`).result, 0);
});

test('a player who drops in day 2 misses the cut', () => {
  assert.equal(result(at(9), `cut:${GUERRERO}`), null);
  assert.equal(result(at(10), `cut:${GUERRERO}`), 1);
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

test('the cut settles from the top cut: missing it is out at once, and a player in it is placed when the final ends', () => {
  assert.equal(result(at(15, false), `cut:${MAZUR}`), 1);
  assert.equal(result(at(14), `cut:${PATZ}`), null);
  assert.equal(byId(at(15, false), `cut:${PATZ}`).made, true);
  assert.equal(result(at(17), `cut:${PATZ}`), null);
  // Julian Patz had a bye into the top 8 and lost in the top 4: third or fourth of the 13, by Swiss place.
  const cut = byId(at(18), `cut:${PATZ}`);
  assert.deepEqual([cut.result, cut.place, cut.line], [0, 3, 13]);
});

/** A round with `n` more day 2 players, each on `points` after `played` rounds: the trimmed fixture seats only the top tables. */
function withField(round: LiveRound, n: number, points: number, played: number): LiveRound {
  const seat = (i: number) => ({
    name: `Player ${i}`,
    country: 'XX',
    wins: points / 3,
    losses: played - points / 3,
    ties: 0,
    points
  });
  const tables = Array.from({ length: n / 2 }, (_, i) => ({
    table: 2000 + i,
    complete: round.matches[0].complete,
    seats: [seat(2 * i), seat(2 * i + 1)]
  }));
  return { ...round, matches: [...round.matches, ...tables] };
}

test('the top 128 settles from the final standings: in at 128th or better, out below it or for a drop in day 2', () => {
  // Points alone never settle it, however far ahead.
  assert.equal(result(at(14), `t128:${PATZ}`), null);
  const t128 = byId(at(15, false), `t128:${PATZ}`);
  assert.deepEqual([t128.result, t128.place, t128.line], [0, 1, 128]);
  assert.equal(result(at(10), `t128:${GUERRERO}`), 1);
  // 128 others on more points than Julian Patz in the last Swiss round put him 129th.
  const last = roundOf(14, true);
  const patz = seatsOf(last).find(seat => seatKey(seat) === PATZ)!;
  const crowded = withField(last, 128, patz.points + 1, 14);
  const live = {
    index: indexAt(15, false),
    rounds: new Map([
      [9, roundOf(9, true)],
      [14, crowded],
      [15, roundOf(15, false)]
    ]),
    records: RECORDS,
    lists: null
  };
  const out = advance(at(14).event, at(14).markets, live, updatedAt(15) - ROUND_MS + 60_000);
  assert.equal(result(out, `t128:${PATZ}`), 1);
});

test('the top 128 settles from the last Swiss round when no step read it before the cut paired', () => {
  // Nobody read Draft from round 12's results to the top 16's pairings: the step still reads round 14.
  const jumped = stepTo(at(12), 15, false);
  const t128 = byId(jumped, `t128:${PATZ}`);
  assert.deepEqual([t128.result, t128.place], [0, 1]);
  assert.equal(result(jumped, `t128:${MAZUR}`), 0);
});

test('where day 2 is expected to seat under 128, nobody is offered the top 128, and an open one is refunded', () => {
  const small = { event: eventState({ field: 600 }), markets: [] };
  assert.equal(stepTo(small, 1, false).markets.filter(m => m.kind === 't128').length, 0);
  const opened = at(1, false);
  const shrunk = stepTo({ event: { ...opened.event, field: 600 }, markets: opened.markets }, 1, true);
  assert.ok(shrunk.markets.filter(m => m.kind === 't128').every(m => m.status === 'void'));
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
  const live = { index: indexAt(18, true), rounds, records: RECORDS, lists: [LISTS] };
  const ended = advance(paired16.event, paired16.markets, live, updatedAt(18));
  const tables = ended.markets.filter(m => m.round === 16);
  assert.equal(tables.length, 4);
  assert.ok(paired16.markets.filter(m => m.round === 16).every(m => m.status === 'open'));
  assert.ok(tables.every(m => m.status === 'void'));
});

test("deck picks settle on each deck's share of its finish once the lists are in", () => {
  assert.deepEqual(at(18, false).event.listed, []);
  assert.deepEqual(FULL.at(-1)!.event.listed, ['day2', 't128', 'cut']);
  // Two of Stuttgart's thirteen cut decks were Slowking: a pick predicting one copy pays double.
  const pick = { id: 1, slug: 'stuttgart-2027', deck: 'Slowking', tier: 'cut' as const, stake: 100, at: 0 };
  const settled = settleDeck({ ...pick, predicted: 1 / 13, copies: [1] }, [LISTS], true);
  assert.deepEqual([settled.result, settled.paid, settled.made], ['won', 200, [2]]);
});

test('a card pick and the house offer settle from the lists', () => {
  const cards = cardList(BOOK);
  const boss = cards.find(c => c.name === "Boss's Orders")!;
  const quoted = quoteCard({ event: START.event, now: 0 }, boss, { stake: 100 }, newWallet('2027'));
  assert.ok(quoted.ok);
  const settled = settleCard({ ...quoted.pick, id: 1 }, [outcomeOf(LISTS, boss.uid, quoted.pick.tier)]);
  // Nine of Stuttgart's thirteen cut decks ran it; the best of them made the final.
  assert.deepEqual(settled.outcome, { decks: 9, placement: 'finals', copies: 3 });
  assert.equal(settled.result, 'won');
  assert.equal(settled.paid, Math.floor(100 * quoted.pick.odds.hit));
  const missed = cards.find(c => !LISTS.cards[c.uid] && c.decks.some(rate => rate > 0))!;
  assert.equal(settleCard({ ...quoted.pick, card: missed.uid, id: 2 }, [outcomeOf(LISTS, missed.uid, 'cut')]).paid, 0);
  assert.equal(
    settleHouse({ slug: 'stuttgart-2027', card: boss.uid }, [outcomeOf(LISTS, boss.uid, 'cut')]).result,
    'won'
  );
});

/** A table round 1 opens. */
const TABLE = at(1, false).markets.find(m => m.kind === 'match')!.table!;
/** Round 1 complete, with `TABLE` changed by `change`. */
const withTable = (change: (m: LiveMatch) => LiveMatch): LiveRound => ({
  ...FIXTURE.rounds[1],
  matches: FIXTURE.rounds[1].matches.map(m => (m.table === TABLE ? change(m) : m))
});

test('a match pays the player who won it, though the result lists the seats the other way round', () => {
  const paired = at(1, false);
  const keys = byId(paired, `match:1:${TABLE}`).keys!;
  const live = (round: LiveRound) => ({
    index: indexAt(1, true),
    rounds: new Map([[1, round]]),
    records: null,
    lists: null
  });
  const reversed = advance(
    paired.event,
    paired.markets,
    live(withTable(m => ({ ...m, seats: [...m.seats].reverse() }))),
    updatedAt(1)
  );
  const winner = FIXTURE.rounds[1].matches.find(m => m.table === TABLE)!.seats.find(s => s.result === 'win')!;
  assert.equal(result(reversed, `match:1:${TABLE}`), keys.indexOf(seatKey(winner)));
  // A table whose players changed is refunded.
  const changed = advance(
    paired.event,
    paired.markets,
    live(withTable(m => ({ ...m, seats: [m.seats[0], { ...m.seats[1], name: 'Someone Else' }] }))),
    updatedAt(1)
  );
  assert.equal(result(changed, `match:1:${TABLE}`), 'void');
});

test('deck and card picks wait for the lists, and are refunded if the final lists never cover their finish', () => {
  const before = at(18, false);
  const unnamed = { ...NO_LISTS, coverage: { cut: 0.9, t128: 0.9, day2: 0.9 }, final: false };
  const live = {
    index: indexAt(18, true),
    rounds: new Map([[18, roundOf(18, true)]]),
    records: null,
    lists: [unnamed]
  };
  const now = updatedAt(18);
  const waiting = advance(before.event, before.markets, live, now);
  assert.deepEqual(waiting.event.listed, []);
  // The boards say so rather than "Settled" while picks are still riding.
  assert.equal(deckGate([waiting.event]).note, 'Waiting for the lists');
  assert.equal(cardGate(waiting.event, now).note, 'Waiting for the lists');
  const final = Date.parse(`${waiting.event.firstDay}T00:00:00Z`) + 30 * 86_400_000;
  const ended = advance(waiting.event, waiting.markets, live, final);
  assert.deepEqual(ended.event.listed, ['day2', 't128', 'cut']);
  const deck = { id: 1, slug: 'stuttgart-2027', deck: 'Slowking', tier: 'cut' as const, stake: 100, at: 0 };
  assert.equal(settleDeck({ ...deck, predicted: 1 / 13, copies: [1] }, [unnamed], true).result, 'refunded');
  // A card pick on lists that never came in full is refunded.
  const boss = cardList(BOOK).find(c => c.name === "Boss's Orders")!;
  const quoted = quoteCard({ event: START.event, now: 0 }, boss, { stake: 100 }, newWallet('2027'));
  assert.ok(quoted.ok);
  const refunded = settleListed({ ...quoted.pick, id: 1 }, [unnamed], true);
  assert.deepEqual([refunded.result, refunded.paid], ['refunded', 100]);
  assert.equal(deckGate([ended.event]).note, 'Settled');
  assert.equal(cardGate(ended.event, final).note, 'Settled');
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

test("a lists file that doesn't say how much of each tier it holds, or whether it's final, is refused", () => {
  assert.ok(readLists(LISTS_JSON));
  assert.equal(readLists({ ...(LISTS_JSON as object), coverage: undefined }), null);
  assert.equal(readLists({ ...(LISTS_JSON as object), coverage: { cut: 1 } }), null);
  assert.equal(readLists({ ...(LISTS_JSON as object), coverage: { cut: 1, t128: 1, day2: 1.2 } }), null);
  assert.equal(readLists({ ...(LISTS_JSON as object), decks: undefined }), null);
  assert.equal(readLists({ ...(LISTS_JSON as object), final: undefined }), null);
});

/** Stuttgart's lists, with this share of each tier listed. */
const covering = (cut: number, day2: number, final: boolean): ListOutcomes => ({
  ...LISTS,
  coverage: { cut, t128: 1, day2 },
  final
});

/** A 100-point pick on a card, by its set and number, or on the first in `tier` that Stuttgart's lists there show (or don't). */
function pickOn(which: string | { tier: CardTier; shown: boolean }, exact?: number): CardPick {
  const match = (c: CardInfo) =>
    typeof which === 'string'
      ? c.uid === which
      : tierOf(c) === which.tier && Boolean(LISTS.cards[c.uid]?.[which.tier]) === which.shown;
  const quoted = quoteCard(
    { event: START.event, now: 0 },
    cardList(BOOK).find(match),
    { stake: 100, exact },
    newWallet('2027')
  );
  assert.ok(quoted.ok);
  return { ...quoted.pick, id: 1 };
}

test("a hit on a partial list settles at once, a parlay once the champion's list shows its count", () => {
  const partial = [covering(0.9, 0.5, false)];
  const boss = pickOn('MEG 114');
  assert.equal(settleListed(boss, partial, false).result, 'won');
  assert.deepEqual(settleListed(boss, partial, false), settleListed(boss, [LISTS], false));
  // Ultra Ball: four copies in the champion's list, which no missing list can outplace.
  assert.equal(settleListed(pickOn('MEG 131', 4), partial, false).result, 'won');
  assert.equal(settleListed(pickOn('MEG 131', 3), partial, false).result, 'lost');
  assert.equal(settleListed(pickOn({ tier: 'day2', shown: true }), partial, false).result, 'won');
  assert.equal(houseListed({ slug: 'stuttgart-2027', card: 'MEG 114' }, partial, false).result, 'won');
});

test("a parlay waits while the champion's list is missing, and settles on the count the later list shows", () => {
  const ultra = LISTS.cards['MEG 131'];
  const listing = (cut: CardOutcome, coverage: number, final = false) => [
    { ...covering(coverage, 1, final), cards: { ...LISTS.cards, 'MEG 131': { ...ultra, cut } } }
  ];
  // The finalist's four copies are the best shown; the champion's list may yet show another count.
  const finalist: CardOutcome = { decks: 10, placement: 'finals', copies: 4 };
  const partial = listing(finalist, 0.9);
  const [four, three] = [pickOn('MEG 131', 4), pickOn('MEG 131', 3)];
  assert.equal(settleListed(four, partial, false).result, undefined);
  assert.equal(settleListed(three, partial, false).result, undefined);
  assert.deepEqual(
    hitKeys(partial, ['cut']).filter(k => k.startsWith('cut:MEG 131#')),
    []
  );
  // The champion's list runs three.
  const full = listing({ decks: 11, placement: 'win', copies: 3 }, 1);
  assert.equal(settleListed(four, full, false).result, 'lost');
  assert.equal(settleListed(three, full, false).result, 'won');
  // Final with the champion's list still missing: the count never settles, so the parlay is refunded.
  assert.equal(settleListed(four, listing(finalist, 0.9, true), true).result, 'refunded');
});

test('a day 2 miss at 141 of 143 lists settles as a miss once the release is final', () => {
  const now = updatedAt(18);
  const { event } = at(18, false);
  const miss = pickOn({ tier: 'day2', shown: false });
  const posted = [covering(1, 141 / 143, false)];
  assert.deepEqual(tiersListed(event, posted, now), ['t128', 'cut']);
  assert.equal(settleListed(miss, posted, false).result, undefined);
  const final = [covering(1, 141 / 143, true)];
  assert.deepEqual(tiersListed(event, final, now), ['day2', 't128', 'cut']);
  const lost = settleListed(miss, final, true);
  assert.deepEqual([lost.result, lost.paid], ['lost', 0]);
});

test('a day 2 miss at 90% of lists is refunded once the release is final', () => {
  const now = updatedAt(18);
  const final = [covering(1, 0.9, true)];
  assert.deepEqual(tiersListed(at(18, false).event, final, now), ['day2', 't128', 'cut']);
  const refunded = settleListed(pickOn({ tier: 'day2', shown: false }), final, true);
  assert.deepEqual([refunded.result, refunded.paid], ['refunded', 100]);
});

test('a top cut miss waits while one cut list is missing, and is refunded once the release is final', () => {
  const now = updatedAt(18);
  const { event } = at(18, false);
  const miss = pickOn({ tier: 'cut', shown: false });
  const house = { slug: 'stuttgart-2027', card: miss.card };
  const posted = [covering(9 / 10, 1, false)];
  assert.deepEqual(tiersListed(event, posted, now), ['day2', 't128']);
  assert.equal(settleListed(miss, posted, false).result, undefined);
  assert.equal(houseListed(house, posted, false).result, undefined);
  // Final with the same list still missing: nothing counts as a miss, so both are refunded.
  const final = [covering(9 / 10, 1, true)];
  assert.deepEqual(tiersListed(event, final, now), ['day2', 't128', 'cut']);
  assert.equal(settleListed(miss, final, true).result, 'refunded');
  assert.equal(houseListed(house, final, true).result, 'refunded');
});

test('a board event whose lists never posted is published as empty by its RK9 ID, so a browser tells it from a failed read', () => {
  const final = at(18);
  const before = {
    ...final.event,
    listed: [],
    with: [{ slug: 'sydney-2027', rk9Id: 'SY01', kind: 'regional' as const }]
  };
  const read = (lists: ListOutcomes[]) =>
    advance(
      before,
      final.markets,
      { index: indexAt(18, true), rounds: new Map(), records: null, lists },
      listsFinal(before)
    ).event.empty;
  assert.deepEqual(read([LISTS, NO_LISTS]), ['SY01']);
  assert.equal(read([LISTS, LISTS]), undefined);
});

test('on a board, only the event that carries the shared picks waits on lists: the rest have no picks they settle', () => {
  const { event } = at(18);
  assert.equal(listsWanted({ ...event, listed: [] }), true);
  assert.equal(listsWanted({ ...event, listed: ['day2', 't128', 'cut'] }), false);
  assert.equal(listsWanted({ ...event, listed: [], board: ['Sydney Regional Championships', event.name] }), false);
});
