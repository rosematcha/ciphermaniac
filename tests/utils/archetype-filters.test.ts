/**
 * The archetype page's card filter, shared by All cards and Lists: rules over
 * copy counts, the card menu's fixed rows, the strip, the search, co-occurrence
 * floors, and the filtered pool's card items.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import type { ListCard, ListRecord } from '../../src/lib/data/lists.ts';
import type { ArchetypeList } from '../../src/pages/archetypePage/listsModel.ts';
import {
  ANY,
  buildPool,
  type CardRule,
  type FilterPool,
  type FilterSpec,
  isFiltered,
  lift,
  menuRows,
  NONE,
  partners,
  poolItems,
  rising,
  ruleBadge,
  ruleText,
  searchGroups,
  stripCards,
  subset,
  tabView
} from '../../src/pages/archetypePage/filterModel.ts';

const card = (name: string, count: number, category = 'trainer'): ListCard => ({
  name,
  count,
  set: 'TWM',
  number: String(name.length),
  category,
  uid: ''
});

let seq = 0;
function list(cards: ListCard[], tags: string[] = []): ArchetypeList {
  seq += 1;
  const record: ListRecord = {
    id: seq,
    player: `P${seq}`,
    country: '',
    placement: seq,
    archetype: 'Box',
    event: { id: 'e', name: 'Weekly', date: '2026-09-20', players: 100 },
    tags: new Set(tags),
    // A card of its own, so no two lists are the same 60.
    cards: [...cards, card(`Filler ${seq}`, 1)],
    uids: new Set()
  };
  return { key: `0:${seq}`, record, source: 'Online', venue: 'online' };
}

const spec = (rules: CardRule[] = [], finish = 'all'): FilterSpec => ({ finish, venue: 'all', rules });
const rule = (pool: FilterPool, name: string, allow: readonly number[]): CardRule => ({
  key: name,
  card: pool.faces.get(name)!,
  allow
});

/** 20 lists: Iono in all (2 or 4 copies), Boss in 12 (1 copy), Judge in 6, Moltres in 2. */
function box(): FilterPool {
  const lists = Array.from({ length: 20 }, (_, i) =>
    list(
      [
        card('Iono', i < 10 ? 2 : 4),
        ...(i < 12 ? [card('Boss', 1)] : []),
        ...(i < 6 ? [card('Judge', 1)] : []),
        ...(i >= 18 ? [card('Moltres', 1, 'pokemon')] : [])
      ],
      i < 5 ? ['top8'] : []
    )
  );
  return buildPool(lists);
}

test('a rule allows copy counts: with, exactly, without', () => {
  const pool = box();
  assert.equal(subset(pool, spec([rule(pool, 'Boss', ANY)])).length, 12);
  assert.equal(subset(pool, spec([rule(pool, 'Iono', [4])])).length, 10);
  assert.equal(subset(pool, spec([rule(pool, 'Boss', NONE)])).length, 8);
  assert.equal(subset(pool, spec([rule(pool, 'Boss', ANY), rule(pool, 'Iono', [4])])).length, 2);
  assert.equal(subset(pool, spec([], 'top8')).length, 5);
  // Skipping a card lifts its own rule, so its menu can say what each choice leaves.
  assert.equal(subset(pool, spec([rule(pool, 'Boss', ANY), rule(pool, 'Iono', [4])]), 'Boss').length, 10);
});

test('menu rows are fixed by the whole archetype and keep a row that leaves nothing', () => {
  const pool = box();
  const labels = (rows: ReturnType<typeof menuRows>) => rows.map(r => r.label);
  assert.deepEqual(labels(menuRows(pool, spec(), 'Iono')), ['With it', 'Exactly 2', '4 or more']);
  assert.deepEqual(labels(menuRows(pool, spec(), 'Boss')), ['With it', 'Without it']);

  // With only top-8 lists (all 2-copy Iono), the 4-copy row stays, at zero.
  const rows = menuRows(pool, spec([rule(pool, 'Iono', [2])], 'top8'), 'Iono');
  assert.deepEqual(labels(rows), ['With it', 'Exactly 2', '4 or more']);
  assert.deepEqual(
    rows.map(r => [r.lists, Math.round(r.pct), r.on]),
    [
      [5, 100, false],
      [5, 100, true],
      [0, 0, false]
    ]
  );
});

test('the strip holds techs, a kept rule outside the band, then the staples that split', () => {
  const pool = box();
  const plain = stripCards(pool, spec());
  // Each list's own filler card is a 5% tech too, after the real ones.
  assert.deepEqual(
    plain.main.slice(0, 3).map(t => t.key),
    ['Boss', 'Judge', 'Moltres']
  );
  assert.deepEqual(
    plain.split.map(t => t.key),
    ['Iono']
  );
  // Top 8 has no Moltres, but a Moltres rule keeps its frame.
  const kept = stripCards(pool, spec([rule(pool, 'Moltres', NONE)], 'top8'));
  assert.equal(kept.main[0].key, 'Moltres');
});

test('co-occurrence needs five lists and three distinct 60s, and a real rise', () => {
  const pool = box();
  const lists = subset(pool, spec());
  const withJudge = lists.filter(l => l.counts.has('Judge'));
  const without = lists.filter(l => !l.counts.has('Judge'));
  // Judge lists all run Boss (6/6) against 6 of 14 without.
  assert.deepEqual(
    lift(pool, withJudge, without, new Set(['Judge'])).map(l => l.key),
    ['Boss']
  );
  assert.deepEqual(
    partners(pool, spec(), 'Judge').map(p => p.key),
    ['Boss']
  );
  // Identical 60s don't count as evidence.
  const clones = Array.from({ length: 6 }, () => ({ ...withJudge[0] }));
  assert.deepEqual(lift(pool, clones, without, new Set(['Judge'])), []);
  // Nothing narrows, nothing rises.
  assert.deepEqual(rising(pool, spec()), []);
  assert.deepEqual(
    rising(pool, spec([rule(pool, 'Judge', ANY)])).map(l => l.key),
    ['Boss']
  );
});

test('search: typed matches by share; idle groups your filters, risers, then every card', () => {
  const pool = box();
  const typed = searchGroups(pool, spec(), 'o');
  assert.deepEqual(
    typed[0].rows.map(r => r.key),
    ['Iono', 'Boss', 'Moltres']
  );
  const idle = searchGroups(pool, spec([rule(pool, 'Judge', ANY)]), '');
  assert.deepEqual(
    idle.map(g => [g.label ?? '', g.rows[0].key]),
    [
      ['', 'Judge'],
      ['More common in these lists', 'Boss'],
      ['', 'Iono']
    ]
  );
  assert.equal(idle[2].rows[0].tag, '2 to 4+ copies');
});

test('filtered card items count the pool, in the report order', () => {
  const pool = box();
  const lists = subset(pool, spec([rule(pool, 'Boss', ANY)]));
  const order = [{ name: 'Boss', found: 0, total: 0, pct: 0 }];
  const items = poolItems(pool, lists, order);
  assert.equal(items[0].name, 'Boss');
  const iono = items.find(i => i.name === 'Iono')!;
  assert.deepEqual([iono.found, iono.total], [12, 12]);
  assert.deepEqual(
    iono.dist?.map(d => [d.copies, d.players]),
    [
      [2, 10],
      [4, 2]
    ]
  );
  assert.equal(
    items.some(i => i.name === 'Moltres'),
    false
  );
});

test('a filtered card keeps the report printing and type, so it stays in its section', () => {
  const pool = box();
  const boss = {
    name: 'Boss',
    set: 'PAL',
    number: '172',
    trainerType: 'supporter',
    category: 'trainer/supporter',
    found: 1,
    total: 1,
    pct: 100
  };
  const [first] = poolItems(pool, subset(pool, spec()), [boss]);
  assert.deepEqual(
    [first.name, first.set, first.number, first.trainerType, first.category, first.found],
    ['Boss', 'PAL', '172', 'supporter', 'trainer/supporter', 12]
  );
});

test('rule text and badges', () => {
  const pool = box();
  assert.equal(ruleText(rule(pool, 'Boss', ANY)), 'Boss');
  assert.equal(ruleText(rule(pool, 'Boss', NONE)), 'No Boss');
  assert.equal(ruleText(rule(pool, 'Iono', [4])), '4+ Iono');
  assert.deepEqual(
    [ANY, NONE, [2]].map(allow => ruleBadge(rule(pool, 'Iono', allow))),
    ['+', '−', '2×']
  );
});

test('two cards sharing a name are told apart by set, and filtered cards lead the strip', () => {
  const a = { ...card('Dunsparce', 1, 'pokemon'), set: 'PAL', number: '1', uid: 'dun-pal' };
  const b = { ...card('Dunsparce', 1, 'pokemon'), set: 'TEF', number: '2', uid: 'dun-tef' };
  const pool = buildPool(
    Array.from({ length: 10 }, (_, i) => list([i % 2 ? a : b, ...(i < 3 ? [card('Judge', 1)] : [])]))
  );
  assert.deepEqual([pool.labels.get('dun-pal'), pool.labels.get('Judge')], ['Dunsparce (PAL)', 'Judge']);
  const judge = rule(pool, 'Judge', ANY);
  assert.equal(ruleText(judge, 'Judge'), 'Judge');
  assert.equal(stripCards(pool, spec([judge])).main[0].key, 'Judge');
});

/** Players counted by a tab beside the majors: one online list, one from a major. */
function counted(tab: 'cards' | 'lists' | 'matchups', venue: FilterSpec['venue'], pooled = true) {
  const own = list([card('Iono', 4)]);
  const major: ArchetypeList = { ...list([card('Iono', 3)]), source: 'Major', venue: 'live', secondary: true };
  const view = tabView(tab, buildPool([own, major]), { ...spec(), venue }, pooled);
  const venues = subset(view.pool!, view.spec).map(l => l.list.venue);
  return { venues, recount: view.recount, filtered: isFiltered(view.spec) };
}

test('All cards reads Online from its report and counts the lists for Both and In person', () => {
  assert.deepEqual(counted('cards', 'online'), { venues: ['online'], recount: false, filtered: false });
  assert.deepEqual(counted('cards', 'all'), { venues: ['online', 'live'], recount: true, filtered: false });
  assert.deepEqual(counted('cards', 'live'), { venues: ['live'], recount: true, filtered: true });
});

test('on Matchups a venue picks the lists without being a filter', () => {
  assert.deepEqual(counted('matchups', 'all'), { venues: ['online', 'live'], recount: false, filtered: false });
  assert.deepEqual(counted('matchups', 'online'), { venues: ['online'], recount: false, filtered: false });
  assert.deepEqual(counted('matchups', 'live'), { venues: ['live'], recount: false, filtered: false });
});

test('History counts no lists, so a venue that failed to load says nothing there', () => {
  assert.equal(tabView('history', undefined, { ...spec(), venue: 'live' }, true).recount, false);
});

test('a scope without majors beside it keeps its report and every venue', () => {
  assert.equal(counted('cards', 'all', false).recount, false);
  assert.equal(counted('cards', 'online', false).recount, true);
  assert.deepEqual(counted('matchups', 'live', false).venues, ['online', 'live'], 'Matchups ignores the venue');
});

test("a card only the majors play keeps its art and name where the majors don't count", () => {
  const own = list([card('Iono', 4)]);
  const major: ArchetypeList = { ...list([card('Boss', 1)]), source: 'Major', venue: 'live', secondary: true };
  const { pool } = tabView('cards', buildPool([own, major]), { ...spec(), venue: 'online' }, true);
  assert.equal(pool?.lists.length, 1);
  assert.equal(pool?.labels.get('Boss'), 'Boss');
});
