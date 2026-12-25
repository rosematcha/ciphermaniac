import test from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { promisify } from 'node:util';

import { formatReportScope, runFormatMetas } from '../../.github/scripts/lib/formatMeta';
import { parseMajorDecklists } from '../../.github/scripts/lib/limitlessMajors';
import type { OnlineMetaOptions, OnlineMetaStore } from '../../.github/scripts/lib/onlineMeta';
import { FORMAT_SCOPES, type FormatScope, type FormatsIndex } from '../../shared/formats/registry';
import { releaseGroups, windowDays } from '../../shared/formats/window';
import { decodeStandings } from '../../shared/api/limitlessDecoders';
import { fetchRecentOnlineTournaments } from '../../shared/onlineMeta/tournamentFetcher';
import { parseArchetypeTrends } from '../../src/lib/data/archetypeTrends';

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

test('sets that turn legal on the same day make one release group', () => {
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
    ['city-leagues', 'expanded', 'glc', 'eternal', 'svi-asc', 'efg', 'sum-lot', 'worlds-2010', 'rspk']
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
  const candy = trends.cards.find(card => card.name === 'Rare Candy');
  assert.deepEqual([candy?.set, candy?.number], ['SS', '088']);
});

/** A Regional's page as the parser reads it: two lists of 60, without the fixture's 30 KB of markup. */
const SMALL_PAGE = `<div class="infobox-line">16th December 2023 1985 Players</div>${[1, 2]
  .map(
    place => `<div class="tournament-decklist"><div class="decklist-toggle">${place}th Player ${place}</div>
      <div class="decklist" data-title="Charizard Pidgeot"><div data-text-decklist><div class="decklist-column">
      <div class="decklist-column-heading">Pokémon (60)</div><div class="decklist-card" data-set="MEW" data-number="4">
      <span class="card-count">60</span><span class="card-name">Charmander</span></div></div></div></div></div>`
  )
  .join('')}`;

const EFG = FORMAT_SCOPES.find(format => format.id === 'efg') as FormatScope;

const CHARIZARD = { id: 'charizard', name: 'Charizard', icons: ['charizard'] };

/** Limitless Play in the EFG era: one event before rotation, one after, counting every request. */
function efgLimitless({ failStandings = '', answers = {} as Record<string, unknown> } = {}) {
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
    if (path in answers) {
      return answers[path];
    }
    if (path === '/games/PTCG/decks') {
      return [];
    }
    if (path.endsWith('/pairings')) {
      return [{ round: 1, player1: 'p1', player2: 'p2', winner: 'p1' }];
    }
    if (path.endsWith('/details')) {
      return { decklists: true, isOnline: true, format: 'STANDARD', organizer: { name: 'Organizer', id: 1 } };
    }
    if (failStandings && path.includes(failStandings)) {
      throw new Error('Limitless is down');
    }
    const event = events.find(({ id }) => path.includes(id))!;
    return Array.from({ length: 8 }, (_, index) => player(index + 1, CHARIZARD, event.decklist));
  };
  return { fetchJson, requests };
}

/** Card data that knows every card of the fixture's lists, and the Pokémon the fake events play. */
function eraStore(seed: Record<string, unknown> = {}) {
  const page = readFileSync(new URL('../fixtures/limitless-majors/decklists-393.html', import.meta.url), 'utf8');
  const listed = parseMajorDecklists(page, 393).lists.flatMap(({ list }) => list.cards);
  const keys = [...listed.map(({ set, number }) => `${set}::${number.padStart(3, '0')}`), 'OBF::125', 'TWM::130'];
  const types = Object.fromEntries(keys.map(key => [key, { cardType: 'pokemon', stage: 'Basic' }]));
  return memoryStore({ 'assets/data/card-types.json': types, ...seed });
}

test('EFG leaves out post-rotation events, adds its Regionals, and is built only once', async () => {
  const page = readFileSync(new URL('../fixtures/limitless-majors/decklists-393.html', import.meta.url), 'utf8');
  const pages: string[] = [];
  const fetchPageText = async (url: string) => {
    pages.push(url);
    return page;
  };
  const bucket = eraStore();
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
  const fixture = SMALL_PAGE;
  const fetchPageText = async () => fixture;
  const bucket = eraStore();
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

const card = (name: string, set: string, number: string) => ({ name, count: 3, set, number });

test('SVI-ASC joins its retro events by id, and only a card with no legal print is off format', async () => {
  const dragapult = card('Dragapult ex', 'TWM', '130');
  // Poke Pad is in Ascended Heroes; its Perfect Order reprint is the same card. Rosa's Encouragement is new there.
  const legal = { pokemon: [dragapult], trainer: [card('Poke Pad', 'POR', '081')] };
  const rotated = { pokemon: [dragapult], trainer: [card("Rosa's Encouragement", 'POR', '084')] };
  const seville = '6ae1358022fd412b92a4e52b';
  const showdown = '6b0894bce0b5cca158bbe1c3';
  const events = [
    { id: 'reprint', date: '2026-03-20T18:00:00.000Z', lists: [legal, legal, legal, legal] },
    { id: 'post-rotation', date: '2026-03-25T18:00:00.000Z', lists: [legal, legal, legal, rotated] },
    // Listed as well as picked: a hand-picked event may fall in the window.
    { id: seville, date: '2026-03-24T19:00:00.000Z', lists: [...Array.from({ length: 7 }, () => legal), rotated] },
    { id: showdown, date: '2026-11-27T03:00:00.000Z', lists: [legal, legal, legal, legal] }
  ];
  const fetchJson: OnlineMetaOptions['fetchJson'] = async (path, options) => {
    if (path === '/tournaments') {
      const query = options?.searchParams as Record<string, unknown>;
      return query.page === 1 ? events.slice(0, 3).map(({ id, date }) => ({ id, name: id, date, players: 4 })) : [];
    }
    if (path === `/tournaments/${seville}/pairings`) {
      // p8 played the rotated list.
      return ['p2', 'p8'].map(player2 => ({ round: 1, player1: 'p1', player2, winner: 'p1' }));
    }
    const event = events.find(({ id }) => path.includes(id));
    if (!event || path.endsWith('/pairings')) {
      return [];
    }
    if (path.endsWith('/details')) {
      const { id, date } = event;
      const format = id === seville ? 'RMGP' : id === showdown ? 'CUSTOM' : 'STANDARD';
      return { id, name: id, date, players: 4, decklists: true, isOnline: true, format };
    }
    const deck = { id: 'dragapult', name: 'Dragapult', icons: ['dragapult'] };
    return event.lists.map((decklist, index) => player(index + 1, deck, decklist));
  };
  const page = readFileSync(new URL('../fixtures/limitless-majors/decklists-393.html', import.meta.url), 'utf8');
  const synonyms = { synonyms: { 'Poke Pad::POR::081': 'Poke Pad::ASC::198' }, canonicals: {} };
  const bucket = eraStore({ 'assets/card-synonyms.json': synonyms });
  const sviAsc = FORMAT_SCOPES.filter(format => format.id === 'svi-asc');
  const index = await runFormatMetas({
    ...runOptions(bucket.store, fetchJson, sviAsc),
    fetchPageText: async () => page
  });

  const meta = bucket.objects.get('reports/Formats/svi-asc/meta.json') as {
    deckTotal: number;
    tournaments: Array<{ id: string }>;
  };
  const played = meta.tournaments.map(event => event.id).filter(id => !id.startsWith('limitless-'));
  assert.deepEqual(played, [showdown, seville, 'reprint']);
  // Four lists, four, Seville's seven legal ones, and two from each of seven majors.
  assert.equal(meta.deckTotal, 4 + 4 + 7 + 7 * 2);
  // Both sides of p1's win over p2, and nothing of the win over p8.
  const { rounds } = bucket.objects.get('reports/Formats/svi-asc/archetypes/Dragapult/rounds.json') as {
    rounds: number[][];
  };
  assert.deepEqual(rounds.map(([, , result]) => result).sort(), [0, 1]);
  assert.ok(index.formats[0].fingerprint);
});

test('a major skips one list short of 60 cards, and refuses a page with more', () => {
  const page = readFileSync(new URL('../fixtures/limitless-majors/decklists-393.html', import.meta.url), 'utf8');
  const [before, first, second] = page.split('<div class="tournament-decklist">');
  const short = (list: string) => list.replace('card-count">4<', 'card-count">3<');
  const join = (...lists: string[]) => [before, ...lists].join('<div class="tournament-decklist">');

  const event = parseMajorDecklists(join(short(first), second), 393);
  assert.deepEqual(
    event.lists.map(list => list.player),
    ['Grant Hays']
  );
  assert.throws(() => parseMajorDecklists(join(short(first), short(second)), 393), /2 lists without 60 cards/);
});

test('a major names Prism Star cards as Limitless Play does', () => {
  const page = readFileSync(new URL('../fixtures/limitless-majors/decklists-393.html', import.meta.url), 'utf8');
  const glyph = '<span style="font-family:ptcg-font" data-tooltip="Prism Star">♢</span>';
  const event = parseMajorDecklists(page.replace(/(card-name">)[^<]*/, `$1Ditto ${glyph}`), 393);
  assert.equal(event.lists[0].list.cards[0].name, 'Ditto Prism Star');
});

test('EFG built from an answer short of anything is built again next run', async () => {
  const page = SMALL_PAGE;
  const fetchPageText = async () => page;
  const event = '/tournaments/late-night';
  const rows = (await efgLimitless().fetchJson(`${event}/standings`)) as object[];
  const badAnswers = [
    { [`${event}/details`]: { error: 'busy' } },
    { [`${event}/standings`]: { error: 'busy' } },
    { [`${event}/standings`]: [] },
    { [`${event}/standings`]: [...rows.slice(1), { error: 'busy' }] },
    { [`${event}/standings`]: [...rows.slice(1), player(8, CHARIZARD, { pokemon: { error: 'busy' } })] },
    { [`${event}/pairings`]: { error: 'busy' } },
    { [`${event}/pairings`]: [] },
    { [`${event}/pairings`]: [{ round: 1, player1: 'p1', player2: 'p2', winner: 'p1' }, { error: 'busy' }] },
    { [`${event}/pairings`]: [{ round: 1, player1: 'p1', player2: 'p2' }] }
  ];
  for (const answers of badAnswers) {
    const bucket = eraStore();
    const { fetchJson } = efgLimitless({ answers });
    const index = await runFormatMetas({ ...runOptions(bucket.store, fetchJson, [EFG]), fetchPageText });
    assert.equal(index.formats[0].fingerprint, undefined, JSON.stringify(answers));

    const healthy = efgLimitless();
    const again = await runFormatMetas({ ...runOptions(bucket.store, healthy.fetchJson, [EFG]), fetchPageText });
    assert.ok(again.formats[0].fingerprint);
    assert.equal(again.formats[0].decks, 8 + 13 * 2);
  }
});

test('EFG rebuilt without one event keeps the complete report it has', async () => {
  const page = SMALL_PAGE;
  const fetchPageText = async () => page;
  const bucket = eraStore();
  const options = (answers = {}) => runOptions(bucket.store, efgLimitless({ answers }).fetchJson, [EFG]);
  const built = await runFormatMetas({ ...options(), fetchPageText });
  const report = () => [...bucket.objects].filter(([key]) => key.startsWith('reports/Formats/efg/'));
  const complete = report();
  // Different icons are a different definition, which rebuilds the era.
  const changed = { fetchPageText, icons: { efg: { Charizard: ['pidgeot'] } } };
  const cut = await runFormatMetas({ ...options({ '/tournaments/late-night/pairings': [] }), ...changed });
  assert.match(cut.failed?.[0].message ?? '', /1 event/);
  assert.deepEqual(cut.formats, built.formats);
  assert.deepEqual(report(), complete);
  const again = await runFormatMetas({ ...options(), ...changed });
  assert.notEqual(again.formats[0].fingerprint, built.formats[0].fingerprint);
});

test('an event list cut short refuses the era rather than build it without the rest', async () => {
  const { store } = eraStore();
  const { fetchJson } = efgLimitless();
  const late = { id: 'late', name: 'Late', date: '2024-06-01T00:00:00.000Z', players: 8 };
  const index = await runFormatMetas({
    ...runOptions(
      store,
      async (path, options) => {
        const page = (options?.searchParams as { page?: number } | undefined)?.page;
        return path === '/tournaments' ? (page === 1 ? Array(500).fill(late) : []) : fetchJson(path, options);
      },
      [EFG]
    ),
    fetchPageText: async () => ''
  });
  assert.match(index.failed?.[0].message ?? '', /\/tournaments incompletely/);
});

/** Builds EFG with the site's own readers sent to `argv[1]`, which never finishes an answer. */
const TRICKLED_BUILD = `
import { runFormatMetas } from './.github/scripts/lib/formatMeta.ts';
import { fetchLimitlessJson } from './.github/scripts/lib/onlineFetch.ts';
import { FORMAT_SCOPES } from './shared/formats/registry.ts';
const [host, trickled] = process.argv.slice(1);
const real = globalThis.fetch;
globalThis.fetch = (url, init) => real(host, init);
const event = { id: 'a', name: 'A', date: '2024-02-20T23:00:00.000Z', players: 8 };
const play = async (path, { searchParams } = {}) =>
  path === '/tournaments' ? (searchParams.page === 1 ? [event] : [])
  : path.endsWith('/details') ? { decklists: true, isOnline: true }
  : [{ placing: 8, player: 'p1', name: 'P', deck: { id: 'd', name: 'D' } }];
const objects = new Map([['assets/card-synonyms.json', { synonyms: { a: 'a' }, canonicals: {} }]]);
const index = await runFormatMetas({
  store: { read: async key => objects.get(key) ?? null, write: async (key, value) => { objects.set(key, value); }, list: async () => [], remove: async () => 0 },
  fetchJson: trickled === 'play' ? fetchLimitlessJson : play,
  limitlessApiKey: 'test-key', now: new Date(), reportsPrefix: 'reports', closedEraFetchMs: 300,
  formats: FORMAT_SCOPES.filter(format => format.id === 'efg'), log: () => {}, warn: () => {}
});
console.log(JSON.stringify({ failed: index.failed, written: objects.has('reports/Formats/index.json') }));
`;

for (const trickled of ['play', 'pages']) {
  test(`an answer that never finishes (${trickled}) fails the era in time, and the process ends`, async () => {
    let requests = 0;
    const server = createServer((_request, response) => {
      requests += 1;
      response.writeHead(200, { 'Content-Type': 'application/json' }).write('[');
      const drip = setInterval(() => response.write(' '), 30);
      response.on('close', () => clearInterval(drip));
    }).listen(0);
    await once(server, 'listening');
    const host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const args = ['--import', 'tsx', '--input-type=module', '-e', TRICKLED_BUILD, host, trickled];
    // Rejects when the child outlives its time.
    const { stdout } = await promisify(execFile)(process.execPath, args, { timeout: 15_000 }).finally(() => {
      server.closeAllConnections();
      server.close();
    });
    const { failed, written } = JSON.parse(stdout) as { failed: Array<{ message: string }>; written: boolean };
    assert.match(failed[0].message, /timeout|aborted/);
    assert.ok(written);
    assert.equal(requests, 1);
  });
}

test('an era waits for the site to learn its cards, then settles', async () => {
  const page = SMALL_PAGE;
  const bucket = memoryStore({
    'assets/data/card-types.json': { 'OBF::125': { cardType: 'pokemon', stage: 'Basic' } }
  });
  const build = async () => {
    const { fetchJson, requests } = efgLimitless();
    const index = await runFormatMetas({
      ...runOptions(bucket.store, fetchJson, [EFG]),
      fetchPageText: async () => page
    });
    return { entry: index.formats[0], requests: requests.length };
  };
  const missing = await build();
  assert.equal(missing.entry.decks, 8 + 13 * 2);
  assert.equal(missing.entry.fingerprint, undefined);

  bucket.objects.set('assets/data/card-types.json', eraStore().objects.get('assets/data/card-types.json'));
  const enriched = await build();
  assert.ok(enriched.requests > 0);
  assert.ok(enriched.entry.fingerprint);
  assert.equal((await build()).requests, 0);
});

test('an era settles after a week of builds when a card never gets its data', async () => {
  const page = SMALL_PAGE;
  const { store } = memoryStore({
    'assets/data/card-types.json': { 'OBF::125': { cardType: 'pokemon', stage: 'Basic' } }
  });
  const builds: boolean[] = [];
  for (let day = 1; day <= 9; day += 1) {
    const { fetchJson, requests } = efgLimitless();
    await runFormatMetas({ ...runOptions(store, fetchJson, [EFG]), fetchPageText: async () => page });
    builds.push(requests.length > 0);
  }
  assert.deepEqual(builds, [true, true, true, true, true, true, true, false, false]);
});
