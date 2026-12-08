import test from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

import { formatReportScope, runFormatMetas } from '../../.github/scripts/lib/formatMeta';
import { parseMajorDecklists } from '../../.github/scripts/lib/limitlessMajors';
import type { OnlineMetaOptions, OnlineMetaStore } from '../../.github/scripts/lib/onlineMeta';
import { FORMAT_SCOPES, type FormatScope, type FormatsIndex } from '../../shared/formats/registry';
import { releaseGroups, windowDays } from '../../shared/formats/window';
import { decodeStandings } from '../../shared/api/limitlessDecoders';
import { fetchRecentOnlineTournaments } from '../../shared/onlineMeta/tournamentFetcher';
import { parseArchetypeTrends } from '../../src/lib/data/archetypeTrends';
import { weeklyChanges } from '../../src/pages/archetypePage/changesModel';

/** A card as Cube Koga's API sends it. */
function cubeCard(id: string, name: string, set: string): Record<string, string> {
  // Cube Koga's field names, which are not camel case.
  return Object.fromEntries([
    ['card_ID', id],
    ['card_Name', name],
    ['set', set]
  ]);
}

const NOW = new Date('2026-10-27T12:00:00Z');
const SYNONYMS = { synonyms: { 'Slowking::SCR::58': 'Slowking::SCR::58' }, canonicals: {} };
const ETERNAL = FORMAT_SCOPES.find(format => format.id === 'eternal') as FormatScope;
const RSPK = FORMAT_SCOPES.find(format => format.id === 'rspk') as FormatScope;

function memoryStore(seed: Record<string, unknown> = {}) {
  const objects = new Map<string, unknown>(Object.entries({ 'assets/card-synonyms.json': SYNONYMS, ...seed }));
  const store: OnlineMetaStore = {
    read: async <T>(key: string) => (objects.get(key) as T | undefined) ?? null,
    async write(key, value) {
      objects.set(key, value);
    },
    list: async prefix => [...objects.keys()].filter(key => key.startsWith(prefix)),
    async remove(keys) {
      for (const key of keys) {
        objects.delete(key);
      }
      return keys.length;
    }
  };
  return { store, objects };
}

const SLOWKING_LIST = { pokemon: [{ name: 'Slowking', count: 3, set: 'SCR', number: '58' }] };

const player = (
  placing: number,
  deck: { id: string; name: string; icons: string[] },
  decklist: Record<string, unknown> = SLOWKING_LIST
) => ({
  placing,
  name: `Player ${placing}`,
  player: `p${placing}`,
  deck,
  decklist
});

/** A Limitless stand-in serving one event of `size` players, recording every query it gets. */
function limitless({
  failFormat,
  size = 3,
  decklist
}: { failFormat?: string; size?: number; decklist?: Record<string, unknown> } = {}) {
  const queries: Array<Record<string, unknown>> = [];
  const fetchJson: OnlineMetaOptions['fetchJson'] = async (path, options) => {
    if (path === '/tournaments') {
      const query = { ...(options?.searchParams as Record<string, unknown>) };
      queries.push(query);
      if (query.format === failFormat) {
        throw new Error('Limitless is down');
      }
      return query.page === 1
        ? [
            {
              id: `t-${String(query.format)}`,
              name: 'Eternal Tournament #40',
              date: '2026-10-20T17:00:00.000Z',
              players: size
            }
          ]
        : [];
    }
    if (path === '/games/PTCG/decks') {
      return [];
    }
    if (path.endsWith('/details')) {
      return {
        decklists: true,
        isOnline: true,
        format: String(path.split('/')[2]).slice(2),
        organizer: { name: 'JustInBasil', id: 90 }
      };
    }
    if (path.endsWith('/pairings')) {
      return [];
    }
    const slowking = { id: 'slowking-scr', name: 'Slowking', icons: ['slowking'] };
    const other = { id: 'other', name: 'Other', icons: ['substitute'] };
    return Array.from({ length: size }, (_, index) => player(index + 1, index < 2 ? slowking : other, decklist));
  };
  return { fetchJson, queries };
}

function runOptions(store: OnlineMetaStore, fetchJson: OnlineMetaOptions['fetchJson'], formats: FormatScope[]) {
  return {
    store,
    fetchJson,
    limitlessApiKey: 'test-key',
    now: NOW,
    reportsPrefix: 'reports',
    formats,
    log: () => undefined,
    warn: () => undefined,
    fetchBanlistJson: async () => [cubeCard('dp6-28', 'Forretress', 'Legends Awakened')]
  };
}

test('a days window is its length; an all-time window counts back to its start', () => {
  assert.equal(windowDays({ kind: 'days', days: 60 }, NOW), 60);
  assert.equal(windowDays({ kind: 'all', since: '2026-10-01' }, NOW), 26);
});

test('a range window runs to the day before its end, whatever the clock', () => {
  assert.equal(windowDays({ kind: 'range', start: '2023-11-03', end: '2024-03-22' }, NOW), 140);
  const scope = formatReportScope(EFG, NOW);
  assert.equal(scope.windowEnd?.toISOString(), '2024-03-22T00:00:00.000Z');
  assert.deepEqual(scope.fetch.query, { format: 'STANDARD' });
});

test('a sets window opens at the release of the oldest of the newest release groups', () => {
  const groups = releaseGroups('2026-10-27');
  // 30th Celebration, Pitch Black, Chaos Rising, Perfect Order: legality minus two weeks.
  assert.deepEqual(groups.slice(0, 4), [
    '2026-09-11T00:00:00.000Z',
    '2026-07-17T00:00:00.000Z',
    '2026-05-22T00:00:00.000Z',
    '2026-03-27T00:00:00.000Z'
  ]);
  assert.equal(windowDays({ kind: 'sets', count: 4 }, NOW), 214);
});

test('promo and energy sets and same-day sets never open a release group of their own', () => {
  const groups = releaseGroups('2025-11-01');
  // Mega Evolution, its energy and promos share one date; Black Bolt and White Flare share another.
  assert.equal(groups.filter(date => date === '2025-09-26T00:00:00.000Z').length, 1);
  assert.equal(groups.filter(date => date === '2025-07-18T00:00:00.000Z').length, 1);
});

test('a format scope asks Limitless for its format and organizer and filters by name', () => {
  const scope = formatReportScope(ETERNAL, NOW);
  assert.equal(scope.folder, 'Formats/eternal');
  assert.deepEqual(scope.fetch, {
    formats: ['CUSTOM'],
    query: { format: 'CUSTOM', organizerId: 90 },
    nameIncludes: 'Eternal'
  });
  assert.equal(scope.minFieldPlayers, 0);
  assert.equal(scope.windowDays, 365);
});

test('formats are listed City Leagues first, and only City Leagues names its window', () => {
  assert.deepEqual(
    FORMAT_SCOPES.map(format => format.id),
    ['city-leagues', 'expanded', 'eternal', 'glc', 'rspk', 'worlds-2010', 'efg']
  );
  assert.deepEqual(
    FORMAT_SCOPES.filter(format => format.windowLabel).map(format => [format.id, format.windowLabel]),
    [['city-leagues', 'last 14 days']]
  );
});

test('GLC archetypes are types, drawn with the type icons the site serves', () => {
  const glc = FORMAT_SCOPES.find(format => format.id === 'glc') as FormatScope;
  const scope = formatReportScope(glc, NOW);
  assert.deepEqual(scope.fetch, { formats: ['GLC'], query: { format: 'GLC' } });
  assert.equal(scope.windowDays, 60);
  const icons = scope.icons ?? {};
  assert.deepEqual(icons.Fire, ['type-fire']);
  assert.equal(Object.keys(icons).length, 11);
  for (const [type, [slug]] of Object.entries(icons)) {
    const file = new URL(`../../static/img/type-icons/${slug.replace(/^type-/, '')}.svg`, import.meta.url);
    assert.ok(existsSync(file), `${type} has no icon at ${file.pathname}`);
  }
});

test('Worlds 2010 reads a year of the 2010 format', () => {
  const worlds = FORMAT_SCOPES.find(format => format.id === 'worlds-2010') as FormatScope;
  const scope = formatReportScope(worlds, NOW);
  assert.deepEqual(scope.fetch, { formats: ['2010'], query: { format: '2010' } });
  assert.equal(scope.windowDays, 365);
});

test('the fetcher sends extra query parameters and drops events outside the name and format', async () => {
  const seen: Array<Record<string, unknown>> = [];
  const fetchJson: OnlineMetaOptions['fetchJson'] = async (path, options) => {
    if (path === '/tournaments') {
      seen.push({ ...(options?.searchParams as Record<string, unknown>) });
      return [
        { id: 'a', name: 'Eternal Tournament #1', date: '2026-10-20T17:00:00.000Z', players: 4 },
        { id: 'b', name: 'Gym Leader Challenge', date: '2026-10-19T17:00:00.000Z', players: 4 },
        { id: 'c', name: 'eternal labs', date: '2026-10-18T17:00:00.000Z', players: 4 },
        { id: 'd', name: 'Old Eternal', date: '2025-01-01T17:00:00.000Z', players: 4 }
      ];
    }
    return { decklists: true, isOnline: true, format: path.includes('/c/') ? 'STANDARD' : 'CUSTOM' };
  };
  const found = await fetchRecentOnlineTournaments(undefined, new Date('2026-10-01T00:00:00Z'), {
    fetchJson,
    formats: ['CUSTOM'],
    query: { format: 'CUSTOM', organizerId: 90 },
    nameIncludes: 'eternal'
  });
  assert.deepEqual(
    found.map(entry => entry.id),
    ['a']
  );
  assert.deepEqual(seen[0], { format: 'CUSTOM', organizerId: 90, game: 'PTCG', limit: 100, page: 1 });
});

test('standings keep the sprites Limitless assigns an archetype', () => {
  const { rows } = decodeStandings([player(1, { id: 'bombtar', name: 'Bombtar', icons: ['typhlosion', 'tyranitar'] })]);
  assert.deepEqual(rows[0].deck, { id: 'bombtar', name: 'Bombtar', icons: ['typhlosion', 'tyranitar'] });
});

test('every format publishes its own folder and the index lists it', async () => {
  const bucket = memoryStore();
  const { fetchJson } = limitless({ size: 4 });
  const index = await runFormatMetas(runOptions(bucket.store, fetchJson, [ETERNAL, RSPK]));

  assert.deepEqual(
    index.formats.map(entry => [entry.id, entry.label, entry.window, entry.events]),
    [
      ['eternal', 'Eternal', undefined, 1],
      ['rspk', 'RS-PK', undefined, 1]
    ]
  );
  assert.deepEqual(bucket.objects.get('reports/Formats/index.json'), index);
  assert.ok(bucket.objects.has('reports/Formats/eternal/master.json'));
  assert.ok(bucket.objects.has('reports/Formats/rspk/meta.json'));
  assert.ok(!bucket.objects.has('reports/Online - Last 14 Days/meta.json'));
});

test('Eternal counts a three-player event and its archetypes carry Limitless sprites', async () => {
  const bucket = memoryStore();
  const { fetchJson } = limitless();
  await runFormatMetas(runOptions(bucket.store, fetchJson, [ETERNAL]));

  const meta = bucket.objects.get('reports/Formats/eternal/meta.json') as Record<string, unknown>;
  assert.equal(meta.deckTotal, 3);
  assert.equal(meta.name, 'Eternal');
  // Formats other than City Leagues keep the 0.5% floor.
  assert.equal(meta.archetypeMinPercent, 0.5);
  assert.equal(meta.archetypeMax, undefined);
  const archetypes = bucket.objects.get('reports/Formats/eternal/archetypes/index.json') as Array<{
    label: string;
    icons?: string[];
  }>;
  assert.deepEqual(archetypes.find(entry => entry.label === 'Slowking')?.icons, ['slowking']);
});

test('a failed format keeps its previous index entry and is named as failed', async () => {
  const previous: FormatsIndex = {
    generatedAt: '2026-10-26T12:00:00.000Z',
    formats: [
      {
        id: 'rspk',
        label: 'RS-PK',
        window: 'last 60 days',
        events: 9,
        decks: 90,
        windowStart: '2026-08-27T00:00:00.000Z',
        windowEnd: '2026-10-26T00:00:00.000Z'
      }
    ]
  };
  const bucket = memoryStore({ 'reports/Formats/index.json': previous });
  const { fetchJson } = limitless({ failFormat: 'EX' });
  const index = await runFormatMetas(runOptions(bucket.store, fetchJson, [ETERNAL, RSPK]));

  assert.deepEqual(
    index.formats.map(entry => entry.id),
    ['eternal', 'rspk']
  );
  assert.equal(index.formats[1], previous.formats[0]);
  assert.equal(index.failed?.[0].id, 'rspk');
  assert.match(index.failed?.[0].message ?? '', /Limitless is down/);
});

test('Eternal names a deck by its hand-kept rules, with their sprites and card art', async () => {
  const bucket = memoryStore();
  const blastoise = {
    placing: 1,
    name: 'Player 1',
    player: 'p1',
    deck: { id: 'other', name: 'Other', icons: ['substitute'] },
    decklist: {
      pokemon: [
        { name: 'Blastoise', count: 2, set: 'PLB', number: '16' },
        { name: 'Chien-Pao ex', count: 3, set: 'PAL', number: '61' }
      ]
    }
  };
  const fetchJson: OnlineMetaOptions['fetchJson'] = async (path, options) => {
    if (path === '/tournaments') {
      const { page } = options?.searchParams as Record<string, unknown>;
      return page === 1
        ? [{ id: 't1', name: 'Eternal Tournament #41', date: '2026-10-20T17:00:00.000Z', players: 1 }]
        : [];
    }
    if (path.endsWith('/details')) {
      return { decklists: true, isOnline: true, format: 'CUSTOM' };
    }
    return path.endsWith('/standings') ? [blastoise] : [];
  };
  await runFormatMetas(runOptions(bucket.store, fetchJson, [ETERNAL]));

  const archetypes = bucket.objects.get('reports/Formats/eternal/archetypes/index.json') as Array<{
    name: string;
    label: string;
    icons?: string[];
    thumbnails: string[];
  }>;
  assert.equal(archetypes.length, 1);
  assert.equal(archetypes[0].label, 'Blastoise Chien-Pao');
  assert.deepEqual(archetypes[0].icons, ['blastoise', 'chien-pao']);
  assert.deepEqual(archetypes[0].thumbnails, ['PLB/16', 'PAL/61']);
});

test('Eternal publishes its ban list beside the report, and the next run keeps it', async () => {
  const bucket = memoryStore();
  const { fetchJson } = limitless();
  await runFormatMetas(runOptions(bucket.store, fetchJson, [ETERNAL]));
  const banlist = bucket.objects.get('reports/Formats/eternal/banlist.json') as { prints: unknown[]; source: string };
  assert.deepEqual(banlist.prints, [{ name: 'Forretress', set: 'LA', number: '28' }]);
  assert.match(banlist.source, /cubekoga\.net/);

  // A failed read keeps yesterday's list, and the report sweep spares it.
  await runFormatMetas({
    ...runOptions(bucket.store, fetchJson, [ETERNAL]),
    fetchBanlistJson: async () => {
      throw new Error('Cube Koga is down');
    }
  });
  assert.deepEqual(bucket.objects.get('reports/Formats/eternal/banlist.json'), banlist);
});

test('a format without a ban list never asks for one', async () => {
  const bucket = memoryStore();
  const { fetchJson } = limitless({ size: 4 });
  let asked = false;
  await runFormatMetas({
    ...runOptions(bucket.store, fetchJson, [RSPK]),
    fetchBanlistJson: async () => {
      asked = true;
      return [];
    }
  });
  assert.equal(asked, false);
  assert.ok(!bucket.objects.has('reports/Formats/rspk/banlist.json'));
});

test('a format names cards by its own prints and marks the payloads that carry them', async () => {
  const rareCandy = {
    synonyms: { 'Rare Candy::SS::088': 'Rare Candy::MEG::125', 'Rare Candy::EM::083': 'Rare Candy::MEG::125' },
    canonicals: { 'Rare Candy': 'Rare Candy::MEG::125' },
    prints: { 'Rare Candy::MEG::125': 0.21, 'Rare Candy::SS::088': 8.16, 'Rare Candy::EM::083': 7.3 }
  };
  // RS-PK players often list the modern print; the report still shows ex Sandstorm's.
  const decklist = {
    pokemon: SLOWKING_LIST.pokemon,
    trainer: [{ name: 'Rare Candy', count: 4, set: 'MEG', number: '125' }]
  };
  const standardRspk: FormatScope = { ...RSPK, id: 'rspk-standard', canon: undefined };
  const bucket = memoryStore({ 'assets/card-synonyms.json': rareCandy });
  const { fetchJson } = limitless({ size: 4, decklist });
  await runFormatMetas(runOptions(bucket.store, fetchJson, [RSPK, standardRspk]));

  const read = (key: string) => bucket.objects.get(key) as { canonicalizedAt?: string; items?: Array<{ uid: string }> };
  const master = read('reports/Formats/rspk/master.json');
  assert.equal(master.canonicalizedAt, '2026-10-27');
  assert.ok(master.items?.some(item => item.uid === 'Rare Candy::SS::088'));
  assert.equal(read('reports/Formats/rspk/archetypes/Slowking/cards.json').canonicalizedAt, '2026-10-27');
  const usage = bucket.objects.get('reports/Formats/rspk/cardUsage.json') as {
    canonicalizedAt?: string;
    usage: Record<string, unknown>;
  };
  assert.equal(usage.canonicalizedAt, '2026-10-27');
  assert.ok('Rare Candy::SS::088' in usage.usage);

  // Without a policy the format keeps the Standard canonical and no marker.
  const standard = read('reports/Formats/rspk-standard/master.json');
  assert.equal(standard.canonicalizedAt, undefined);
  assert.ok(standard.items?.some(item => item.uid === 'Rare Candy::MEG::125'));
});

test("a format's trends name cards by its own prints, as its card reports do", async () => {
  const rareCandy = {
    synonyms: { 'Rare Candy::SS::088': 'Rare Candy::MEG::125' },
    canonicals: { 'Rare Candy': 'Rare Candy::MEG::125' },
    prints: { 'Rare Candy::MEG::125': 0.21, 'Rare Candy::SS::088': 8.16 }
  };
  // Twenty Slowking lists a week; this week's all add Rare Candy, listed as the modern print.
  const withCandy = { ...SLOWKING_LIST, trainer: [{ name: 'Rare Candy', count: 4, set: 'MEG', number: '125' }] };
  const events = [
    { id: 't-EX', date: '2026-10-15T17:00:00.000Z', decklist: SLOWKING_LIST },
    { id: 'u-EX', date: '2026-10-22T17:00:00.000Z', decklist: withCandy }
  ];
  const slowking = { id: 'slowking-scr', name: 'Slowking', icons: ['slowking'] };
  const fetchJson: OnlineMetaOptions['fetchJson'] = async (path, options) => {
    if (path === '/tournaments') {
      const query = options?.searchParams as Record<string, unknown>;
      return query.page === 1 && query.format === 'EX'
        ? events.map(({ id, date }) => ({ id, name: 'RS-PK Tournament', date, players: 20 }))
        : [];
    }
    if (path === '/games/PTCG/decks' || path.endsWith('/pairings')) {
      return [];
    }
    if (path.endsWith('/details')) {
      return { decklists: true, isOnline: true, format: 'EX', organizer: { name: 'JustInBasil', id: 90 } };
    }
    const event = events.find(({ id }) => path.includes(id))!;
    return Array.from({ length: 20 }, (_, index) => player(index + 1, slowking, event.decklist));
  };
  const bucket = memoryStore({ 'assets/card-synonyms.json': rareCandy });
  await runFormatMetas(runOptions(bucket.store, fetchJson, [RSPK]));

  const folder = 'reports/Formats/rspk/archetypes/Slowking';
  const cards = bucket.objects.get(`${folder}/cards.json`) as { items: Array<{ uid: string }> };
  assert.ok(cards.items.some(item => item.uid === 'Rare Candy::SS::088'));
  const trends = parseArchetypeTrends(bucket.objects.get(`${folder}/trends.json`))!;
  const candy = weeklyChanges(trends, []).rows.find(row => row.name === 'Rare Candy');
  assert.deepEqual([candy?.set, candy?.number, candy?.delta], ['SS', '088', 100]);
});

const EFG = FORMAT_SCOPES.find(format => format.id === 'efg') as FormatScope;

/** Limitless Play in the EFG era: one event before rotation, one after, counting every request. */
function efgLimitless({ failStandings = '' } = {}) {
  const requests: string[] = [];
  const charizard = { pokemon: [{ name: 'Charizard ex', count: 3, set: 'OBF', number: '125' }] };
  const walkingWake = { pokemon: [{ name: 'Walking Wake ex', count: 3, set: 'TEF', number: '50' }] };
  const events = [
    { id: 'late-night', name: 'Late Night 170', date: '2024-02-20T23:00:00.000Z', decklist: charizard },
    { id: 'ditto-forces', name: 'Ditto Forces #1', date: '2024-03-21T22:30:00.000Z', decklist: walkingWake }
  ];
  const fetchJson: OnlineMetaOptions['fetchJson'] = async (path, options) => {
    requests.push(path);
    if (path === '/tournaments') {
      const query = options?.searchParams as Record<string, unknown>;
      return query.page === 1 ? events.map(({ id, name, date }) => ({ id, name, date, players: 8 })) : [];
    }
    if (path === '/games/PTCG/decks' || path.endsWith('/pairings')) {
      return [];
    }
    if (path.endsWith('/details')) {
      return { decklists: true, isOnline: true, format: 'STANDARD', organizer: { name: 'Organizer', id: 1 } };
    }
    if (failStandings && path.includes(failStandings)) {
      throw new Error('Limitless is down');
    }
    const event = events.find(({ id }) => path.includes(id))!;
    const deck = { id: 'charizard', name: 'Charizard', icons: ['charizard'] };
    return Array.from({ length: 8 }, (_, index) => player(index + 1, deck, event.decklist));
  };
  return { fetchJson, requests };
}

test('EFG leaves out post-rotation events, adds its Regionals, and is built only once', async () => {
  const page = readFileSync(new URL('../fixtures/limitless-majors/decklists-393.html', import.meta.url), 'utf8');
  const pages: string[] = [];
  const fetchPageText = async (url: string) => {
    pages.push(url);
    return page;
  };
  const bucket = memoryStore();
  const first = efgLimitless();
  const index = await runFormatMetas({ ...runOptions(bucket.store, first.fetchJson, [EFG]), fetchPageText });

  const meta = bucket.objects.get('reports/Formats/efg/meta.json') as {
    windowStart: string;
    windowEnd: string;
    deckTotal: number;
    tournaments: Array<{ id: string; players: number }>;
  };
  // Every Regional is served the San Antonio page: two lists from a field of 1,985.
  assert.deepEqual(meta.tournaments[0], { ...meta.tournaments[0], id: 'late-night', players: 8 });
  assert.deepEqual(meta.tournaments[1], { ...meta.tournaments[1], id: 'limitless-391', players: 1985 });
  assert.equal(meta.tournaments.length, 14);
  assert.equal(meta.deckTotal, 8 + 13 * 2);
  assert.deepEqual([meta.windowStart, meta.windowEnd], ['2023-11-03T00:00:00.000Z', '2024-03-22T00:00:00.000Z']);
  assert.equal(pages.length, 13);
  assert.equal(pages[0], 'https://limitlesstcg.com/tournaments/391/decklists');
  assert.ok(index.formats[0].fingerprint);

  const second = efgLimitless();
  const again = await runFormatMetas({ ...runOptions(bucket.store, second.fetchJson, [EFG]), fetchPageText });
  assert.deepEqual(second.requests, []);
  assert.equal(pages.length, 13);
  assert.deepEqual(again.formats, index.formats);
});

test('a parsed Regional keeps each list with its finish, player and archetype', () => {
  const page = readFileSync(new URL('../fixtures/limitless-majors/decklists-393.html', import.meta.url), 'utf8');
  const event = parseMajorDecklists(page, 393);
  assert.deepEqual(
    [event.id, event.name, event.date, event.players],
    ['limitless-393', 'Regional San Antonio, TX', '2023-12-16', 1985]
  );
  assert.deepEqual(
    event.lists.map(list => [list.placement, list.player, list.archetype]),
    [
      [1, 'Azul Garcia Griego', 'Charizard Pidgeot'],
      [2, 'Grant Hays', 'Giratina LZ Box']
    ]
  );
  for (const list of event.lists) {
    assert.equal(
      list.list.cards.reduce((total, card) => total + card.count, 0),
      60
    );
  }
});

test('EFG built while Limitless failed is published but built again next run', async () => {
  const fixture = readFileSync(new URL('../fixtures/limitless-majors/decklists-393.html', import.meta.url), 'utf8');
  const fetchPageText = async () => fixture;
  const bucket = memoryStore();
  const flaky = efgLimitless({ failStandings: 'ditto-forces' });
  const index = await runFormatMetas({ ...runOptions(bucket.store, flaky.fetchJson, [EFG]), fetchPageText });
  assert.equal(index.formats[0].fingerprint, undefined);

  const healthy = efgLimitless();
  const again = await runFormatMetas({ ...runOptions(bucket.store, healthy.fetchJson, [EFG]), fetchPageText });
  assert.ok(healthy.requests.length > 0);
  assert.ok(again.formats[0].fingerprint);
});

test('a Regional page with an unreadable list is refused, and a field may carry a comma', () => {
  const page = readFileSync(new URL('../fixtures/limitless-majors/decklists-393.html', import.meta.url), 'utf8');
  assert.equal(parseMajorDecklists(page.replace('1985', '1,985'), 393).players, 1985);
  assert.throws(() => parseMajorDecklists(page.replace('1st Azul', 'Azul'), 393), /Unreadable list/);
});
