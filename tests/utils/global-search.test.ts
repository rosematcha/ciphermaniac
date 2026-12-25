import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildSearchIndex,
  PAGE_ENTRIES,
  type SearchEntry,
  type SearchHit,
  type SearchKind,
  type SearchSources,
  searchTiered
} from '../../src/lib/globalSearch';
import { createSearchLoader } from '../../src/lib/searchLoader';
import type { ArchivePayload } from '../../shared/data/archive';
import { EMPTY_DATABASE } from '../../shared/data/cardIdentity';
import type { PlayerIndexSlimEntry } from '../../shared/playerTypes';
import type { ArchetypeIndexEntry, CardItem } from '../../src/types';

function card(name: string, set: string, number: string, pct: number): CardItem {
  return { name, set, number, pct, found: 0, total: 0 };
}

function archetype(name: string, label: string, percent: number): ArchetypeIndexEntry {
  return { name, label, percent, deckCount: 1, thumbnails: [], icons: ['dragapult'] };
}

function player(playerId: string, name: string, eventCount: number): PlayerIndexSlimEntry {
  return { playerId, name, eventCount, wins: 0, losses: 0, day2s: 0, topCuts: 0, tournamentWins: 0 };
}

const sources: SearchSources = {
  archetypes: [
    archetype('Dragapult_Dusknoir', 'Dragapult Dusknoir', 8),
    archetype('Dragapult', 'Dragapult', 12),
    archetype('Gardevoir', 'Gardevoir', 5)
  ],
  cards: [
    card('Dragapult ex', 'TWM', '130', 20),
    card('Pokégear 3.0', 'SVI', '186', 40),
    card('Iono', 'PAL', '185', 90),
    card('Arven', 'SVI', '181', 80),
    card('Nest Ball', 'SVI', '255', 70)
  ],
  players: [player('1', 'Drago Sanchez', 3), player('2', 'Ada Dragon', 9)],
  tournaments: ['2026-06-12, International Championship New Orleans', '2026-05-30, Regional Championship Milwaukee']
};

const index = buildSearchIndex(sources);

function labels(query: string): string[] {
  return searchTiered(index, query).hits.map(h => h.entry.label);
}

test('buildSearchIndex flattens every source with routes and sublabels', () => {
  assert.equal(index.length, 12);
  const pult = index.find(e => e.kind === 'archetype' && e.label === 'Dragapult Dusknoir');
  assert.equal(pult?.href, '/archetypes/Dragapult_Dusknoir');
  assert.equal(pult?.sublabel, '8.0%');
  const arven = index.find(e => e.label === 'Arven');
  assert.equal(arven?.href, '/cards/SVI/181');
  assert.equal(arven?.sublabel, 'SVI 181');
  assert.equal(index.find(e => e.kind === 'player' && e.label === 'Ada Dragon')?.sublabel, '9 events');
  const event = index.find(e => e.kind === 'tournament');
  assert.equal(event?.label, 'New Orleans Internationals');
  assert.ok(event?.kind === 'tournament' && event.tournament.startsWith('2026-06-12'));
  assert.match(event?.href ?? '', /^\/\?scope=/);
  assert.match(event?.sublabel ?? '', /2026/);
});

test('buildSearchIndex skips cards without a set or number and tolerates missing sources', () => {
  const partial = buildSearchIndex({ cards: [{ name: 'Nameless', found: 0, total: 0, pct: 0 }], players: null });
  assert.deepEqual(partial, []);
});

test('empty and whitespace queries return nothing', () => {
  assert.deepEqual(searchTiered(index, ''), { groups: [], hits: [] });
  assert.deepEqual(searchTiered(index, '   '), { groups: [], hits: [] });
});

test('tiers order exact, then prefix, then word-start, then substring', () => {
  const hits = searchTiered(index, 'dragapult').hits.map(h => [h.entry.label, h.tier]);
  assert.deepEqual(hits, [
    ['Dragapult', 1],
    ['Dragapult Dusknoir', 2],
    ['Dragapult ex', 2]
  ]);
  const drag = searchTiered(index, 'drag').hits.map(h => [h.entry.kind, h.entry.label, h.tier]);
  assert.deepEqual(drag, [
    ['archetype', 'Dragapult', 2],
    ['archetype', 'Dragapult Dusknoir', 2],
    ['card', 'Dragapult ex', 2],
    ['player', 'Drago Sanchez', 2],
    ['player', 'Ada Dragon', 3]
  ]);
  assert.deepEqual(
    searchTiered(index, 'ardev').hits.map(h => h.tier),
    [4]
  );
});

test('within a tier, kinds order archetype, card, player, tournament, then prominence', () => {
  const { hits } = searchTiered(index, 'a');
  const tier2 = hits.filter(h => h.tier === 2).map(h => h.entry.label);
  assert.deepEqual(tier2, ['Arven', 'Ada Dragon']);
  const cards = searchTiered(index, 'svi').hits.map(h => h.entry.label);
  assert.deepEqual(cards, ['Arven', 'Nest Ball', 'Pokégear 3.0']);
});

test('results are grouped by kind in best-hit order', () => {
  const { groups, hits } = searchTiered(index, 'drag');
  assert.deepEqual(
    groups.map(g => [g.kind, g.hits.length]),
    [
      ['archetype', 2],
      ['card', 1],
      ['player', 2]
    ]
  );
  assert.deepEqual(
    hits,
    groups.flatMap(g => g.hits)
  );
});

test('caps apply per kind and in total', () => {
  const many = buildSearchIndex({
    cards: Array.from({ length: 9 }, (_, i) => card(`Ball ${i}`, 'SVI', String(i), i)),
    players: Array.from({ length: 9 }, (_, i) => player(String(i), `Ball Player ${i}`, i))
  });
  const def = searchTiered(many, 'ball');
  assert.equal(def.groups[0].hits.length, 5);
  assert.equal(def.hits.length, 10);
  assert.equal(def.hits[0].entry.label, 'Ball 8');
  assert.equal(searchTiered(many, 'ball', { perKind: 5, total: 7 }).hits.length, 7);
});

function compareReference(a: SearchHit, b: SearchHit): number {
  const kinds = ['archetype', 'card', 'page', 'player', 'tournament'];
  return (
    a.tier - b.tier ||
    kinds.indexOf(a.entry.kind) - kinds.indexOf(b.entry.kind) ||
    b.entry.weight - a.entry.weight ||
    a.entry.label.localeCompare(b.entry.label) ||
    a.entry.href.localeCompare(b.entry.href)
  );
}

test('bounded selection equals exhaustive ranking across queries, input orders and limits', () => {
  const many = buildSearchIndex({
    cards: Array.from({ length: 90 }, (_, i) => card(`Ball ${i % 13}`, 'SVI', String(i), i % 7)),
    players: Array.from({ length: 90 }, (_, i) => player(String(i), `Ball Player ${i % 13}`, i % 7)),
    archetypes: Array.from({ length: 90 }, (_, i) => archetype(`Ball_${i}`, `Ball Archetype ${i % 13}`, i % 7)),
    tournaments: sources.tournaments
  });
  for (const entries of [many, [...many].reverse()]) {
    for (const query of ['ball', 'ball 1', 'a', 'svi/1', 'player', 'milwaukee', 'not found']) {
      const exhaustive = searchTiered(entries, query, { perKind: entries.length, total: entries.length });
      const ranked = [...exhaustive.hits].sort(compareReference);
      for (const limits of [
        { perKind: 1, total: 2 },
        { perKind: 5, total: 7 },
        { perKind: 50, total: 200 }
      ]) {
        const counts = new Map<SearchKind, number>();
        const groups = new Map<SearchKind, SearchHit[]>();
        let kept = 0;
        for (const hit of ranked) {
          const count = counts.get(hit.entry.kind) ?? 0;
          if (kept >= limits.total || count >= limits.perKind) {
            continue;
          }
          counts.set(hit.entry.kind, count + 1);
          const group = groups.get(hit.entry.kind) ?? [];
          group.push(hit);
          groups.set(hit.entry.kind, group);
          kept++;
        }
        const expected = [...groups].map(([kind, hits]) => ({ kind, hits }));
        assert.deepEqual(
          searchTiered(entries, query, limits),
          {
            groups: expected,
            hits: expected.flatMap(group => group.hits)
          },
          `${query}: ${JSON.stringify(limits)}`
        );
      }
    }
  }
});

test('ties preserve input order, caps may be empty, and the input index is untouched', () => {
  const original = index.find(entry => entry.label === 'Arven')!;
  const entries: SearchEntry[] = [
    { ...original, sublabel: 'first' },
    { ...original, sublabel: 'second' },
    { ...original, sublabel: 'third' }
  ];
  const before = structuredClone(entries);
  assert.deepEqual(
    searchTiered(entries, 'arven', { perKind: 2, total: 20 }).hits.map(hit => hit.entry.sublabel),
    ['first', 'second']
  );
  assert.deepEqual(searchTiered(entries, 'arven', { perKind: 0, total: 20 }), { groups: [], hits: [] });
  assert.deepEqual(searchTiered(entries, 'arven', { perKind: 5, total: 0 }), { groups: [], hits: [] });
  assert.deepEqual(entries, before);
});

test('a later exact key outranks earlier substring keys and a label prefix', () => {
  const entry = { ...index[0], keys: ['dragapult dusknoir', 'drag'] };
  assert.equal(searchTiered([entry], 'drag dusk').hits[0].tier, 3);
  entry.keys.push('dusk');
  assert.equal(searchTiered([entry], 'drag dusk').hits[0].tier, 1);
});

test('diacritics fold on both sides', () => {
  assert.deepEqual(labels('pokegear'), ['Pokégear 3.0']);
  assert.deepEqual(labels('POKÉGEAR'), ['Pokégear 3.0']);
});

test('multi-word queries need every word to match and take the weakest tier', () => {
  const { hits } = searchTiered(index, 'drag dusk');
  assert.deepEqual(
    hits.map(h => [h.entry.label, h.tier]),
    [['Dragapult Dusknoir', 3]]
  );
  assert.deepEqual(labels('dragapult nope'), []);
});

test('set and number find a card exactly', () => {
  const svi = searchTiered(index, 'SVI 181').hits;
  assert.equal(svi[0].entry.label, 'Arven');
  assert.equal(svi[0].tier, 1);
  assert.equal(searchTiered(index, 'svi/181').hits[0].entry.label, 'Arven');
});

test('tournaments match on their name', () => {
  const { hits } = searchTiered(index, 'milwaukee');
  assert.equal(hits[0].entry.kind, 'tournament');
  assert.equal(hits[0].tier, 2);
});

test('the online meta opens the unscoped home page', () => {
  const [online] = buildSearchIndex({ tournaments: ['Online - Last 14 Days'] });
  assert.equal(online.href, '/');
  assert.equal(online.sublabel, '');
});

test('the loader requests nothing until asked, and the players index only once', async () => {
  const calls: string[] = [];
  const loader = createSearchLoader({
    cards: async scope => {
      calls.push(`cards:${scope}`);
      return [];
    },
    archetypes: async scope => {
      calls.push(`archetypes:${scope}`);
      return [];
    },
    players: async () => {
      calls.push('players');
      return [];
    },
    tournaments: async () => {
      calls.push('tournaments');
      return [];
    },
    archive: async () => {
      calls.push('archive');
      return null;
    }
  });
  assert.deepEqual(calls, []);
  await Promise.all([loader.players(), loader.players(), loader.cards('A'), loader.cards('A'), loader.cards('B')]);
  await loader.tournaments();
  await loader.archetypes('A');
  await Promise.all([loader.archive(), loader.archive()]);
  assert.deepEqual(calls, ['players', 'cards:A', 'cards:B', 'tournaments', 'archetypes:A', 'archive']);
});

test('a failed load is retried on the next call', async () => {
  let calls = 0;
  const loader = createSearchLoader({
    cards: async () => [],
    archetypes: async () => [],
    tournaments: async () => [],
    archive: async () => null,
    players: async () => {
      calls++;
      if (calls === 1) {
        throw new Error('offline');
      }
      return [];
    }
  });
  await assert.rejects(loader.players());
  await Promise.resolve();
  assert.deepEqual(await loader.players(), []);
  assert.equal(calls, 2);
});

const payload: ArchivePayload = {
  schemaVersion: 1,
  events: ['2025-11-01, Regional Championship Brisbane', '2026-04-04, Regional Championship Querétaro'],
  cards: [
    { name: 'Gardevoir ex', set: 'SVI', number: '086', open: 0, pct: 17.07, last: 1 },
    { name: 'Dragapult ex', set: 'TWM', number: '130', open: 0, pct: 40, last: 1 }
  ],
  archetypes: [
    { name: 'gardevoir_jellicent', label: 'Gardevoir Jellicent', open: 0, pct: 8.63, last: 1 },
    // Event reports write slugs in lower case, the online report capitalized.
    { name: 'dragapult', label: 'Dragapult', open: 0, pct: 30, last: 1 }
  ]
};
const archive = { payload, synonyms: EMPTY_DATABASE };

test('only the past cards and archetypes the scope lacks join the results', () => {
  const past = buildSearchIndex({ ...sources, archive }).filter(entry => entry.sublabel.includes('last major'));
  assert.deepEqual(
    past.map(entry => entry.href),
    ['/archetypes/gardevoir_jellicent', '/cards/SVI/086']
  );
  assert.match(past[0].sublabel, /^last major .*2026$/);
  assert.match(past[1].sublabel, /^SVI 086 · last major .*2026$/);
});

test('a past card no major had names the format that plays it', () => {
  const cards = [{ name: 'Luxury Ball', set: 'SF', number: '086', open: 0, pct: 89 }];
  const [entry] = buildSearchIndex({
    archive: { ...archive, payload: { ...payload, events: ['format:eternal'], cards, archetypes: [] } }
  });
  assert.equal(entry.sublabel, 'SF 086 · Eternal');
});

test("a card the scope holds under an older print isn't listed as past", () => {
  const boss = { name: "Boss's Orders", set: 'MEG', number: '114', open: 0, pct: 90, last: 1 };
  const synonyms = { synonyms: { "Boss's Orders::PAL::172": "Boss's Orders::MEG::114" }, canonicals: {} };
  const entries = buildSearchIndex({
    cards: [card("Boss's Orders", 'PAL', '172', 80)],
    archive: { payload: { ...payload, cards: [boss], archetypes: [] }, synonyms }
  });
  assert.deepEqual(
    entries.map(entry => entry.href),
    ['/cards/PAL/172']
  );
});

test('past entries rank below current ones in the same tier', () => {
  const cards = [{ name: 'Dragapult ex', set: 'SSP', number: '999', open: 0, pct: 99, last: 1 }];
  const entries = buildSearchIndex({ ...sources, archive: { ...archive, payload: { ...payload, cards } } });
  assert.deepEqual(
    searchTiered(entries, 'dragapult ex').hits.map(hit => hit.entry.href),
    ['/cards/TWM/130', '/cards/SSP/999']
  );
});

test('a typo in a long enough word still finds the entry, ranked below substring hits', () => {
  assert.deepEqual(labels('gardevior'), ['Gardevoir']);
  assert.equal(searchTiered(index, 'gardevior').hits[0].tier, 5);
  assert.deepEqual(labels('dragaplut ex'), ['Dragapult ex']);
  assert.deepEqual(labels('pokegaer'), ['Pokégear 3.0']);
  // A dropped and a doubled letter.
  assert.deepEqual(labels('gardvoir'), ['Gardevoir']);
  assert.deepEqual(labels('arvenn'), ['Arven']);
});

test('a typo while still typing matches the start of a word', () => {
  assert.deepEqual(
    searchTiered(index, 'dragpu').hits.map(h => [h.entry.label, h.tier]),
    [
      ['Dragapult', 5],
      ['Dragapult Dusknoir', 5],
      ['Dragapult ex', 5]
    ]
  );
});

test('long words allow two edits, short words none', () => {
  const longs = buildSearchIndex({ cards: [card('Fezandipiti ex', 'SFA', '038', 50), card('Iono', 'PAL', '185', 90)] });
  assert.deepEqual(
    searchTiered(longs, 'fezandipity').hits.map(h => h.entry.label),
    ['Fezandipiti ex']
  );
  assert.deepEqual(
    searchTiered(longs, 'fezandepity').hits.map(h => h.entry.label),
    ['Fezandipiti ex']
  );
  assert.deepEqual(searchTiered(longs, 'iona').hits, []);
  assert.deepEqual(searchTiered(longs, 'fezzandepity').hits, []);
});

test('typo matches never outrank a real match for another entry', () => {
  const near = buildSearchIndex({ cards: [card('Pidgeot ex', 'OBF', '164', 10), card('Pidgeotto', 'MEW', '017', 1)] });
  assert.deepEqual(
    searchTiered(near, 'pidgeotto').hits.map(h => [h.entry.label, h.tier]),
    [['Pidgeotto', 1]]
  );
  assert.deepEqual(
    searchTiered(near, 'pidgeot').hits.map(h => [h.entry.label, h.tier]),
    [
      ['Pidgeot ex', 2],
      ['Pidgeotto', 2]
    ]
  );
});

test('spacing and punctuation can be left out', () => {
  const spaced = buildSearchIndex({
    cards: [card('Poké Pad', 'ASC', '198', 80), card("Boss's Orders", 'MEG', '114', 93)],
    archetypes: [archetype('N_s_Zoroark', "N's Zoroark", 3)]
  });
  const found = (query: string) => searchTiered(spaced, query).hits.map(h => h.entry.label);
  assert.deepEqual(found('pokepad'), ['Poké Pad']);
  assert.deepEqual(found('nszoroark'), ["N's Zoroark"]);
  assert.deepEqual(found('bosss orders'), ["Boss's Orders"]);
  assert.deepEqual(found('bosses orders'), ["Boss's Orders"]);
  assert.deepEqual(labels('pokegear3'), ['Pokégear 3.0']);
});

/** The pages and formats a query finds, as [kind, label, href]. */
function found(query: string): string[][] {
  const everything = [...index, ...PAGE_ENTRIES, ...buildSearchIndex({ formats: [{ id: 'rspk', label: 'RS-PK' }] })];
  return searchTiered(everything, query).hits.map(({ entry }) => [entry.kind, entry.label, entry.href]);
}

test('pages are found by name and by the other words people use for them', () => {
  assert.deepEqual(found('tier list')[0], ['page', 'Tier List Maker', '/tools/tier-list']);
  assert.deepEqual(found('trends')[0], ['page', 'Trends', '/trends']);
  assert.deepEqual(found('prize money'), [['page', 'Earnings', '/tools/earnings']]);
  assert.deepEqual(found('tierlist')[0], ['page', 'Tier List Maker', '/tools/tier-list']);
  assert.deepEqual(found('deck list')[0], ['page', 'Archetypes', '/archetypes']);
  // A slip in one of those words too, whose letters the name lacks.
  assert.deepEqual(found('colection')[0]?.[2], '/tools/meta-binder');
  assert.deepEqual(found('social graphics'), []);
});

test('pages match from the start of a word only', () => {
  assert.ok(found('loca').some(([, label]) => label === 'Event Locator'));
  assert.ok(!found('ca').some(([, label]) => label === 'Event Locator'), 'not through "locals" or "Locator"');
  assert.ok(!found('oney').some(([, label]) => label === 'Earnings'), 'not through "money"');
});

test('formats open home in their scope, and Standard opens the online meta', () => {
  assert.deepEqual(found('rs-pk'), [['tournament', 'RS-PK', '/?scope=rspk']]);
  assert.deepEqual(found('rspk'), [['tournament', 'RS-PK', '/?scope=rspk']]);
  assert.deepEqual(found('standard'), [['tournament', 'Standard', '/']]);
  assert.deepEqual(buildSearchIndex({ formats: null }), []);
});
