/**
 * What the online archetype page loads from the majors beside it: every major
 * or none, so part of the in-person results never passes for all of them.
 */

import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';

import { dataClient } from '../../src/lib/data/client.ts';
import { ONLINE_META_NAME } from '../../src/lib/constants.ts';
import { fetchArchetypeLists, fetchInPersonMajors } from '../../src/pages/archetypePage/loadLists.ts';
import { fetchMajorsMatchups } from '../../src/pages/archetypePage/majorMatchups.ts';

const VEGAS = '2026-12-04, Regional Championship Las Vegas';
const STUTTGART = '2026-11-28, Regional Championship Stuttgart';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  dataClient.clearCache();
});

const lists = (player: string) => ({
  schemaVersion: 1,
  tags: [],
  archetypes: ["N's Zoroark"],
  events: [['0123456789abcdef01234567', 'Weekly', '2026-12-01', 64]],
  cards: [['Iono', 'PAL', '185', 'trainer']],
  decks: [[player, 'US', 1, 0, 0, 0, [0, 4]]]
});
const index = (label: string) => [{ name: label.toLowerCase().replace(/ /g, '_'), label, deckCount: 5, percent: 0.5 }];
const rounds = { schemaVersion: 1, opponents: ['Crustle'], rounds: [[0, 0, 1]] };

/** The published files, by the end of their path. */
const FILES: Record<string, unknown> = {
  'reports/standard-lists.json': { schemaVersion: 1, majors: [VEGAS, STUTTGART], credits: {} },
  'reports/tournaments.json': [VEGAS, STUTTGART],
  [`${ONLINE_META_NAME}/lists.json`]: lists('Ava'),
  [`${VEGAS}/lists.json`]: lists('Mew'),
  [`${STUTTGART}/lists.json`]: lists('Kai'),
  [`${VEGAS}/archetypes/index.json`]: index("N's Zoroark"),
  [`${STUTTGART}/archetypes/index.json`]: index('Crustle'),
  [`${VEGAS}/archetypes/n's_zoroark/rounds.json`]: rounds
};

/** Serve the files, answering any path in `failing` with an error; returns the paths asked for. */
function serve(failing: string[] = [], status = 500): string[] {
  const asked: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = decodeURIComponent(String(input));
    asked.push(path);
    if (failing.some(end => path.endsWith(end))) {
      return new Response('boom', { status });
    }
    const file = Object.keys(FILES).find(end => path.endsWith(end));
    return file ? Response.json(FILES[file]) : new Response('missing', { status: 404 });
  }) as typeof globalThis.fetch;
  return asked;
}

test("each major's own index names the archetype's file, and one without it has no rounds", async () => {
  const asked = serve();
  const majors = await majorsMatchups();
  assert.deepEqual(
    majors.map(m => [m.tournament, m.rounds?.rounds.length ?? null]),
    [
      [VEGAS, 1],
      [STUTTGART, null]
    ]
  );
  assert.equal(asked.filter(path => path.endsWith('/rounds.json')).length, 1);
});

test('rounds that do not load fail the majors rather than leave one out', async () => {
  for (const file of [`${VEGAS}/archetypes/n's_zoroark/rounds.json`, `${STUTTGART}/archetypes/index.json`]) {
    serve([file]);
    await assert.rejects(majorsMatchups(), file);
    dataClient.clearCache();
  }
});

const majorsMatchups = async () => fetchMajorsMatchups(await fetchInPersonMajors(), "N's_Zoroark");

const loadLists = async () => {
  const { lists: loaded, majors, missing } = await fetchArchetypeLists(ONLINE_META_NAME, ["N's_Zoroark"]);
  return { players: loaded.map(l => `${l.record.player} ${l.venue} ${l.source.slice(0, 10)}`), majors, missing };
};

test('the online scope counts its lists beside every major, each tagged with its event', async () => {
  serve();
  assert.deepEqual(await loadLists(), {
    players: ['Ava online Online - L', 'Mew live 2026-12-04', 'Kai live 2026-11-28'],
    majors: [VEGAS, STUTTGART],
    missing: []
  });
});

test('one failed major takes every in-person list with it, and says so', async () => {
  for (const file of [`${STUTTGART}/lists.json`, 'standard-lists.json', 'tournaments.json']) {
    serve([file]);
    assert.deepEqual(await loadLists(), { players: ['Ava online Online - L'], majors: [], missing: ['live'] }, file);
    dataClient.clearCache();
  }
});

test('online lists that fail or are gone are named too, never read as none', async () => {
  for (const status of [500, 404]) {
    serve([`${ONLINE_META_NAME}/lists.json`], status);
    const { players, missing } = await loadLists();
    assert.deepEqual(missing, ['online'], String(status));
    assert.equal(players.length, 2);
    dataClient.clearCache();
  }
});

test('an event on its own has nothing missing, even without a list index', async () => {
  serve([`${VEGAS}/lists.json`]);
  assert.deepEqual(await fetchArchetypeLists(VEGAS, ["n's_zoroark"]), {
    lists: [],
    majors: [],
    missing: [],
    listed: null
  });
});
