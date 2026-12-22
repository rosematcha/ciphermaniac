import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildCardHistory,
  buildDeckHistory,
  decksPlaying,
  decksToCompare,
  type HistoryReport,
  tallyLists
} from '../../.github/scripts/lib/history.ts';
import { parseHistory } from '../../shared/data/history.ts';
import { EMPTY_DATABASE } from '../../shared/data/cardIdentity.ts';

const ONLINE = 'Online - Last 14 Days';
const CARD = 'Blaziken ex::JTG::024';
const MAJORS = ['2026-11-01, Regional A', '2026-11-08, Regional B', '2026-11-15, Regional C'];

type Tally = HistoryReport['tally'];

const NO_LISTS = { lists: new Map(), wins: new Map() };

function report(key: string, found: number, tally?: Tally): HistoryReport {
  const cards = found > 0 ? [{ uid: CARD, set: 'JTG', number: '024', found }] : [];
  return { key, deckTotal: 1000, cards, archetypes: [], tally };
}

function history(majors: readonly HistoryReport[], formats: readonly HistoryReport[]) {
  return buildCardHistory(majors, formats).get('JTG')!.entries['024'];
}

const listed = (formats: readonly HistoryReport[], majors: readonly HistoryReport[] = []) =>
  (history(majors, formats)?.rows ?? []).map(row => row.key);

test('a format is listed from five decks and half a percent, or from a hundred decks', () => {
  const at = (found: number, deckTotal: number) => [{ ...report('format:efg', found), deckTotal }];
  assert.deepEqual(listed(at(5, 1000)), ['format:efg']);
  assert.deepEqual(listed(at(4, 100)), []);
  assert.deepEqual(listed(at(99, 40_000)), []);
  assert.deepEqual(listed(at(100, 40_000)), ['format:efg']);
});

test('rows run in the site’s order, Standard first', () => {
  const keys = ['format:efg', 'format:glc', 'format:expanded', ONLINE];
  assert.deepEqual(listed(keys.map(key => report(key, 50))), [...keys].reverse());
});

test('City Leagues are listed only when they play it far more than Standard does here', () => {
  const league = (there: number, online: number, majors = [0, 0, 0]) =>
    listed(
      [report('format:city-leagues', there), report(ONLINE, online)],
      MAJORS.map((key, index) => report(key, majors[index]))
    ).includes('format:city-leagues');
  assert.equal(league(120, 20), true);
  assert.equal(league(20, 0), true, 'not here at all');
  assert.equal(league(19, 0), false, 'too few decks');
  assert.equal(league(39, 20), false, 'under double');
  assert.equal(league(40, 20), false, 'under three points');
  assert.equal(league(120, 20, [0, 0, 70]), false, 'a recent major played it as much');
});

test('copies read as one count when half the decks run it, else as the two most common', () => {
  const copies = (...players: number[]) => {
    const counts = players.flatMap((lists, index): [number, number][] => (lists > 0 ? [[index + 1, lists]] : []));
    const byCard = new Map([[CARD, { decks: new Map(), copies: new Map(counts) }]]);
    const { copies: usual, always } = history([], [report('format:efg', 100, { ...NO_LISTS, byCard })]).rows[0];
    return { usual, always };
  };
  assert.deepEqual(copies(0, 100), { usual: [2], always: true });
  assert.deepEqual(copies(30, 60, 10), { usual: [2], always: undefined });
  assert.deepEqual(copies(20, 40, 0, 40), { usual: [2, 4], always: undefined });
});

test('a list counts once for a card, with the copies of all its printings', () => {
  const synonyms = { ...EMPTY_DATABASE, synonyms: { 'Iono::PAL::185': 'Iono::SVP::124' } };
  const tally = tallyLists(
    {
      schemaVersion: 1,
      tags: [],
      archetypes: ['Regidrago', 'Gardevoir'],
      events: [],
      cards: [
        ['Iono', 'PAL', '185', 'trainer'],
        ['Iono', 'SVP', '124', 'trainer']
      ],
      decks: [
        ['A', '', 1, 0, 0, 0, [0, 2, 1, 1]],
        ['B', '', 2, 0, 0, 0, [1, 1]],
        ['C', '', 1, 1, 0, 0, [0, 4]]
      ]
    },
    synonyms
  );
  const { decks, copies } = tally.byCard.get('Iono::SVP::124')!;
  assert.deepEqual(Object.fromEntries(decks), { Regidrago: 2, Gardevoir: 1 });
  assert.deepEqual(Object.fromEntries(copies), { 1: 1, 3: 1, 4: 1 });
  assert.equal(decksPlaying(tally, 'Iono::SVP::124'), 3);
  assert.deepEqual(
    [...tally.wins],
    [
      ['Regidrago', 1],
      ['Gardevoir', 1]
    ]
  );
});

test('a card names up to three decks, leaving out the unnamed and the rare', () => {
  const counts = { Other: 30, Charizard: 20, Gardevoir: 15, Miraidon: 12, Lugia: 11, Snorlax: 3 };
  const byCard = new Map([[CARD, { decks: new Map(Object.entries(counts)), copies: new Map() }]]);
  const names = (found: number) =>
    history([], [report('format:efg', found, { ...NO_LISTS, byCard })]).rows[0].with?.map(({ name }) => name);
  assert.deepEqual(names(100), ['Charizard', 'Gardevoir', 'Miraidon']);
  assert.equal(names(900), undefined);
});

/** A report naming one deck of 40 lists, every one of which plays the given cards. */
function deckReport(key: string, name: string, cards: Record<string, string>): HistoryReport {
  const uids = Object.keys(cards);
  return {
    key,
    deckTotal: 400,
    cards: uids.map(uid => {
      const [, set, number] = uid.split('::');
      return { uid, set, number, found: 40, category: cards[uid] };
    }),
    archetypes: [{ name, label: name, deckCount: 40 }],
    tally: {
      byCard: new Map(uids.map(uid => [uid, { decks: new Map([[name, 40]]), copies: new Map([[1, 40]]) }])),
      lists: new Map([[name, 40]]),
      wins: new Map([[name, 2]])
    }
  };
}

test('a deck’s history keeps the formats that share its Pokémon and sets a namesake apart', () => {
  const gardevoir = 'Gardevoir ex::SVI::086';
  const majors = [deckReport(MAJORS[0], 'gardevoir', { [gardevoir]: 'pokemon', 'Iono::SVP::124': 'trainer' })];
  const formats = [
    deckReport('format:expanded', 'Gardevoir', {
      [gardevoir]: 'pokemon',
      'Iono::SVP::124': 'trainer',
      'Guzma::BUS::115': 'trainer'
    }),
    deckReport('format:rspk', 'Gardevoir', { 'Gardevoir ex δ::DF::093': 'pokemon' })
  ];
  assert.deepEqual([...decksToCompare(majors, formats)], [['gardevoir', MAJORS[0]]]);
  const file = buildDeckHistory(majors, formats, new Map([['gardevoir', new Set([gardevoir])]]));
  assert.deepEqual(file.entries, {
    gardevoir: {
      majors: [[0, 40]],
      rows: [
        {
          key: 'format:expanded',
          decks: 40,
          pct: 10,
          slug: 'Gardevoir',
          wins: 2,
          with: [{ name: 'Guzma', set: 'BUS', number: '115' }]
        }
      ],
      apart: ['format:rspk']
    }
  });
});

test('a deck no major had is listed by the formats that play it, but not by the one alone that does', () => {
  const mew = { 'Mew VMAX::FST::114': 'pokemon' };
  const { entries } = buildDeckHistory(
    [],
    [
      deckReport('format:expanded', 'Fusion_Mew', mew),
      deckReport('format:efg', 'Fusion_Mew', mew),
      deckReport('format:rspk', 'Bombtar', { 'Tyranitar δ::DF::024': 'pokemon' })
    ],
    new Map()
  );
  assert.deepEqual(Object.keys(entries), ['fusion_mew']);
  assert.deepEqual(
    entries.fusion_mew.rows.map(({ key }) => key),
    ['format:expanded', 'format:efg']
  );
});

test('a built file survives its own validation, and a malformed one reads as missing', () => {
  const file = buildCardHistory([report(MAJORS[0], 12)], [report('format:efg', 50)]).get('JTG')!;
  assert.deepEqual(parseHistory(JSON.parse(JSON.stringify(file))), JSON.parse(JSON.stringify(file)));
  const entries = { '024': { majors: [[1, 12]], rows: [] } };
  assert.equal(parseHistory({ ...file, entries }), null, 'points past the listed majors');
  assert.equal(parseHistory({ ...file, schemaVersion: 2 }), null);
  assert.equal(parseHistory({ ...file, events: [['2026-11-01, Regional A']] }), null);
  assert.equal(parseHistory(null), null);
});
