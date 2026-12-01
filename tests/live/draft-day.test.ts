/**
 * The Draft notice's day: the day before round 1, midnight to midnight at the
 * venue, and the reader's own day when the venue has no zone.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { draftNoticeDay, draftNoticeEvent } from '../../shared/live/draftDay.ts';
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
