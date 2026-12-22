import test from 'node:test';
import assert from 'node:assert/strict';

import { type ArchiveReportInput, buildArchive, parseArchive } from '../../shared/data/archive.ts';

const GARDEVOIR = 'Gardevoir ex::SVI::086';
const BIG = 2000;

function event(
  key: string,
  cards: [string, number][],
  options: { deckTotal?: number; archetypes?: ArchiveReportInput['archetypes'] } = {}
): ArchiveReportInput {
  return {
    key,
    deckTotal: options.deckTotal ?? BIG,
    cards: cards.map(([uid, pct]) => ({ uid, pct, found: Math.round((pct * (options.deckTotal ?? BIG)) / 100) })),
    archetypes: options.archetypes ?? []
  };
}

test('events are ordered oldest first and cards point at their peak and last major', () => {
  const archive = buildArchive([
    event('2025-06-13, International Championship New Orleans', [[GARDEVOIR, 12]]),
    event('2024-09-13, Regional Championship Baltimore', [[GARDEVOIR, 8]]),
    event('2026-10-17, Regional Championship Nice', [])
  ]);
  assert.deepEqual(archive.events, [
    '2024-09-13, Regional Championship Baltimore',
    '2025-06-13, International Championship New Orleans',
    '2026-10-17, Regional Championship Nice'
  ]);
  assert.deepEqual(archive.cards, [{ name: 'Gardevoir ex', set: 'SVI', number: '086', open: 1, pct: 12, last: 1 }]);
});

test('a small event cannot take the peak from a large one', () => {
  const archive = buildArchive([
    event('2026-01-24, Regional Championship Birmingham', [[GARDEVOIR, 9.5]]),
    event('2026-01-24, Special Event Auckland', [[GARDEVOIR, 23.94]], { deckTotal: 71 })
  ]);
  const [card] = archive.cards;
  assert.equal(archive.events[card.open], '2026-01-24, Regional Championship Birmingham');
  assert.equal(card.pct, 9.5);
  assert.equal(archive.events[card.last!], '2026-01-24, Special Event Auckland');
});

test('an eligible event takes the peak even after a higher small-event share', () => {
  const archive = buildArchive([
    event('2025-01-01, Special Event Small', [[GARDEVOIR, 30]], { deckTotal: 50 }),
    event('2025-02-01, Regional Championship Big', [[GARDEVOIR, 5]])
  ]);
  assert.equal(archive.cards[0].open, 1);
  assert.equal(archive.cards[0].pct, 5);
});

test('a card seen only at small events still peaks at the best of them', () => {
  const archive = buildArchive([
    event('2025-01-01, Special Event A', [[GARDEVOIR, 4]], { deckTotal: 60 }),
    event('2025-02-01, Special Event B', [[GARDEVOIR, 6]], { deckTotal: 70 }),
    event('2025-03-01, Special Event C', [[GARDEVOIR, 5]], { deckTotal: 80 })
  ]);
  assert.deepEqual(
    { open: archive.cards[0].open, pct: archive.cards[0].pct, last: archive.cards[0].last },
    { open: 1, pct: 6, last: 2 }
  );
});

test('a tied share goes to the later event', () => {
  const archive = buildArchive([
    event('2025-01-01, Regional A', [[GARDEVOIR, 7]]),
    event('2025-02-01, Regional B', [[GARDEVOIR, 7]])
  ]);
  assert.equal(archive.cards[0].open, 1);
});

test('prints resolving to one canonical inside an event count once, at the higher share', () => {
  const archive = buildArchive([
    event('2025-01-01, Regional A', [
      [GARDEVOIR, 3],
      [GARDEVOIR, 11.236]
    ])
  ]);
  assert.equal(archive.cards.length, 1);
  assert.equal(archive.cards[0].pct, 11.24);
});

test('malformed uids, cards in no deck and non-finite shares are skipped', () => {
  const archive = buildArchive([
    event('2025-01-01, Regional A', [
      ['Gardevoir ex', 10],
      ['Iono::PAL::185', 0],
      ['Ultra Ball::SVI::196', Number.NaN],
      ['Boss’s Orders::PAL::172', 40]
    ])
  ]);
  assert.deepEqual(
    archive.cards.map(card => card.name),
    ['Boss’s Orders']
  );
});

test('cards sort by name, then set, then number', () => {
  const archive = buildArchive([
    event('2025-01-01, Regional A', [
      ['Pikachu ex::SSP::057', 1],
      ['Gardevoir ex::SVI::245', 1],
      ['Gardevoir ex::PAF::233', 1],
      ['Gardevoir ex::SVI::228', 1]
    ])
  ]);
  assert.deepEqual(
    archive.cards.map(card => `${card.name} ${card.set} ${card.number}`),
    ['Gardevoir ex PAF 233', 'Gardevoir ex SVI 228', 'Gardevoir ex SVI 245', 'Pikachu ex SSP 057']
  );
});

test('archetype share comes from deck counts and the label follows the latest event', () => {
  const archive = buildArchive([
    event('2025-01-01, Regional A', [], {
      deckTotal: 1000,
      archetypes: [{ name: 'gardevoir', label: 'Gardevoir', deckCount: 150 }]
    }),
    event('2025-02-01, Regional B', [], {
      deckTotal: 1000,
      archetypes: [
        { name: 'gardevoir', label: 'Gardevoir ex', deckCount: 90 },
        { name: 'regidrago', label: '', deckCount: 30 },
        { name: 'ghost', label: 'Ghost', deckCount: 0 },
        { name: 'missing', label: 'Missing', deckCount: null },
        { name: '', label: 'Nameless', deckCount: 10 },
        { name: 'other', label: 'Other', deckCount: 10 }
      ]
    })
  ]);
  assert.deepEqual(archive.archetypes, [
    { name: 'gardevoir', label: 'Gardevoir ex', open: 0, pct: 15, last: 1 },
    { name: 'regidrago', label: 'regidrago', open: 1, pct: 3, last: 1 }
  ]);
});

test('an event with no decks contributes no archetype share', () => {
  const archive = buildArchive([
    event('2025-01-01, Regional A', [], { deckTotal: 0, archetypes: [{ name: 'a', label: 'A', deckCount: 5 }] })
  ]);
  assert.deepEqual(archive.archetypes, []);
});

test('a built archive survives its own validation, and a malformed one reads as missing', () => {
  const archive = buildArchive([
    event('2025-01-01, Regional A', [[GARDEVOIR, 12]], {
      archetypes: [{ name: 'gardevoir', label: 'Gardevoir', deckCount: 150 }]
    })
  ]);
  assert.deepEqual(parseArchive(JSON.parse(JSON.stringify(archive))), archive);
  assert.equal(parseArchive({ ...archive, schemaVersion: 2 }), null);
  assert.equal(parseArchive({ ...archive, cards: [{ name: 'Gardevoir ex' }] }), null);
  assert.equal(parseArchive([]), null);
});

const MAJOR = '2025-08-15, World Championships 2025';
const ONLINE = 'Online - Last 14 Days';

/** Where one card opens, given its deck count in each report. */
function opensOn(decks: Record<string, number>): { open: string; online?: true; last?: number } {
  const input = (key: string) => event(key, [[GARDEVOIR, decks[key] / 100]], { deckTotal: 10_000 });
  const { events, cards } = buildArchive(
    MAJOR in decks ? [input(MAJOR)] : [],
    Object.keys(decks)
      .filter(key => key !== MAJOR)
      .map(input)
  );
  const [{ open, online, last }] = cards;
  return { open: events[open], ...(online && { online }), ...(last !== undefined && { last }) };
}

test('a card opens on a format still played, then its major, then any report with enough decks', () => {
  assert.equal(opensOn({ 'format:eternal': 200, 'format:expanded': 20, [MAJOR]: 900 }).open, 'format:expanded');
  assert.equal(opensOn({ 'format:expanded': 19, 'format:eternal': 20, [MAJOR]: 900 }).open, 'format:eternal');
  assert.equal(opensOn({ 'format:expanded': 19, 'format:efg': 500, [MAJOR]: 3 }).open, MAJOR);
  assert.equal(opensOn({ 'format:city-leagues': 90, 'format:efg': 20, 'format:glc': 19 }).open, 'format:efg');
  assert.equal(opensOn({ 'format:city-leagues': 90, 'format:svi-asc': 20 }).open, 'format:svi-asc');
  assert.equal(opensOn({ 'format:city-leagues': 20, 'format:glc': 19 }).open, 'format:city-leagues');
  assert.equal(opensOn({ 'format:glc': 3, 'format:rspk': 7, 'format:efg': 5 }).open, 'format:rspk');
});

test('a card names its last major only when it had one, and says when the online report has enough of it', () => {
  assert.deepEqual(opensOn({ 'format:eternal': 108 }), { open: 'format:eternal' });
  assert.deepEqual(opensOn({ [ONLINE]: 20, [MAJOR]: 900 }), { open: MAJOR, online: true, last: 0 });
  assert.deepEqual(opensOn({ [ONLINE]: 19, [MAJOR]: 900 }), { open: MAJOR, last: 0 });
});

test('an archetype opens under its report’s slug, and an old era’s only where no later one took its name', () => {
  const deck = (key: string, name: string, label = name) =>
    event(key, [], { archetypes: [{ name, label, deckCount: 40 }] });
  const archive = buildArchive(
    [event(MAJOR, [], { archetypes: ['tyranitar', 'gardevoir'].map(name => ({ name, label: '', deckCount: 9 })) })],
    [
      deck('format:worlds-2010', 'Tyranitar'),
      deck('format:rspk', 'Bombtar'),
      deck('format:expanded', 'Gardevoir'),
      deck('format:efg', 'Fusion_Mew', 'Fusion Mew'),
      deck('format:city-leagues', 'Malamar'),
      event('format:sum-lot', [], {
        archetypes: ['Malamar', 'Passimian'].map(name => ({ name, label: name, deckCount: 40 }))
      })
    ]
  );
  assert.deepEqual(
    archive.archetypes.map(({ name, label, open }) => [name, label, archive.events[open]]),
    [
      ['Bombtar', 'Bombtar', 'format:rspk'],
      ['Fusion_Mew', 'Fusion Mew', 'format:efg'],
      ['Gardevoir', 'gardevoir', 'format:expanded'],
      ['Malamar', 'Malamar', 'format:city-leagues'],
      ['Passimian', 'Passimian', 'format:sum-lot'],
      ['tyranitar', 'tyranitar', MAJOR]
    ]
  );
});
