/**
 * The archetype page's Lists tab: odd-slot marking against the archetype's own
 * bar, same-60 folding, tech candidates, filters, and the majors window.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { decodeListIndex, isPlayEventId, type ListCard, type ListRecord } from '../../src/lib/data/lists.ts';
import { EMPTY_DATABASE, type SynonymDatabase } from '../../shared/data/cardIdentity.ts';
import type { ListIndexPayload } from '../../shared/data/reports/listIndex.ts';
import {
  type ArchetypeList,
  collapseSame60,
  creditGroup,
  isBasicEnergy,
  markedCards,
  mergedCards,
  oddSlots,
  slotStats,
  standardGroups,
  techCandidates
} from '../../src/pages/archetypePage/listsModel.ts';
import { inPersonMajors, recentMajors } from '../../src/pages/archetypePage/loadLists.ts';
import { buildCredits, listKey, parseStandardLists, poolMajors } from '../../shared/data/reports/standardLists.ts';
import { ANY, buildPool, subset } from '../../src/pages/archetypePage/filterModel.ts';

/** Lists running every one of `techs`, through the page's shared filter. */
function filterLists(
  lists: ArchetypeList[],
  f: { finish: string; venue: 'all' | 'live' | 'online'; techs: ReadonlySet<string> }
): ArchetypeList[] {
  const pool = buildPool(lists);
  const rules = [...f.techs].map(key => ({ key, card: pool.faces.get(key)!, allow: ANY }));
  return subset(pool, { finish: f.finish, venue: f.venue, rules }).map(p => p.list);
}

const card = (name: string, count: number, set = 'TWM', number = '1'): ListCard => ({
  name,
  count,
  set,
  number,
  category: 'trainer',
  uid: ''
});

let seq = 0;
function list(
  cards: ListCard[],
  opts: { placement?: number; players?: number; tags?: string[]; venue?: 'online' | 'live' } = {}
): ArchetypeList {
  seq += 1;
  const record: ListRecord = {
    id: seq,
    player: `P${seq}`,
    country: '',
    placement: opts.placement ?? seq,
    archetype: 'Dragapult',
    event: { id: 'e', name: 'Weekly', date: '2026-09-20', players: opts.players ?? 100 },
    tags: new Set(opts.tags ?? []),
    cards,
    uids: new Set()
  };
  return { key: `0:${seq}`, record, source: 'Online', venue: opts.venue ?? 'online' };
}

const stock = () => [card('Boss', 3), card('Poffin', 4), card('Psychic Energy', 3)];

test('a staple the list skips is marked as a slot at 0 copies', () => {
  const lists = Array.from({ length: 9 }, () => list(stock()));
  const skipper = list([card('Poffin', 4), card('Psychic Energy', 3)]);
  lists.push(skipper);
  const stats = slotStats(lists);
  assert.deepEqual(
    oddSlots(skipper.record, stats).map(s => [s.card.name, s.card.count, s.share, s.absent]),
    [['Boss', 0, 10, true]]
  );
  assert.deepEqual(oddSlots(lists[0].record, stats), []);
});

test('a stock list marks nothing and an odd count is marked', () => {
  const lists = Array.from({ length: 9 }, () => list(stock()));
  const odd = list([card('Boss', 1), card('Poffin', 4), card('Psychic Energy', 7)]);
  lists.push(odd);
  const stats = slotStats(lists);
  assert.deepEqual(oddSlots(lists[0].record, stats), []);
  const marked = oddSlots(odd.record, stats).map(s => `${s.card.count} ${s.card.name}`);
  assert.deepEqual(marked, ['1 Boss'], 'basic energy never marks, the 1-of Boss does');
});

test('the bar follows how concentrated the archetype is', () => {
  const tight = Array.from({ length: 20 }, () => list(stock()));
  const loose = Array.from({ length: 20 }, (_, i) => list([card(`Tech ${i}`, 1), card('Boss', (i % 4) + 1)]));
  assert.ok(slotStats(tight).bar > slotStats(loose).bar);
  assert.equal(slotStats([]).bar, 60);
});

test('identical 60s fold under their best finish', () => {
  const a = list(stock(), { placement: 9 });
  const b = list(stock(), { placement: 2 });
  const c = list([card('Boss', 2)], { placement: 1 });
  const groups = collapseSame60([a, b, c]);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].face, c);
  assert.equal(groups[1].face, b);
  assert.deepEqual(groups[1].others, [a]);
});

test('tech candidates skip staples, basics and bare-name cards', () => {
  const lists = Array.from({ length: 10 }, (_, i) =>
    list([
      card('Boss', 3),
      card('Psychic Energy', 3),
      ...(i < 3 ? [card('Judge', 1)] : []),
      ...(i < 2 ? [card('Bare', 1, '', '')] : [])
    ])
  );
  assert.deepEqual(
    techCandidates(lists).map(t => t.name),
    ['Judge']
  );
  assert.ok(isBasicEnergy('Basic Fire Energy') && !isBasicEnergy('Telepathic Psychic Energy'));
});

test('filters combine finish, venue and techs', () => {
  const lists = [
    list([card('Judge', 1)], { tags: ['top8'], venue: 'live' }),
    list([card('Judge', 1)], { tags: [], venue: 'online' }),
    list([card('Boss', 1)], { tags: ['top8'], venue: 'online' })
  ];
  const run = (finish: string, venue: 'all' | 'live' | 'online', techs: string[]) =>
    filterLists(lists, { finish, venue, techs: new Set(techs) }).length;
  assert.equal(run('all', 'all', []), 3);
  assert.equal(run('top8', 'all', []), 2);
  assert.equal(run('all', 'online', ['Judge']), 1);
  assert.equal(run('top8', 'live', ['Boss']), 0);
});

test('recent majors are dated folders inside the window, never the online key', () => {
  const now = Date.parse('2026-09-22T12:00:00Z');
  const keys = [
    'Online - Last 14 Days',
    '2026-09-18, Regional Championship Baltimore',
    '2026-08-28, World Championship San Francisco',
    '2026-08-01, Regional Championship Old',
    '2026-10-01, Regional Championship Future'
  ];
  assert.deepEqual(recentMajors(keys, now), [
    '2026-09-18, Regional Championship Baltimore',
    '2026-08-28, World Championship San Francisco'
  ]);
});

test('the pool is the current format, reaching back to span two weekends', () => {
  // A new format (2026-11-20) one weekend old keeps the last format's final weekend, both events.
  const keys = [
    '2026-12-19, Regional Championship Future',
    '2026-11-20, International Championship São Paulo',
    '2026-11-14, Special Event Buenos Aires',
    '2026-11-13, Regional Championship Friday Start',
    '2026-10-31, Regional Championship Gdańsk'
  ];
  assert.deepEqual(poolMajors(keys, '2026-11-22', '2026-11-20'), [
    '2026-11-20, International Championship São Paulo',
    '2026-11-14, Special Event Buenos Aires',
    '2026-11-13, Regional Championship Friday Start'
  ]);
  const later = ['2026-12-04, Regional Championship Las Vegas', ...keys];
  assert.deepEqual(poolMajors(later, '2026-12-13', '2026-11-20'), [
    '2026-12-04, Regional Championship Las Vegas',
    '2026-11-20, International Championship São Paulo'
  ]);
});

/** The cards, filled out to a complete 60. */
const sixty = (cards: ListCard[]): ListCard[] => [
  ...cards,
  card('Filler', 60 - cards.reduce((sum, c) => sum + c.count, 0))
];

test('standard lists: the typical 60, then one per big split, each a strong real finish', () => {
  const base = () => sixty([card('Boss', 3), card('Poffin', 4), card('Dudunsparce ex', 1)]);
  const without = () => sixty([card('Boss', 3), card('Poffin', 4), card('Psychic Energy', 1)]);
  const lists = [
    ...Array.from({ length: 6 }, () => list(base(), { placement: 200, venue: 'live' })),
    list(sixty([card('Boss', 2), card('Poffin', 4), card('Dudunsparce ex', 1)]), { placement: 1, venue: 'live' }),
    list(base(), { placement: 3, venue: 'online' }),
    list(base(), { placement: 40, venue: 'live' }),
    ...Array.from({ length: 4 }, () => list(without(), { placement: 300, venue: 'live' })),
    list(without(), { placement: 12, venue: 'live' })
  ];
  const [typical, split, ...more] = standardGroups(lists);
  assert.equal(typical.face, lists[8]);
  assert.equal(typical.others.length, 7);
  assert.equal(split.face, lists[13]);
  assert.deepEqual(more, []);
  assert.deepEqual(standardGroups([list(base(), { placement: 100, venue: 'live' })]), []);
  // A winning list short of 60 cards is never pinned.
  assert.deepEqual(standardGroups([list([card('Boss', 3)], { placement: 1, venue: 'live' })]), []);
});

test('a count tie goes to the smaller count', () => {
  // Boss ties at 1 and 3. At 1 the light list is closest; at 3 (or the first count seen) both
  // are 59 copies off and the heavy list's better finish would win.
  const heavy = list([card('Boss', 3), card('Ultra Ball', 57)], { placement: 1, venue: 'live' });
  const light = list([card('Boss', 1), card('Iono', 59)], { placement: 2, venue: 'live' });
  assert.equal(standardGroups([heavy, light])[0].face, light);
});

test('a split pins a different 60 within reach of its side, three at most', () => {
  const techs = ['Moltres', 'Fezandipiti', 'Latias', 'Jirachi'];
  // Each tech is run by four lists in ten: the typical list skips all four.
  const lists = [
    ...Array.from({ length: 2 }, () => list(sixty([card('Boss', 3)]), { placement: 100, venue: 'live' })),
    list(sixty([card('Boss', 3)]), { placement: 5, venue: 'live' }),
    ...techs.flatMap((tech, i) => [
      list(sixty([card('Boss', 3), card(tech, 1)]), { placement: 200, venue: 'live' }),
      list(sixty([card('Boss', 3), card(tech, 1)]), { placement: 10 + i, venue: 'live' })
    ])
  ];
  const groups = standardGroups(lists);
  assert.equal(groups.length, 4);
  assert.equal(groups[0].face, lists[2]);
  assert.equal(new Set(groups.map(g => g.face.record.cards.length)).size, 2);
  // A side whose closest strong list is more than six copies off its typical list pins nothing.
  const far = [
    ...Array.from({ length: 12 }, () => list(sixty([card('Boss', 3)]), { placement: 3, venue: 'live' })),
    ...Array.from({ length: 3 }, () => list(sixty([card('Moltres', 1)]), { placement: 300, venue: 'live' })),
    list(sixty([card('Moltres', 1), card('Iono', 7)]), { placement: 4, venue: 'live' })
  ];
  assert.equal(standardGroups(far).length, 1);
  // When the typical pick is also the closest on a split's side, the side's next 60 is pinned.
  const both = sixty([card('Boss', 3), card('Moltres', 1)]);
  const shared = [
    ...Array.from({ length: 6 }, () => list(sixty([card('Boss', 3)]), { placement: 300, venue: 'live' })),
    ...Array.from({ length: 3 }, () => list(both, { placement: 300, venue: 'live' })),
    list(both, { placement: 1, venue: 'live' }),
    list(sixty([card('Boss', 2), card('Moltres', 1)]), { placement: 2, venue: 'live' })
  ];
  const [main, moltres] = standardGroups(shared);
  assert.equal(main.face, shared[9]);
  assert.equal(moltres?.face, shared[10]);
});

test('a standard list is credited to the earliest top 8 with its exact 60', () => {
  const deck = [
    { ...card('Boss', 3), uid: 'Boss::TWM::001' },
    { ...card('Poffin', 4), uid: 'Poffin::TWM::002' }
  ];
  const payload = (date: string, rows: [string, number][], boss = '1'): ListIndexPayload => ({
    schemaVersion: 1,
    tags: [],
    archetypes: ['Dragapult'],
    events: [['labs:1', `Regional ${date}`, date, 900]],
    cards: [
      ['Boss', 'TWM', boss, 'trainer'],
      ['Poffin', 'TWM', '2', 'trainer']
    ],
    decks: rows.map(([player, placement]) => [player, '', placement, 0, 0, 0, [0, 3, 1, 4]])
  });
  // A same-named card that isn't a printing of the same card is a different 60.
  const other = [
    { key: '2026-09-01, Regional Championship D', lists: payload('2026-09-01', [['Other card', 1]], '99') }
  ];
  const credits = buildCredits(
    [
      ...other,
      { key: '2026-11-28, Regional Championship B', lists: payload('2026-11-28', [['Late', 1]]) },
      { key: '2026-10-09, Regional Championship C', lists: payload('2026-10-09', [['Same day', 3]]) },
      {
        key: '2026-10-09, Regional Championship A',
        lists: payload('2026-10-09', [
          ['Fringe', 40],
          ['Second', 5],
          ['First', 2]
        ])
      }
    ],
    null
  );
  const face = list(deck, { placement: 2, venue: 'live' });
  assert.deepEqual(credits[listKey(mergedCards(face.record).map(c => [c.uid, c.count]))], [
    'Regional 2026-10-09',
    '2026-10-09',
    'First',
    2,
    900,
    'labs:1'
  ]);
  // The bigger field wins a same-day tie; an empty date falls back to the folder key's.
  const sameDay = (players: number, player: string): ListIndexPayload => ({
    ...payload('2026-10-09', [[player, 1]]),
    events: [['labs:2', '', players > 1000 ? 'May 31, 20' : '', players]]
  });
  const tie = buildCredits(
    [
      { key: '2026-10-09, Regional Championship Austin', lists: sameDay(300, 'Small') },
      { key: '2026-10-09, Regional Championship Zurich', lists: sameDay(3000, 'Big') }
    ],
    null
  );
  assert.deepEqual(Object.values(tie), [['Regional Championship Zurich', '2026-10-09', 'Big', 1, 3000, 'labs:2']]);
  // A card index past the dictionary is skipped, as the browser's decoder skips it.
  const stray = payload('2026-08-01', [['Stray', 1]]);
  stray.decks[0][6] = [0, 3, 1, 4, 99, 1];
  assert.equal(
    buildCredits([{ key: '2026-08-01, Regional Championship E', lists: stray }], null)[
      listKey(mergedCards(face.record).map(c => [c.uid, c.count]))
    ]?.[2],
    'Stray'
  );
  // A reprint the synonym database folds into the canonical print is the same 60.
  const folded = buildCredits(other, { synonyms: { 'Boss::TWM::099': 'Boss::TWM::001' }, canonicals: {} });
  assert.equal(creditGroup({ face, others: [] }, folded).face.record.player, 'Other card');
  const credited = creditGroup({ face, others: [] }, credits);
  assert.equal(credited.face.record.player, 'First');
  assert.deepEqual(credited.others, [face]);
  assert.equal(creditGroup({ face, others: [] }, {}).face, face);
  // A credited pilot already in the group leads it, under the group's key, the rest by finish.
  const first = list(deck, { placement: 2, venue: 'live' });
  first.record.player = 'First';
  first.record.event = { id: 'labs:1', name: 'Regional 2026-10-09', date: '2026-10-09', players: 900 };
  const later = list(deck, { placement: 9, venue: 'live' });
  const promoted = creditGroup({ face, others: [later, first] }, credits);
  assert.equal(promoted.face.record.cards, first.record.cards);
  assert.equal(promoted.face.record.player, 'First');
  assert.equal(promoted.face.key, face.key);
  assert.deepEqual(promoted.others, [face, later]);
  // The pilot still leads when the loaded index left the event's name and date empty, showing the credit's.
  first.record.event = { id: 'labs:1', name: '', date: 'May 31, 20', players: 900 };
  const blank = creditGroup({ face, others: [later, first] }, credits).face.record;
  assert.equal(blank.cards, first.record.cards);
  assert.deepEqual(
    [blank.event?.id, blank.event?.name, blank.event?.date],
    ['labs:1', 'Regional 2026-10-09', '2026-10-09']
  );
  // As the group's own lead, the pilot's malformed date is replaced by the credit's.
  first.record.event = { id: 'labs:1', name: 'Regional 2026-10-09', date: 'May 31, 20', players: 900 };
  const lead = creditGroup({ face: first, others: [later] }, credits).face.record;
  assert.deepEqual([lead.player, lead.event?.date], ['First', '2026-10-09']);
  // The same pilot and placement at another event is not the credited finish.
  first.record.event = { id: 'labs:9', name: '', date: '', players: 900 };
  assert.equal(creditGroup({ face, others: [later, first] }, credits).face.record.event?.id, '');
  first.record.event = { id: 'labs:1', name: 'Regional 2026-10-09', date: '2026-10-09', players: 900 };
  // The same pilot's other finish with that 60 is not the credited one.
  first.record.placement = 21;
  const other21 = creditGroup({ face, others: [later, first] }, credits);
  assert.equal(other21.face.record.placement, 2);
  assert.equal(other21.face.record.event?.id, '');
});

test('the standard-lists payload rejects impossible dates and field sizes', () => {
  const payload = (majors: string[], credit: unknown[]) => ({ schemaVersion: 1, majors, credits: { k: credit } });
  const credit = ['Regional', '2026-11-20', 'Riley', 1, 900, 'labs:1'];
  assert.notEqual(parseStandardLists(payload(['2026-11-20, Regional'], credit)), null);
  assert.equal(parseStandardLists(payload(['2026-02-31, Regional'], credit)), null);
  assert.equal(parseStandardLists(payload([], ['Regional', 'yesterday', 'Riley', 1, 900, 'labs:1'])), null);
  assert.equal(parseStandardLists(payload([], ['Regional', '2026-11-20', 'Riley', 1, -200, 'labs:1'])), null);
  assert.equal(parseStandardLists(payload([], ['Regional', '2026-11-20', 'Riley', 8, 1, 'labs:1'])), null);
  // An unknown field size is 0 in the list index, and must not void the file.
  assert.notEqual(parseStandardLists(payload([], ['Regional', '2026-11-20', 'Riley', 1, 0, 'labs:1'])), null);
});

test('a major published after the pool was built joins it', () => {
  const now = Date.parse('2026-12-13T12:00:00Z');
  const pool = [
    '2026-12-04, Regional Championship Las Vegas',
    '2026-11-20, International Championship São Paulo',
    '2026-10-09, Regional Championship Louisville'
  ];
  const keys = [
    'Online - Last 14 Days',
    '2026-12-11, Regional Championship New',
    '2026-12-04, Regional Championship Las Vegas',
    '2026-11-20, International Championship São Paulo',
    '2026-11-19, Regional Championship Same Weekend',
    '2026-10-31, Regional Championship Backfilled Past A Month',
    '2026-10-09, Regional Championship Louisville',
    '2026-10-08, Regional Championship Same Weekend Thursday',
    '2026-10-03, Regional Championship Before The Pool',
    '2026-12-06, League Cup Published By Hand'
  ];
  assert.deepEqual(inPersonMajors(pool, keys, now), [
    '2026-12-11, Regional Championship New',
    '2026-12-04, Regional Championship Las Vegas',
    '2026-11-20, International Championship São Paulo',
    '2026-11-19, Regional Championship Same Weekend',
    '2026-10-31, Regional Championship Backfilled Past A Month',
    '2026-10-09, Regional Championship Louisville',
    '2026-10-08, Regional Championship Same Weekend Thursday'
  ]);
  const lastMonth = [
    '2026-12-11, Regional Championship New',
    '2026-12-04, Regional Championship Las Vegas',
    '2026-11-20, International Championship São Paulo',
    '2026-11-19, Regional Championship Same Weekend'
  ];
  assert.deepEqual(inPersonMajors(undefined, keys, now), lastMonth);
  assert.deepEqual(inPersonMajors([], keys, now), lastMonth);
  // A repeated pool key loads its event once.
  assert.deepEqual(inPersonMajors([pool[0], ...pool], keys, now).filter(key => key === pool[0]).length, 1);
});

test('printings of one card count as one slot', () => {
  const split = [card('Iono', 2, 'PAL', '185'), card('Iono', 2, 'PAF', '80')];
  const lists = Array.from({ length: 10 }, () => list([card('Iono', 4, 'PAL', '185')]));
  lists.push(list(split));
  const stats = slotStats(lists);
  assert.equal(stats.pairShare('Iono', 4), 100);
  assert.deepEqual(oddSlots(lists[10].record, stats), []);
  assert.equal(collapseSame60(lists).length, 1);
});

test('same-name cards with distinct canonical identities stay separate', () => {
  const a = { ...card('Pikachu', 2), uid: 'pikachu-a' };
  const b = { ...card('Pikachu', 2), uid: 'pikachu-b' };
  assert.equal(mergedCards(list([a, b]).record).length, 2);
  assert.equal(collapseSame60([list([a]), list([b])]).length, 2);
  assert.equal(collapseSame60([list([a, b]), list([{ ...a, count: 4 }])]).length, 2);
});

test('canonical reprints merge regardless of printing or display name and card order', () => {
  const a = { ...card('Iono', 2, 'PAL', '185'), uid: 'iono' };
  const b = { ...card('Iono reprint', 2, 'PAF', '80'), uid: 'iono' };
  const energy = card('Psychic Energy', 56);
  assert.deepEqual(mergedCards(list([a, b]).record), [{ ...a, count: 4 }]);
  assert.equal(collapseSame60([list([a, energy, b]), list([energy, { ...b, count: 4 }])]).length, 1);
});

test('same-name canonical slots have independent shares and odd-slot scores', () => {
  const a = { ...card('Goldeen', 3), uid: 'goldeen-a' };
  const b = { ...card('Goldeen', 1), uid: 'goldeen-b' };
  const lists = Array.from({ length: 9 }, () => list([a]));
  const both = list([a, b]);
  lists.push(both);
  const stats = slotStats(lists);
  assert.equal(stats.nameShare(a.uid), 100);
  assert.equal(stats.nameShare(b.uid), 10);
  assert.equal(stats.pairShare(a.uid, 3), 100);
  assert.equal(stats.pairShare(b.uid, 1), 10);
  assert.equal(stats.pairShare(a.uid, 1), 0);
  assert.equal(stats.pairShare(b.uid, 3), 0);
  assert.deepEqual(oddSlots(both.record, stats), [{ card: b, share: 10 }]);
  const equalCounts = slotStats([list([a, { ...b, count: 3 }])]);
  assert.equal(equalCounts.pairShare(a.uid, 3), 100);
  assert.equal(equalCounts.pairShare(b.uid, 3), 100);
});

const REPRINT_PAYLOAD: ListIndexPayload = {
  schemaVersion: 1,
  tags: [],
  archetypes: ['Dragapult'],
  events: [],
  cards: [
    ['Iono', 'PAL', '185', 'trainer'],
    ['Iono', 'PAF', '80', 'trainer']
  ],
  decks: [
    ['A', '', 1, 0, -1, 0, [0, 2, 1, 2]],
    ['B', '', 2, 0, -1, 0, [1, 4]]
  ]
};

function reprintLists(db: SynonymDatabase | null): ArchetypeList[] {
  return decodeListIndex(REPRINT_PAYLOAD, db).map(record => ({
    key: String(record.id),
    record,
    source: 'Online',
    venue: 'online'
  }));
}

[null, EMPTY_DATABASE].forEach(db => {
  test(`reprints fold by name when the synonym database is ${db ? 'empty' : 'missing'}`, () => {
    const lists = reprintLists(db);
    assert.notEqual(lists[0].record.cards[0].uid, lists[0].record.cards[1].uid, 'raw lookup UIDs remain intact');
    assert.equal(mergedCards(lists[0].record).length, 1);
    assert.equal(mergedCards(lists[0].record)[0].count, 4);
    assert.equal(collapseSame60(lists).length, 1);
    const stats = slotStats(lists);
    assert.equal(stats.nameShare('Iono'), 100);
    assert.equal(stats.pairShare('Iono', 4), 100);
    assert.deepEqual(oddSlots(lists[0].record, stats), []);
  });
});

test('a canonical UID matching its raw printing stays canonical with a populated database', () => {
  const uid = 'Iono::PAL::185';
  const lists = reprintLists({ synonyms: { 'Iono::PAF::080': uid }, canonicals: {} });
  assert.equal(collapseSame60(lists).length, 1);
  assert.equal(slotStats(lists).nameShare(uid), 100);
  assert.equal(slotStats(lists).pairShare(uid, 4), 100);
});

test('tech candidates and the tech filter key on canonical identity, not display name', () => {
  const a = { ...card('Pikachu', 1, 'SVI', '1'), uid: 'pikachu-a' };
  const b = { ...card('Pikachu', 1, 'PAF', '2'), uid: 'pikachu-b' };
  const reprint = { ...card('Pikachu', 1, 'MEW', '3'), uid: 'pikachu-a' };
  const lists = [
    list([card('Boss', 3), a]),
    list([card('Boss', 3), reprint]),
    list([card('Boss', 3), b]),
    ...Array.from({ length: 7 }, () => list([card('Boss', 3)]))
  ];
  const techs = techCandidates(lists);
  assert.deepEqual(
    techs.map(t => [t.key, t.share]),
    [
      ['pikachu-a', 20],
      ['pikachu-b', 10]
    ]
  );
  const shown = filterLists(lists, { finish: 'all', venue: 'all', techs: new Set(['pikachu-a']) });
  assert.deepEqual(
    shown.map(l => l.record.cards[1]),
    [a, reprint]
  );
});

test('marked lines cover every printing of an odd slot and only the picked identity', () => {
  const a = { ...card('Iono', 2, 'PAL', '185'), uid: 'iono' };
  const b = { ...card('Iono', 2, 'PAF', '80'), uid: 'iono' };
  const other = { ...card('Pikachu', 1, 'SVI', '1'), uid: 'pikachu-a' };
  const sameName = { ...card('Pikachu', 1, 'PAF', '2'), uid: 'pikachu-b' };
  const { record } = list([a, b, other, sameName]);
  const odd = [{ card: { ...a, count: 4 }, share: 5 }];
  assert.deepEqual([...markedCards(record, odd, new Set())], [a, b]);
  assert.deepEqual([...markedCards(record, [], new Set(['pikachu-b']))], [sameName]);
});

test("only Limitless Play's event ids count as Play events, not a format's Regionals", () => {
  assert.equal(isPlayEventId('6b14867d7af758ea4ced12db'), true);
  assert.equal(isPlayEventId('limitless-393'), false);
});
