/**
 * The Draft notice's day: the day before round 1, midnight to midnight at the
 * venue, and the reader's own day when the venue has no zone.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { draftNoticeDay, draftNoticeEvent, draftNoticeName, opensAt } from '../../shared/live/draftDay.ts';
import type { LiveEvent } from '../../shared/live/types.ts';

function event(fields: Partial<LiveEvent>): LiveEvent {
  return {
    slug: 'test-2027',
    name: 'Test Regional Championships',
    kind: 'regional',
    rk9Id: 'TEST01',
    pod: 2,
    firstDay: '2026-09-26',
    lastDay: '2026-09-27',
    ...fields
  };
}

/** Whether the notice is up for the event at each instant. */
const shown = (subject: LiveEvent, instants: string[]) =>
  instants.map(iso => draftNoticeEvent([subject], new Date(iso)) === subject);

test('a regional is the Friday before its Saturday, whether RK9 lists it from Friday or Saturday', () => {
  assert.equal(draftNoticeDay(event({ firstDay: '2026-09-26', lastDay: '2026-09-27' })), '2026-09-25');
  assert.equal(draftNoticeDay(event({ firstDay: '2026-12-04', lastDay: '2026-12-06' })), '2026-12-04');
});

test('an international and Worlds are the Thursday before their Friday', () => {
  assert.equal(
    draftNoticeDay(event({ kind: 'international', firstDay: '2026-11-20', lastDay: '2026-11-22' })),
    '2026-11-19'
  );
  assert.equal(draftNoticeDay(event({ kind: 'worlds', firstDay: '2027-08-27', lastDay: '2027-08-29' })), '2027-08-26');
});

test('in Brisbane the day runs from midnight to midnight there, not in UTC', () => {
  const brisbane = event({ timeZone: 'Australia/Brisbane' });
  assert.deepEqual(
    shown(brisbane, ['2026-09-24T13:59:00Z', '2026-09-24T14:00:00Z', '2026-09-25T13:59:00Z', '2026-09-25T14:00:00Z']),
    [false, true, true, false]
  );
});

test('a Friday-to-Sunday regional on Pacific time shows on its listed Friday there', () => {
  const vegas = event({ firstDay: '2026-12-04', lastDay: '2026-12-06', timeZone: 'America/Los_Angeles' });
  assert.deepEqual(
    shown(vegas, ['2026-12-04T07:59:00Z', '2026-12-04T08:00:00Z', '2026-12-05T07:59:00Z', '2026-12-05T08:00:00Z']),
    [false, true, true, false]
  );
});

test("without a zone, or with one the runtime lacks, the notice keeps the reader's own day", () => {
  for (const timeZone of [undefined, 'Nowhere/Atlantis']) {
    const subject = event({ timeZone });
    const at = (hour: number, minute: number, day: number) =>
      draftNoticeEvent([subject], new Date(2026, 8, day, hour, minute));
    assert.deepEqual([at(23, 59, 24), at(0, 0, 25), at(23, 59, 25), at(0, 0, 26)].map(Boolean), [
      false,
      true,
      true,
      false
    ]);
  }
});

test('picks open at midnight at the venue on the notice day, or at the earliest midnight anywhere without a zone', () => {
  assert.equal(opensAt(event({ timeZone: 'Australia/Brisbane' })), Date.parse('2026-09-24T14:00:00Z'));
  const vegas = event({ firstDay: '2026-12-04', lastDay: '2026-12-06', timeZone: 'America/Los_Angeles' });
  assert.equal(opensAt(vegas), Date.parse('2026-12-04T08:00:00Z'));
  assert.equal(opensAt(event({ timeZone: 'Asia/Kolkata' })), Date.parse('2026-09-24T18:30:00Z'));
  assert.equal(opensAt(event({})), Date.parse('2026-09-24T10:00:00Z'));
});

test("on a weekend board, the notice waits for the board's lead to open, even in an earlier zone", () => {
  const days = { firstDay: '2027-01-16', lastDay: '2027-01-17' };
  const atlanta = event({ ...days, slug: 'atlanta-2027', timeZone: 'America/New_York' });
  const sydney = event({ ...days, slug: 'sydney-2027', timeZone: 'Australia/Sydney' });
  // Atlanta leads the board and opens at midnight in New York, 05:00 UTC; Sydney's Friday began at 13:00 UTC the day before.
  const notice = (iso: string) => draftNoticeEvent([sydney, atlanta], new Date(iso))?.slug;
  assert.deepEqual(
    ['2027-01-14T13:00:00Z', '2027-01-15T04:59:00Z', '2027-01-15T05:00:00Z', '2027-01-15T13:00:00Z'].map(notice),
    [undefined, undefined, 'sydney-2027', 'atlanta-2027']
  );
});

test('on a weekend board, the notice names every event on it by its short name; alone, by its full name', () => {
  const days = { firstDay: '2026-11-28', lastDay: '2026-11-29', timeZone: 'Europe/Berlin' };
  const stuttgart = event({ ...days, slug: 'stuttgart-2027', name: 'Stuttgart Regional Championships' });
  const sydney = event({ ...days, slug: 'sydney-2027', name: 'Sydney Regional Championships' });
  const friday = new Date('2026-11-27T12:00:00Z');
  assert.equal(draftNoticeName([sydney, stuttgart], friday), 'Stuttgart and Sydney');
  assert.equal(draftNoticeName([stuttgart], friday), 'Stuttgart Regional Championships');
  assert.equal(draftNoticeName([stuttgart], new Date('2026-11-26T12:00:00Z')), undefined);
});
