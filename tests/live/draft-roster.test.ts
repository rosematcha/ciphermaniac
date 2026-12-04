/**
 * The live poller featuring Draft's players from RK9's roster before round 1:
 * when it looks, on the venue's clock, and that each look only adds.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { lastLook, lookAt, lookAtRoster, lookDue, parseRoster } from '../../.github/scripts/lib/draftRoster.ts';
import { draftFeaturedKey, draftPlayersKey, type FeaturedFile } from '../../shared/draft/files.ts';
import { seatsOf } from '../../shared/draft/sync.ts';
import { opensAt } from '../../shared/live/draftDay.ts';
import { seatKey } from '../../shared/live/view.ts';
import type { LiveEvent, LiveSeat } from '../../shared/live/types.ts';
import { FIXTURE, RECORDS, roundOf } from '../__utils__/draft/stuttgart.ts';

const LAS_VEGAS: LiveEvent = {
  slug: 'las-vegas-2027',
  name: 'Las Vegas Regional Championships',
  kind: 'regional',
  rk9Id: 'LV001-Wwe32kM2VwJ94M',
  pod: 2,
  firstDay: '2026-12-05',
  lastDay: '2026-12-07',
  timeZone: 'America/Los_Angeles'
};
const PAGE = readFileSync(new URL('../fixtures/live/roster.html', import.meta.url), 'utf8');
const utc = (iso: string) => Date.parse(`${iso}Z`);
const HOUR = 3_600_000;

test("the roster page gives its Masters as round 1's pairings name them, and its times on the venue's clock", () => {
  const roster = parseRoster(PAGE, LAS_VEGAS.timeZone);
  assert.deepEqual(roster?.masters, [
    { name: 'Jesse Parker', country: 'US' },
    { name: 'Garrett Snyder', country: 'US' }
  ]);
  // 7:30 and 8:30 AM PST.
  assert.equal(roster?.listsClose, utc('2026-12-05T15:30'));
  assert.equal(roster?.start, utc('2026-12-05T16:30'));
  assert.equal(parseRoster(PAGE.replace('Division', 'Pod')), null, 'a table without divisions has moved');
});

test("looks fall every three hours on the venue's clock from picks opening, then 30 minutes after deck lists close", () => {
  const opens = opensAt(LAS_VEGAS);
  const closes = utc('2026-12-05T15:30');
  const at = (iso: string) => lookAt(utc(iso), opens, closes, LAS_VEGAS.timeZone);
  assert.equal(opens, utc('2026-12-04T08:00'), 'midnight in Las Vegas');
  assert.equal(at('2026-12-04T07:59'), null);
  assert.equal(at('2026-12-04T10:59'), opens);
  assert.equal(at('2026-12-04T11:00'), utc('2026-12-04T11:00'), '03:00 there');
  assert.equal(at('2026-12-05T15:29'), utc('2026-12-05T14:00'), '06:00 there, the last mark before lists close');
  assert.equal(at('2026-12-05T15:45'), utc('2026-12-05T14:00'));
  assert.equal(at('2026-12-05T16:00'), closes + HOUR / 2);
  assert.equal(at('2026-12-06T09:00'), closes + HOUR / 2);
});

test('a zone without daylight saving, and one far east, keep their own clocks', () => {
  const phoenix = { ...LAS_VEGAS, firstDay: '2027-01-09', lastDay: '2027-01-10', timeZone: 'America/Phoenix' };
  assert.equal(opensAt(phoenix), utc('2027-01-08T07:00'));
  assert.equal(lookAt(utc('2027-01-08T09:59'), opensAt(phoenix), Infinity, phoenix.timeZone), utc('2027-01-08T07:00'));
  assert.equal(lookAt(utc('2027-01-08T10:00'), opensAt(phoenix), Infinity, phoenix.timeZone), utc('2027-01-08T10:00'));
  // Sydney in December is UTC+11: its midnight is 13:00 UTC the day before, and its marks fall on 13:00, 16:00, ...
  const sydney = { ...LAS_VEGAS, firstDay: '2026-12-12', lastDay: '2026-12-13', timeZone: 'Australia/Sydney' };
  const opens = opensAt(sydney);
  assert.equal(opens, utc('2026-12-10T13:00'));
  assert.equal(lookAt(utc('2026-12-10T15:59'), opens, Infinity, sydney.timeZone), opens);
  assert.equal(lookAt(utc('2026-12-10T16:00'), opens, Infinity, sydney.timeZone), utc('2026-12-10T16:00'));
  assert.equal(lookAt(utc('2026-12-11T00:30'), opens, Infinity, sydney.timeZone), utc('2026-12-10T22:00'));
});

test('a look is due once per mark from six days before picks open, and none once the post-close look is done or round 1 is a day past', () => {
  const opens = opensAt(LAS_VEGAS);
  assert.equal(lookDue(LAS_VEGAS, opens - 144 * HOUR - 1, null), false);
  assert.equal(lookDue(LAS_VEGAS, opens - 72 * HOUR, null), true, 'lists come in days before picks open');
  assert.equal(lookDue(LAS_VEGAS, opens + 5_000, null), true);
  const last = { at: opens + 5_000, closes: null };
  assert.equal(lookDue(LAS_VEGAS, opens + 3 * HOUR - 1, last), false);
  assert.equal(lookDue(LAS_VEGAS, opens + 3 * HOUR, last), true);
  const done = { at: utc('2026-12-05T16:00') + 5_000, closes: utc('2026-12-05T15:30') };
  assert.equal(lookDue(LAS_VEGAS, utc('2026-12-05T19:00'), done), false);
  assert.equal(lookDue(LAS_VEGAS, opens + 48 * HOUR, null), false);
});

function memory() {
  const files = new Map<string, unknown>();
  return {
    files,
    read: <T>(key: string) => Promise.resolve((files.get(key) as T | undefined) ?? null),
    write: (key: string, value: unknown) => {
      files.set(key, JSON.parse(JSON.stringify(value)));
      return Promise.resolve();
    }
  };
}

/** A roster page in RK9's markup listing these Masters, and one Senior; without the deck-list line when `closes` is false. */
function page(seats: readonly LiveSeat[], closes = true): string {
  const row = (first: string, last: string, country: string, division: string) =>
    `<tr><td>1....2</td><td>${first}</td><td>\n ${last}\n</td><td>${country}</td><td>${division}</td><td class=text-center>Submitted</td></tr>`;
  const rows = seats.map(s => row(s.name.split(' ')[0], s.name.split(' ').slice(1).join(' '), s.country, 'Masters'));
  return [
    '<h5 class="my-0 px-3">December 5, 2026 at 8:30 AM<br></h5>',
    closes ? '<b>Deck list submission closes:</b> 2026-12-05 at 7:30 AM' : '',
    '<table id="dtLiveRoster" class="table"><thead><tr><th>Player ID</th><th>First name</th><th>Last name</th>',
    '<th>Country</th><th>Division</th><th class="text-center">Deck List</th></tr></thead><tbody>',
    ...rows,
    row('Ash', 'K.', 'US', 'Senior'),
    '</tbody></table>'
  ].join('\n');
}

test('each look prices every Masters player listed at 0-0, one without a record as the field', async () => {
  const store = memory();
  store.files.set(draftPlayersKey(LAS_VEGAS.slug), FIXTURE.players);
  const seats = seatsOf(roundOf(1, false));
  const early = seats.slice(0, 4);
  const look = (shown: readonly LiveSeat[], now: number, closes = true) =>
    lookAtRoster(LAS_VEGAS, store, { now, fetchPage: () => Promise.resolve(page(shown, closes)) });
  const field = () => store.files.get(draftFeaturedKey(LAS_VEGAS.slug)) as FeaturedFile;

  assert.deepEqual(await look(early, 1), { at: 1, closes: utc('2026-12-05T15:30') });
  assert.deepEqual(
    field()
      .players.map(p => p.key)
      .sort(),
    early.map(seatKey).sort()
  );
  assert.equal(field().round, 0);
  assert.equal(field().at, 1);
  // Priced at 0-0 in an estimated regional field, not the few listed so far.
  assert.ok(field().field > 2000);

  // A later look lists everyone, whether the players file knows them or not.
  assert.deepEqual(await look(seats, 2, false), { at: 2, closes: utc('2026-12-05T16:00') });
  assert.equal(field().players.length, seats.length);
  assert.ok(field().players.some(p => !RECORDS.has(p.key)));
  assert.deepEqual(lastLook(field()), { at: 2, closes: utc('2026-12-05T16:00') });
});

test("once round 1's field is out, a look leaves it", async () => {
  const store = memory();
  store.files.set(draftPlayersKey(LAS_VEGAS.slug), FIXTURE.players);
  const key = draftFeaturedKey(LAS_VEGAS.slug);
  const fetchPage = () => Promise.resolve(page(seatsOf(roundOf(1, false))));
  const priced = { field: 2000, round: 1, complete: true, at: 5, players: [] };
  store.files.set(key, priced);
  await lookAtRoster(LAS_VEGAS, store, { now: 6, fetchPage });
  assert.deepEqual(store.files.get(key), priced);
});

test("without the event's players file no roster is read", async () => {
  const store = memory();
  let reads = 0;
  const fetchPage = () => {
    reads += 1;
    return Promise.resolve(page([]));
  };
  assert.deepEqual(await lookAtRoster(LAS_VEGAS, store, { now: 1, fetchPage }), { at: 1, closes: null });
  assert.equal(reads, 0);
  assert.equal(store.files.size, 0);
});
