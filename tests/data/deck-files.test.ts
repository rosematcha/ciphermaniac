/** The online archetype's own files say what the files they are cut from say, and only for the same majors. */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildDeckFiles,
  type DeckFileSource,
  type DeckLists,
  type DeckMatchups
} from '../../shared/data/reports/deckFiles.ts';
import { decodeListIndex } from '../../src/lib/data/lists.ts';
import { rowsFromRounds, tallySources } from '../../src/lib/matchups.ts';
import { countsCurrent, matchupTotals } from '../../src/pages/archetypePage/deckFiles.ts';

const VEGAS = '2026-12-04, Regional Championship Las Vegas';
const STUTTGART = '2026-11-28, Regional Championship Stuttgart';

const source = (key: string, folder: string, rounds: [number, number, number][]): DeckFileSource => ({
  key,
  root: `/releases/v1/events/${key}/a`,
  index: [
    { name: 'crustle', label: 'Crustle', deckCount: 3, percent: 0.3 },
    ...(folder ? [{ name: folder, label: 'Dragapult', deckCount: 2, percent: 0.2 }] : [])
  ],
  lists: {
    schemaVersion: 1,
    tags: [],
    archetypes: ['Crustle', 'Dragapult', 'Rare Deck'],
    events: [
      ['e0', 'Other', '2026-12-01', 64],
      ['e1', 'Weekly', '2026-12-02', 32]
    ],
    cards: [
      ['Iono', 'PAL', '185', 'trainer'],
      ['Arven', 'OBF', '186', 'trainer']
    ],
    decks: [
      ['Ava', 'US', 1, 0, 0, 0, [0, 4]],
      ['Mew', 'US', 2, 1, 1, 0, [1, 3]],
      ['Kai', 'US', 3, 2, 0, 0, [0, 1]]
    ]
  },
  rounds: new Map([[folder, { schemaVersion: 1, opponents: ['Crustle', 'Rare Deck', 'Dragapult'], rounds }]])
});

const online = source('online', 'Dragapult', [
  [1, 0, 1],
  [1, 1, 0],
  [1, 2, 2]
]);
const vegas = source(VEGAS, 'dragapult', [
  [1, 0, 3],
  [1, 0, 1]
]);
const files = buildDeckFiles(online, [vegas, source(STUTTGART, '', [])]);

test('the sums equal the rounds counted, for each venue', () => {
  const totals = matchupTotals(files.get('archetypes/Dragapult/matchups.json') as DeckMatchups);
  const own = { tournament: 'online', rounds: online.rounds.get('Dragapult')! };
  const live = { tournament: VEGAS, rounds: vegas.rounds.get('dragapult')! };
  const venues = { all: [own, live], online: [own], live: [live] };
  for (const [venue, counted] of Object.entries(venues)) {
    const rows = (tallies: ReturnType<typeof tallySources>) => rowsFromRounds(tallies, 'Dragapult', false);
    assert.deepEqual(rows(totals.tallies(venue as 'all')), rows(tallySources(counted, null)), venue);
  }
  assert.equal(totals.shares('all')('crustle'), 30);
  assert.equal(totals.shares('live')('Rare Deck'), 10, "a deck the index leaves out is counted from its scope's lists");
  assert.deepEqual(
    totals.majors.map(([, , folder]) => folder),
    ['dragapult', null]
  );
});

test("a cut list keeps the row its rounds name, and only its deck's cards and events", () => {
  const { online: cut } = files.get('archetypes/Dragapult/lists.json') as DeckLists;
  assert.deepEqual([cut.cards.length, cut.events.length], [1, 1]);
  assert.deepEqual(
    decodeListIndex(cut, null),
    decodeListIndex(online.lists, null, label => label === 'Dragapult')
  );
});

test('files for other majors than the release has are not used', () => {
  const now = Date.parse('2026-12-22T00:00:00Z');
  const events = { [VEGAS]: '/v/a', [STUTTGART]: '/s/a' };
  const majors: [string, string, null][] = [
    [VEGAS, '/v/a', null],
    [STUTTGART, '/s/a', null]
  ];
  assert.equal(countsCurrent(majors, events, now), true);
  assert.equal(countsCurrent(majors, { ...events, [VEGAS]: '/v/b' }, now), false, 'a corrected event');
  const added = { ...events, '2026-12-19, Regional Championship Perth': '/p/a' };
  assert.equal(countsCurrent(majors, added, now), false, 'a new major');
});
