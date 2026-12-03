import assert from 'node:assert/strict';
import test from 'node:test';
import { onlineConversions, reachRatio } from '../../.github/scripts/lib/draftPerformance.ts';
import {
  bookDue,
  buildDraftBook,
  conversions,
  predictField,
  trackedDecks,
  withRevision
} from '../../.github/scripts/lib/draftCards.ts';
import { draftPlayers, listOutcomes, releaseFinal } from '../../.github/scripts/lib/draftResults.ts';
import { cardList } from '../../shared/draft/cards.ts';
import { draftCardsKey } from '../../shared/draft/files.ts';

const near = (actual: number, expected: number) =>
  assert.ok(Math.abs(actual - expected) < 1e-4, `${actual} vs ${expected}`);

/**
 * Online names alpha, nova and late; the last major plays alpha and beta. Scaled online is 0.6 of the raw
 * share, so alpha 0.30, nova 0.12, late 0.18. The two majors average alpha 0.5, beta 0.3.
 */
const inputs = {
  online: { alpha: 0.5, nova: 0.2, late: 0.3 },
  last: { alpha: 0.6, beta: 0.2 },
  before: { alpha: 0.4, beta: 0.4 },
  // Alpha and late first reached 0.5% online two days after a set came out that is legal on 2026-11-20.
  firstSeen: { alpha: '2026-11-08', nova: '2026-10-01', late: '2026-11-08' },
  start: '2026-09-11',
  sets: [{ code: 'NEW', legalFrom: '2026-11-20' }, { code: 'OLD' }],
  eventDate: '2026-11-14'
};

test('the field is 0.4 of scaled online play and 0.6 of the last two majors, unseen decks at 0.4 of online', () => {
  const field = predictField(inputs);
  // alpha 0.4 × 0.30 + 0.6 × 0.5; beta 0.6 × 0.3; nova, at neither major, 0.4 × 0.12.
  const raw = { alpha: 0.42, beta: 0.18, nova: 0.048 };
  // Together they keep the 0.8 the last major gave the decks named.
  const scale = 0.8 / (raw.alpha + raw.beta + raw.nova);
  near(field.alpha, raw.alpha * scale);
  near(field.beta, raw.beta * scale);
  near(field.nova, raw.nova * scale);
});

test('a book tracks the top eleven and every deck at least 0.5% online, by predicted share', () => {
  // Thirteen decks, most predicted first; the last two are below the top eleven.
  const keys = Array.from({ length: 13 }, (_, i) => `deck${i}`);
  const field = Object.fromEntries(keys.map((key, i) => [key, 0.2 - i * 0.01]));
  const online = { ...Object.fromEntries(keys.map(key => [key, 0.001])), deck11: 0.005, deck12: 0.004 };
  assert.deepEqual(trackedDecks(field, online), keys.slice(0, 12));
});

test("a deck new since the majors that came with a set not yet legal counts as none; one the majors played doesn't", () => {
  assert.equal('late' in predictField(inputs), false);
  // Alpha arrived when late did but was at the majors, so it can't need the new set.
  assert.ok(predictField(inputs).alpha > 0.5);
  const legal = predictField({ ...inputs, eventDate: '2026-11-20' });
  near(legal.late / legal.nova, 0.18 / 0.12);
});

const EVENTS = {
  '2026-11-14, Regional A': '/releases/v1/events/2026-11-14, Regional A/aaaaaaaaaaaa',
  '2026-10-31, Regional B': '/releases/v1/events/2026-10-31, Regional B/bbbbbbbbbbbb',
  // On the day picks open: the book must not read it.
  '2026-11-20, Regional C': '/releases/v1/events/2026-11-20, Regional C/cccccccccccc'
};
const card = (name: string, set: string, count: number) => ({ name, set, number: '001', count });
const lists = (archetype: string, n: number, cards: ReturnType<typeof card>[]) =>
  Array.from({ length: n }, () => ({ archetype, cards }));
const day = (date: string, archetypes: Record<string, number>) => ({
  date,
  lists: 100,
  archetypes: Object.fromEntries(
    Object.entries(archetypes).map(([key, n]) => [key, { displayName: key[0].toUpperCase() + key.slice(1), lists: n }])
  )
});
const fortnight = Array.from({ length: 14 }, (_, i) =>
  day(`2026-11-${String(6 + i).padStart(2, '0')}`, { alpha: 40, nova: 30 })
);

const MASTER = 'reports/Online - Last 14 Days/master.json';
const INDEX = 'reports/Online - Last 14 Days/archetypes/index.json';
const BUCKET: Record<string, unknown> = {
  [MASTER]: { items: [] },
  'current.json': { releaseId: 'r1', manifest: '/releases/v1/manifests/r1.json' },
  'releases/v1/manifests/r1.json': {
    contractVersion: 2,
    releaseId: 'r1',
    publishedAt: '2026-11-19T00:00:00Z',
    roots: Object.fromEntries(
      ['online', 'trends', 'players', 'prices', 'catalogs', 'snapshots', 'assets'].map(scope => [
        scope,
        `/releases/v1/${scope}/dddddddddddd`
      ])
    ),
    events: EVENTS,
    dependencies: {}
  },
  'reports/Trends - Last 30 Days/history.json': { days: [day('2026-09-11', { alpha: 50 }), ...fortnight] },
  'assets/card-synonyms.json': {
    synonyms: { 'X::OLD::001': 'X::NEW::001', 'Reprinted::NEW::002': 'Reprinted::GONE::002' },
    canonicals: { X: 'X::NEW::001', Reprinted: 'Reprinted::GONE::002' }
  },
  'assets/archetype-icons.json': { Alpha: ['alpha'], Nova: ['nova', 'star'] },
  'releases/v1/events/2026-11-14, Regional A/aaaaaaaaaaaa/meta.json': { playerCount: 100 },
  'releases/v1/events/2026-11-14, Regional A/aaaaaaaaaaaa/archetypes/index.json': [
    { name: 'alpha', percent: 0.5 },
    { name: 'beta', percent: 0.3 },
    { name: 'other', percent: 0.2 }
  ],
  // Two prints of X in one list are one card at two copies.
  'releases/v1/events/2026-11-14, Regional A/aaaaaaaaaaaa/decks.json': [
    ...lists('Alpha', 25, [card('X', 'NEW', 1), card('X', 'OLD', 1)]),
    ...lists('Beta', 25, [card('Y', 'NEW', 4)]),
    ...lists('Gamma', 10, [card('X', 'NEW', 1), card('Z', 'NEW', 1)])
  ],
  'releases/v1/events/2026-10-31, Regional B/bbbbbbbbbbbb/meta.json': { playerCount: 100 },
  'releases/v1/events/2026-10-31, Regional B/bbbbbbbbbbbb/archetypes/index.json': [
    { name: 'alpha', percent: 0.4 },
    { name: 'beta', percent: 0.4 }
  ],
  // Deck lists carry raw collector numbers; the synonyms database pads them.
  'releases/v1/events/2026-10-31, Regional B/bbbbbbbbbbbb/decks.json': lists('Alpha', 5, [
    { ...card('X', 'OLD', 2), number: '1' }
  ]),
  // Nova is too new for major lists, so its rates come from online play.
  'reports/Online - Last 14 Days/archetypes/Nova/cards.json': {
    items: [
      { name: 'Nova ex', set: 'NEW', number: '001', pct: 100, dist: [{ copies: 2, players: 10 }] },
      { name: 'X', set: 'OLD', number: '001', pct: 50, dist: [{ copies: 1, players: 5 }] }
    ]
  }
};
const reader = {
  read: <T>(key: string): Promise<T | null> => Promise.resolve((BUCKET[key] ?? null) as T | null)
};

test('a book tracks the predicted top decks, with rates from the majors before picks open and online for new decks', async () => {
  const book = await buildDraftBook(reader, { eventDate: '2026-11-21', picksOpen: '2026-11-20', sets: [] });
  assert.deepEqual(book.decks, ['Alpha', 'Beta', 'Nova']);
  assert.deepEqual(book.icons, [['alpha'], [], ['nova', 'star']]);
  // Online scales by 0.5 / 0.7 to alpha 0.286 and nova 0.214; the majors average alpha 0.45 and beta 0.35.
  const raw = [0.4 * (0.4 / 0.7) * 0.5 + 0.6 * 0.45, 0.6 * 0.35, 0.4 * (0.3 / 0.7) * 0.5];
  book.shares.forEach((share, i) => near(share, (raw[i] * 0.8) / (raw[0] + raw[1] + raw[2])));
  const [x, y, z] = ['X', 'Y', 'Z'].map(name => book.cards.find(row => row.name === name)!);
  assert.deepEqual(x, {
    name: 'X',
    set: 'NEW',
    number: '001',
    copies: [0.333, 0.667, 0, 0],
    decks: [1, 0, 0.5],
    other: 1
  });
  assert.deepEqual([y.decks, y.other, y.copies], [[0, 1, 0], 0, [0, 0, 0, 1]]);
  assert.deepEqual([z.decks, z.other], [[0, 0, 0], 1]);
  assert.deepEqual(book.cards.find(row => row.name === 'Nova ex')?.decks, [0, 0, 1]);
  assert.equal(book.cards[0].name, 'X');
  assert.match(
    book.source,
    /2026-11-06 to 2026-11-19 .*Regional A and Regional B.*2 majors, 2026-10-31 to 2026-11-14; Nova/
  );
});

test("a deck's conversion is its share of a finish over its share of the field, and a deck with no history converts at the average", () => {
  const major = (archetype: string, n: number, cut: number) =>
    Array.from({ length: n }, (_, i) => ({ archetype, cards: [card('X', 'NEW', 1)], madeTopCut: i < cut }));
  // Alpha is half the field and five of the six cut lists; Beta, untracked, the other half and one.
  const converts = conversions(['alpha', 'nova'], [...major('Alpha', 10, 5), ...major('Beta', 10, 1)]);
  // Three cut lists expected for each half, with two added at the field's rate to both sides.
  near(converts.cut[0], (5 + 2) / (3 + 2));
  assert.equal(converts.cut[1], 1);
  near(converts.cut[2], (1 + 2) / (3 + 2));
});

test('with no finishes in its majors, every deck converts at the average, so each finish shares out as the field does', async () => {
  const book = await buildDraftBook(reader, { eventDate: '2026-11-21', picksOpen: '2026-11-20', sets: [] });
  for (const tier of ['day2', 't128', 'cut'] as const) {
    book.tiers[tier].forEach((share, i) => near(share, book.shares[i]));
  }
});

test("a book's other rate counts only lists outside the tracked decks, so it is always a share", async () => {
  const book = await buildDraftBook(reader, {
    eventDate: '2026-11-21',
    picksOpen: '2026-11-20',
    decks: ['Alpha'],
    sets: []
  });
  // Outside Alpha, X is in Gamma's 10 lists and none of Beta's 25.
  near(book.cards.find(row => row.name === 'X')!.other, 10 / 35);
  assert.ok(book.cards.every(row => row.other >= 0 && row.other <= 1));
});

test('a tracked deck with few major lists that online play does not name keeps the lists it has', async () => {
  const book = await buildDraftBook(reader, {
    eventDate: '2026-11-21',
    picksOpen: '2026-11-20',
    decks: ['Alpha', 'Gamma'],
    sets: []
  });
  const x = book.cards.find(row => row.name === 'X')!;
  assert.deepEqual([x.decks, x.other], [[1, 1], 0]);
  assert.doesNotMatch(book.source, /online lists/);
});

test('search alone finds every other card played and every other deck in the field, priced as the field blends a deck', async () => {
  const master = {
    items: [
      { name: 'X', set: 'NEW', number: '001', pct: 60 },
      { name: 'Rare', set: 'OLD', number: '002', pct: 0.5, dist: [{ copies: 2, players: 3 }] },
      { name: 'Seldom', set: 'OLD', number: '003', pct: 0.01 },
      { name: 'Unreleased', set: 'LATE', number: '001', pct: 2 },
      { name: 'Rotated', set: 'GONE', number: '001', pct: 1 },
      // Its canonical print rotated; a reprint plays on.
      { name: 'Reprinted', set: 'GONE', number: '002', pct: 1 }
    ]
  };
  // Online play in the last two weeks has Nova at half its lists, more than the field predicts.
  const index = [{ label: 'Nova', percent: 0.5 }];
  const book = await buildDraftBook(
    {
      read: <T>(key: string) =>
        Promise.resolve((key === MASTER ? master : key === INDEX ? index : (BUCKET[key] ?? null)) as T)
    },
    {
      eventDate: '2026-11-21',
      picksOpen: '2026-11-20',
      decks: ['Alpha', 'Beta'],
      sets: [
        { code: 'LATE', legalFrom: '2026-12-01' },
        { code: 'GONE', legalFrom: '2023-04-14', legalUntil: '2026-04-10' }
      ]
    }
  );
  // X is listed already. The rest, which the majors never ran, price at 0.4 of their online share, Seldom's
  // under one list in two thousand with no floor. Their rate rides on other decks alone, so a reader that doesn't know they're unlisted prices them the same.
  const unlisted = cardList(book).filter(card => card.unlisted);
  assert.deepEqual(
    unlisted.map(card => [card.name, card.copies, card.decks]),
    [
      ['Reprinted', [0, 0, 0, 0], []],
      ['Rare', [0, 1, 0, 0], []],
      ['Seldom', [0, 0, 0, 0], []]
    ]
  );
  unlisted.forEach((card, i) => near(card.rate, [0.004, 0.002, 0.00004][i]));
  // Nova isn't tracked: priced as a tracked deck is, never under the least tracked one.
  assert.deepEqual(
    [book.unlisted.decks, book.unlisted.icons, book.unlisted.shares],
    [['Nova'], [['nova', 'star']], [0.5]]
  );
  for (const tier of ['day2', 't128', 'cut'] as const) {
    assert.ok(book.unlisted.tiers[tier][0] >= Math.min(...book.tiers[tier]));
  }
});

test('a book needs the online report to price the cards search alone finds', async () => {
  const read = <T>(key: string) => Promise.resolve((key === MASTER ? null : (BUCKET[key] ?? null)) as T | null);
  await assert.rejects(
    buildDraftBook({ read }, { eventDate: '2026-11-21', picksOpen: '2026-11-20', sets: [] }),
    /master/
  );
});

test('a book needs two major weekends before picks open', async () => {
  await assert.rejects(
    buildDraftBook(reader, { eventDate: '2026-11-14', picksOpen: '2026-11-14', sets: [] }),
    /Not enough history/
  );
});

test("an event's book is rebuilt from six days before picks open until they do, then left alone", () => {
  assert.equal(draftCardsKey('las-vegas-2027'), 'live/v1/las-vegas-2027/draft-cards.json');
  const opens = Date.parse('2026-12-04T08:00:00Z');
  const at = (iso: string) => bookDue(opens, Date.parse(iso));
  assert.deepEqual(
    [at('2026-11-28T07:59:00Z'), at('2026-11-28T08:00:00Z'), at('2026-12-04T07:59:00Z'), at('2026-12-04T08:00:00Z')],
    [false, true, true, false]
  );
});

test('a book carries a revision of its contents', () => {
  const book = { decks: ['Alpha'], shares: [0.5], cards: [] };
  assert.match(withRevision(book).revision, /^[0-9a-f]{12}$/);
  assert.equal(withRevision(book).revision, withRevision({ ...book }).revision);
  assert.notEqual(withRevision(book).revision, withRevision({ ...book, shares: [0.4] }).revision);
});

test("the lists' outcomes count each card's decks in the cut and day 2, with the best deck's finish and copies", () => {
  const synonyms = BUCKET['assets/card-synonyms.json'] as never;
  const deck = (placement: number, cut: boolean, cards: ReturnType<typeof card>[]) => ({
    archetype: placement === 1 ? 'Alpha' : 'Beta',
    placement,
    madeTopCut: cut,
    madePhase2: true,
    cards
  });
  const outcomes = listOutcomes(
    [
      deck(5, true, [card('X', 'OLD', 3)]),
      deck(1, true, [{ ...card('Y', 'NEW', 2), number: '002' }]),
      deck(2, true, [card('X', 'NEW', 1), card('X', 'OLD', 1)]),
      deck(20, false, [{ ...card('Z', 'NEW', 1), number: '003' }]),
      { ...deck(40, false, [{ ...card('Z', 'NEW', 4), number: '003' }]), madePhase2: false }
    ],
    [...Array.from({ length: 3 }, () => ({ madeTopCut: true, madePhase2: true })), { madePhase2: true }, {}],
    synonyms
  );
  assert.deepEqual(outcomes.coverage, { day2: 1, t128: 1, cut: 1 });
  // Lists by deck in each finish; the top 128 is by placement, day 2 or not.
  assert.deepEqual(outcomes.decks, {
    day2: { Beta: 3, Alpha: 1 },
    t128: { Beta: 4, Alpha: 1 },
    cut: { Beta: 2, Alpha: 1 }
  });
  // Both prints of X are one card; the finalist's list runs two, the better finish.
  assert.deepEqual(outcomes.cards['NEW 001'], {
    cut: { decks: 2, placement: 'finals', copies: 2 },
    day2: { decks: 2, placement: 'topcut', copies: 2 }
  });
  // Z only made day 2, and a list that missed day 2 doesn't count.
  assert.deepEqual(outcomes.cards['NEW 003'], { day2: { decks: 1, placement: 'top32', copies: 1 } });
});

test('each tier gives the share of the players who made it with a list', () => {
  const synonyms = BUCKET['assets/card-synonyms.json'] as never;
  const listed = { archetype: 'Alpha', placement: 2, madeTopCut: true, madePhase2: true, cards: [card('X', 'NEW', 1)] };
  const players = [
    { madeTopCut: true, madePhase2: true },
    { madeTopCut: true, madePhase2: true },
    { madePhase2: true }
  ];
  // The champion's list and a day 2 list are still out.
  const partial = listOutcomes([listed], players, synonyms);
  assert.deepEqual(partial.coverage, { day2: 1 / 3, t128: 1, cut: 0.5 });
  const day2 = { ...listed, placement: 20, madeTopCut: false };
  const cut = listOutcomes([listed, { ...listed, placement: 1 }], players, synonyms);
  assert.deepEqual(cut.coverage, { day2: 2 / 3, t128: 1, cut: 1 });
  assert.deepEqual(listOutcomes([listed, { ...listed, placement: 1 }, day2], players, synonyms).coverage, {
    day2: 1,
    t128: 1,
    cut: 1
  });
});

test('the lists are final once the release has the event completed with its decklists', () => {
  assert.equal(releaseFinal({ rk9Id: 'SG001', completed: true, decklistCount: 1 }), true);
  assert.equal(releaseFinal({ completed: true, decklistCount: 0 }), false);
  assert.equal(releaseFinal({ completed: false, decklistCount: 1 }), false);
  assert.equal(releaseFinal({}), false);
});

test('the players file keeps everyone with a top cut or two day 2s, by seat key', async () => {
  const index = {
    format: 'slim-columnar-v1',
    playerIds: ['1', '2'],
    names: ['Léa Smith', 'Sam Jones'],
    countries: ['FR', 'US'],
    eventCounts: [6, 3],
    wins: [30, 9],
    losses: [10, 9],
    day2s: [4, 0],
    topCuts: [1, 0],
    tournamentWins: [0, 0]
  };
  const players = await draftPlayers({ read: <T>() => Promise.resolve(index as T) });
  assert.deepEqual(players, { players: { 'lea smith|FR': [6, 4, 1] } });
});

test('a deck that wins less online converts less, more so the deeper the finish, and its few major lists lean on that', () => {
  const field = { win: 0.46, tie: 0.01 };
  const losing = { win: 0.38, tie: 0.01 };
  assert.ok(Math.abs(reachRatio(field, field, 'day2') - 1) < 1e-9);
  const [day2, cut] = [reachRatio(losing, field, 'day2'), reachRatio(losing, field, 'cut')];
  assert.ok(day2 < 1 && cut < day2, `${day2} ${cut}`);
  const played = [
    { key: 'alpha', wins: 380, losses: 610, ties: 10 },
    { key: 'beta', wins: 540, losses: 450, ties: 10 }
  ];
  const online = onlineConversions(['alpha', 'beta', 'nova'], played);
  assert.ok(online.day2[0] < 1 && online.day2[1] > 1);
  assert.deepEqual([online.day2[2], online.day2[3]], [1, 1]);
  const major = (archetype: string, n: number) =>
    Array.from({ length: n }, () => ({ archetype, cards: [card('X', 'NEW', 1)], madeTopCut: false }));
  // No cut lists at all: each deck's prior lists come in at the rate it wins online.
  const converts = conversions(['alpha', 'beta'], [...major('Alpha', 10), ...major('Beta', 10)], online);
  assert.ok(converts.cut[0] < converts.cut[1]);
});
