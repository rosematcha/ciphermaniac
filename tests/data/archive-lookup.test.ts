import test from 'node:test';
import assert from 'node:assert/strict';

import { findArchivedArchetype, findArchivedCard } from '../../src/lib/data/archive.ts';

const ONLINE = 'Online - Last 14 Days';
const EXPANDED = 'format:expanded';
const BRISBANE = '2025-11-01, Regional Championship Brisbane';

const archive = {
  schemaVersion: 1,
  events: [BRISBANE, '2026-04-04, Regional Championship Querétaro'],
  cards: [
    { name: 'Gardevoir ex', set: 'SVI', number: '086', open: 0, pct: 17.07, last: 1 },
    { name: 'Pikachu', set: 'PR-SV', number: '001a', open: 0, pct: 1, last: 1 }
  ],
  archetypes: [{ name: 'gardevoir', label: 'Gardevoir', open: 0, pct: 15.6, last: 1 }]
};

test('a card URL finds its report whatever the case or padding', () => {
  assert.equal(findArchivedCard(archive, { set: 'SVI', number: '086' }, ONLINE), BRISBANE);
  assert.equal(findArchivedCard(archive, { set: 'svi', number: '86' }, ONLINE), BRISBANE);
  assert.equal(findArchivedCard(archive, { set: 'pr-sv', number: '1A' }, ONLINE), BRISBANE);
  assert.equal(findArchivedCard(archive, { set: 'SVI', number: '087' }, ONLINE), null);
});

test('an archetype slug finds its report and the slug used there', () => {
  assert.deepEqual(findArchivedArchetype(archive, 'Gardevoir', ONLINE), { event: BRISBANE, slug: 'gardevoir' });
  assert.equal(findArchivedArchetype(archive, 'dragapult', ONLINE), null);
});

test('from a report that is not the online one, a card or deck played online opens there', () => {
  const online = {
    ...archive,
    cards: [{ ...archive.cards[0], online: true as const }],
    archetypes: [{ ...archive.archetypes[0], online: 'Gardevoir' }]
  };
  const print = { set: 'SVI', number: '086' };
  assert.equal(findArchivedCard(online, print, EXPANDED), ONLINE);
  assert.equal(findArchivedCard(online, print, ONLINE), BRISBANE);
  assert.equal(findArchivedCard(archive, print, EXPANDED), BRISBANE);
  assert.deepEqual(findArchivedArchetype(online, 'gardevoir', EXPANDED), { event: ONLINE, slug: 'Gardevoir' });
});
