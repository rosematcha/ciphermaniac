/**
 * tests/data/build-loop-winners.test.ts
 * The winners file the release build publishes beside the tournament catalog.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { buildWinnersCatalog } from '../../.github/scripts/build-loop.ts';

test('winners lists the first place of each recent major and skips the rest', async () => {
  const vegas = '2026-12-04, Regional Championship Las Vegas';
  const stuttgart = '2026-11-28, Regional Championship Stuttgart';
  const cup = '2026-11-27, League Cup Somewhere';
  const events = {
    [vegas]: `/releases/v1/events/${vegas}/aaaaaaaaaaaa`,
    [stuttgart]: `/releases/v1/events/${stuttgart}/bbbbbbbbbbbb`,
    [cup]: `/releases/v1/events/${cup}/cccccccccccc`
  };
  const bodies: Record<string, unknown> = {
    [`releases/v1/events/${vegas}/aaaaaaaaaaaa/players.json`]: [
      { placement: 2, name: 'Kurt Raymond', deckName: "N's Zoroark" },
      { placement: 1, name: 'Evan Kirkpatrick', deckName: 'Basic Box' }
    ],
    // No first place yet (an event still running): left out rather than guessed.
    [`releases/v1/events/${stuttgart}/bbbbbbbbbbbb/players.json`]: [{ placement: 2, name: 'Someone' }],
    [`releases/v1/events/${cup}/cccccccccccc/players.json`]: [{ placement: 1, name: 'Not A Major' }]
  };
  const read: string[] = [];
  const load = async <T>(key: string): Promise<T | null> => {
    read.push(key);
    return (bodies[key] as T) ?? null;
  };

  const winners = await buildWinnersCatalog([vegas, stuttgart, cup], events, load);

  assert.deepEqual(winners, { [vegas]: { player: 'Evan Kirkpatrick', deck: 'Basic Box' } });
  assert.ok(!read.some(key => key.includes('League Cup')), 'reads only majors');
});

test('a players.json that fails to read leaves that winner out instead of failing the build', async () => {
  const vegas = '2026-12-04, Regional Championship Las Vegas';
  const events = { [vegas]: `/releases/v1/events/${vegas}/aaaaaaaaaaaa` };
  const load = async <T>(): Promise<T | null> => {
    throw new Error('Cannot read release input: error');
  };
  assert.deepEqual(await buildWinnersCatalog([vegas], events, load), {});
});
