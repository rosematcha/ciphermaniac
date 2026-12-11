/**
 * tests/data/backfill-event-rounds.test.ts
 * Rounds for events published before rounds.json: the same files a fresh build writes.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  pendingWith,
  planEventRounds,
  type PublishedEvent,
  skipByKeys
} from '../../.github/scripts/backfill-event-rounds.ts';
import { buildEventArtifacts } from '../../shared/data/reports/eventArtifacts.ts';
import type { NormalizedEvent } from '../../shared/data/contracts.ts';

const fixturesDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'data-pipeline');
const labs = JSON.parse(readFileSync(join(fixturesDir, 'labs-event.json'), 'utf8')) as NormalizedEvent;

const built = buildEventArtifacts(labs);
const isRounds = (key: string) => key.endsWith('/rounds.json');
const stored = (key: string): unknown => JSON.parse(JSON.stringify(built.get(key)));

/** The event as published before rounds.json existed, read back as JSON. */
function published(overrides: Partial<PublishedEvent> = {}): PublishedEvent {
  return {
    keys: [...built.keys(), '_complete.json'].filter(key => !isRounds(key)),
    decks: stored('decks.json'),
    playerMatches: stored('playerMatches.json'),
    lists: stored('lists.json'),
    ...overrides
  };
}

const byPath = ([a]: [string, unknown], [b]: [string, unknown]) => a.localeCompare(b);

function files(event: PublishedEvent): Map<string, unknown> {
  const plan = planEventRounds(event);
  assert.ok(typeof plan !== 'string', plan as string);
  return plan.files;
}

test('a published event gets the rounds files a fresh build writes', () => {
  const expected = [...built].filter(([key]) => isRounds(key));
  assert.ok(expected.length > 0);
  assert.deepEqual([...files(published())].sort(byPath), expected.sort(byPath));
});

test('pilot ids match whether stored as numbers or strings, and a pilot without one has no rounds', () => {
  const expected = files(published());
  const ids = new Map<unknown, number>();
  const renumber = (rows: unknown, asText: boolean) =>
    (rows as Record<string, unknown>[]).map(row => {
      const id = ids.get(row.playerId) ?? ids.size + 1;
      ids.set(row.playerId, id);
      return { ...row, playerId: asText ? ` ${id}` : id };
    });
  const decks = renumber(stored('decks.json'), false);
  assert.deepEqual(files(published({ decks, playerMatches: renumber(stored('playerMatches.json'), true) })), expected);
  const anonymous = (stored('playerMatches.json') as Record<string, unknown>[]).map(row => ({
    ...row,
    playerId: null
  }));
  const plan = planEventRounds(published({ playerMatches: anonymous }));
  const total = (body: unknown) => (body as { rounds: unknown[] }).rounds.length;
  assert.ok(typeof plan === 'string' || [...plan.files.values()].every(body => total(body) === 0));
});

test('rounds go beside each page in the folder name it was published under', () => {
  const [path] = [...built.keys()].filter(isRounds);
  const folder = path.split('/')[1];
  const shouted = folder.toUpperCase();
  assert.notEqual(shouted, folder);
  const keys = published().keys.map(key => key.replace(`archetypes/${folder}/`, `archetypes/${shouted}/`));
  const plan = files(published({ keys }));
  assert.equal(plan.has(path), false);
  assert.deepEqual(plan.get(`archetypes/${shouted}/rounds.json`), built.get(path));
});

test('only archetypes the event has a page for get rounds', () => {
  const [dropped] = [...built.keys()].filter(isRounds);
  const page = dropped.replace('rounds.json', 'cards.json');
  const plan = planEventRounds(published({ keys: published().keys.filter(key => key !== page) }));
  assert.ok(typeof plan !== 'string');
  assert.equal(plan.files.has(dropped), false);
  assert.equal(plan.dropped, 1);
});

test('an event is skipped when it has rounds, lacks a source, or its lists are out of step', () => {
  assert.equal(skipByKeys([...built.keys()]), 'has rounds');
  assert.equal(skipByKeys(published().keys.filter(key => key !== 'lists.json')), 'no decks, matches or lists');
  assert.equal(skipByKeys(published().keys), null);
  assert.equal(planEventRounds(published({ lists: null })), 'unreadable decks, matches or lists');
  const decks = stored('decks.json') as Record<string, unknown>[];
  decks[0] = { ...decks[0], cards: [null] };
  assert.equal(planEventRounds(published({ decks })), 'unreadable decks, matches or lists');
  const lists = stored('lists.json') as { decks: unknown[][] };
  const first = lists.decks[0];
  lists.decks[0] = ['Somebody Else', ...first.slice(1)];
  assert.equal(planEventRounds(published({ lists })), 'lists.json rows do not match decks.json');
  lists.decks[0] = [first[0], first[1], 9999, ...first.slice(3)];
  assert.equal(planEventRounds(published({ lists })), 'lists.json rows do not match decks.json');
  lists.decks[0] = first;
  assert.equal(
    planEventRounds(published({ lists: { ...lists, decks: lists.decks.slice(1) } })),
    'lists.json rows do not match decks.json'
  );
});

test('a copied event moves to its new root unless it was re-ingested meanwhile', () => {
  const current = { events: { kept: '/r/kept', moved: '/r/old', newer: '/r/newer' } };
  const moves: [string, string, string][] = [
    ['moved', '/r/old', '/r/new'],
    ['newer', '/r/older', '/r/stale'],
    ['released', '/r/live', '/r/copied']
  ];
  assert.deepEqual(pendingWith(current, moves)?.events, {
    kept: '/r/kept',
    moved: '/r/new',
    newer: '/r/newer',
    released: '/r/copied'
  });
});
