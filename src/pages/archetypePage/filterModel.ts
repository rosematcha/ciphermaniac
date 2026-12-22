/**
 * Pure compute for the archetype page's card filters, shared by All cards and
 * Lists: which lists pass the finish, venue and card rules, what each card's
 * menu offers, what the search lists, and the cards a filtered pool plays.
 * Kept free of Solid and the DOM so it is unit-testable.
 */
import { inFinish } from '../cardPage/playedInModel';
import type { ListCard } from '../../lib/data/lists';
import type { CardItem } from '../../types';
import { foldSearch } from '../../utils/searchFold';
import {
  type ArchetypeList,
  cardIdentity,
  inVenue,
  isBasicEnergy,
  mergedCards,
  techCandidates,
  type Venue
} from './listsModel';

/** Copy counts a rule can allow: 0 is none, 4 is four or more. */
export const ANY: readonly number[] = [1, 2, 3, 4];
export const NONE: readonly number[] = [0];

/** One card filter: the copy counts a list may run of the card. */
export interface CardRule {
  /** The card's identity (see cardIdentity). */
  key: string;
  card: ListCard;
  allow: readonly number[];
}

/** The page's filters. */
export interface FilterSpec {
  finish: string;
  venue: Venue | 'all';
  rules: readonly CardRule[];
}

/** One list with its cards counted by identity, printings folded together. */
export interface PoolList {
  list: ArchetypeList;
  counts: ReadonlyMap<string, number>;
}

/** Every list of the archetype, counted, and a printing to show for each card. */
export interface FilterPool {
  lists: PoolList[];
  faces: ReadonlyMap<string, ListCard>;
  /** Each card's name, with its set code when another card shares the name. */
  labels: ReadonlyMap<string, string>;
}

/** Floors for "Often with" and "More common in these lists". */
const LIFT_MIN_LISTS = 5;
const LIFT_MIN_DISTINCT = 3;
const LIFT_MIN_RISE = 0.1;
/** A card in nearly every list inside only counts if it isn't in nearly every list outside too. */
const LIFT_CERTAIN_IN = 0.95;
const LIFT_CERTAIN_OUT = 0.85;
/** A copy count is really run at this many lists and this share of the lists running the card. */
const RUN_MIN_LISTS = 3;
const RUN_MIN_SHARE = 0.05;
/** A staple splits when over this share of lists run it, at more than one real count. */
const SPLIT_MIN_SHARE = 90;
/** Cards on the strip after the gap. */
const STRIP_SPLITTERS = 6;
const PARTNERS = 3;
const RISING = 6;
const SEARCH_CAP = 40;
/** A menu row for a copy count needs this many lists across the archetype. */
const ROW_MIN_LISTS = 2;
/** A card this common and run at one count sorts last in the search. */
const CERTAIN_SHARE = 99;

const same = (a: readonly number[], b: readonly number[]): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i]);
export const isNone = (rule: Pick<CardRule, 'allow'>): boolean => same(rule.allow, NONE);
export const isAny = (rule: Pick<CardRule, 'allow'>): boolean => same(rule.allow, ANY);
const bucket = (n: number): number => Math.min(4, n);

/** Count every list once, so filtering never re-reads a decklist. */
export function buildPool(lists: readonly ArchetypeList[]): FilterPool {
  const faces = new Map<string, ListCard>();
  const pooled = lists.map(list => {
    const counts = new Map<string, number>();
    for (const card of mergedCards(list.record)) {
      const key = cardIdentity(card, list.record);
      counts.set(key, card.count);
      if (!faces.has(key)) {
        faces.set(key, card);
      }
    }
    return { list, counts };
  });
  return { lists: pooled, faces, labels: labelsFor(faces) };
}

function labelsFor(faces: ReadonlyMap<string, ListCard>): Map<string, string> {
  const named = new Map<string, number>();
  for (const card of faces.values()) {
    named.set(card.name, (named.get(card.name) ?? 0) + 1);
  }
  const labels = new Map<string, string>();
  for (const [key, card] of faces) {
    const shared = (named.get(card.name) ?? 0) > 1 && card.set;
    labels.set(key, shared ? `${card.name} (${card.set})` : card.name);
  }
  return labels;
}

const copiesOf = (list: PoolList, key: string): number => bucket(list.counts.get(key) ?? 0);
const passes = (list: PoolList, rule: CardRule): boolean => rule.allow.includes(copiesOf(list, rule.key));
const inScope = (list: PoolList, spec: FilterSpec): boolean =>
  inFinish(list.list.record, spec.finish) && inVenue(list.list, spec.venue);

/** Lists in the finish tier and venue, before any card rule. */
export function scopeLists(pool: FilterPool, spec: FilterSpec): PoolList[] {
  return pool.lists.filter(list => inScope(list, spec));
}

/**
 * Lists passing every filter.
 * @param skip - A card whose own rule is lifted, so its menu can say what each choice would leave
 */
export function subset(pool: FilterPool, spec: FilterSpec, skip: string | null = null): PoolList[] {
  return pool.lists.filter(list => inScope(list, spec) && spec.rules.every(r => r.key === skip || passes(list, r)));
}

/** Whether any filter narrows the lists. */
export function isFiltered(spec: FilterSpec): boolean {
  return spec.rules.length > 0 || spec.finish !== 'all' || spec.venue !== 'all';
}

/** What a tab counts: the lists its card strip reads, and the filters over them. */
export interface TabView {
  pool: FilterPool | undefined;
  spec: FilterSpec;
  /** All cards counts these lists; otherwise the scope's report already has the figures. */
  recount: boolean;
}

export type PageTab = 'cards' | 'lists' | 'matchups' | 'history';

/** The pool without the lists `keep` drops. Its cards stay, so a filtered one keeps its art and name. */
const poolOf = (pool: FilterPool | undefined, keep: (list: ArchetypeList) => boolean): FilterPool | undefined =>
  pool && { ...pool, lists: pool.lists.filter(entry => keep(entry.list)) };

/**
 * What a tab counts for the page's filters. On Matchups the venue picks whose
 * rounds count, so it isn't a filter there. All cards has its own scope's
 * lists in the report, which is what Online means beside the majors. History
 * counts no lists.
 * @param pooled - The scope shows its majors beside its own lists
 */
export function tabView(tab: PageTab, pool: FilterPool | undefined, spec: FilterSpec, pooled: boolean): TabView {
  if (tab === 'history') {
    return { pool, spec, recount: false };
  }
  const whole: FilterSpec = { ...spec, venue: 'all' };
  if (tab === 'matchups') {
    return { pool: pooled ? poolOf(pool, list => inVenue(list, spec.venue)) : pool, spec: whole, recount: false };
  }
  if (tab === 'cards' && spec.venue === (pooled ? 'online' : 'all')) {
    return { pool: poolOf(pool, list => !list.secondary), spec: whole, recount: isFiltered(whole) };
  }
  return { pool, spec, recount: true };
}

/** Lists per copy count (index 0 to 4, where 4 is four or more). */
function copyTally(lists: readonly PoolList[], key: string): number[] {
  const tally = [0, 0, 0, 0, 0];
  for (const list of lists) {
    tally[copiesOf(list, key)] += 1;
  }
  return tally;
}

/** Share of the lists running the card, as a percent. */
function runShare(lists: readonly PoolList[], key: string): number {
  return lists.length ? (100 * lists.reduce((n, list) => n + Number(list.counts.has(key)), 0)) / lists.length : 0;
}

/** Copy counts the card is really run at across these lists. */
export function runCounts(lists: readonly PoolList[], key: string): number[] {
  const tally = copyTally(lists, key);
  const running = Math.max(1, lists.length - tally[0]);
  return [1, 2, 3, 4].filter(k => tally[k] >= RUN_MIN_LISTS && tally[k] / running >= RUN_MIN_SHARE);
}

/** A card on the strip or in the search, with its share of the lists it was measured over. */
export interface StripCard {
  key: string;
  card: ListCard;
  share: number;
}

/** Staples whose copy count splits the field: in over 90% of lists, at more than one real count. */
export function splitters(pool: FilterPool, lists: readonly PoolList[]): (StripCard & { counts: number[] })[] {
  return [...pool.faces]
    .filter(([, card]) => !isBasicEnergy(card.name))
    .map(([key, card]) => ({ key, card, share: runShare(lists, key) }))
    .filter(s => s.share > SPLIT_MIN_SHARE)
    .map(s => ({ ...s, counts: runCounts(lists, s.key) }))
    .filter(s => s.counts.length > 1)
    .sort((a, b) => b.share - a.share);
}

/** The strip: picked cards, then the techs, then (after a gap) the staples that split. */
export function stripCards(pool: FilterPool, spec: FilterSpec): { main: StripCard[]; split: StripCard[] } {
  const scoped = scopeLists(pool, spec);
  const techs = techCandidates(scoped.map(list => list.list)).map(t => ({ key: t.key, card: t.card, share: t.share }));
  // Filtered cards lead, in the order they were set, so a finish change never moves them.
  const ruled = new Set(spec.rules.map(rule => rule.key));
  const kept = spec.rules.map(rule => ({ key: rule.key, card: rule.card, share: runShare(scoped, rule.key) }));
  const main = [...kept, ...techs.filter(t => !ruled.has(t.key))];
  const shown = new Set(main.map(t => t.key));
  const split = splitters(pool, scoped)
    .filter(s => !shown.has(s.key))
    .slice(0, STRIP_SPLITTERS);
  return { main, split };
}

/** A card far more common in one set of lists than in another. */
export interface Lift {
  key: string;
  card: ListCard;
  /** Share inside, 0 to 1. */
  inside: number;
  outside: number;
}

/** The 60 as a string, equal for identical lists; built on first use, since only lift asks. */
const sigs = new WeakMap<PoolList, string>();
function sigOf(list: PoolList): string {
  let sig = sigs.get(list);
  if (sig === undefined) {
    sig = [...list.counts]
      .map(([key, count]) => `${count} ${key}`)
      .sort()
      .join('|');
    sigs.set(list, sig);
  }
  return sig;
}

/** Whether the lists hold at least `n` different 60s. */
function hasDistinct(lists: readonly PoolList[], n: number): boolean {
  const seen = new Set<string>();
  return lists.some(list => seen.add(sigOf(list)).size >= n);
}

function liftOf(key: string, inside: readonly PoolList[], outside: readonly PoolList[]): Omit<Lift, 'card'> | null {
  const hits = inside.filter(list => list.counts.has(key));
  if (hits.length < LIFT_MIN_LISTS) {
    return null;
  }
  const a = hits.length / inside.length;
  const b = outside.filter(list => list.counts.has(key)).length / outside.length;
  if ((a > LIFT_CERTAIN_IN && b > LIFT_CERTAIN_OUT) || a - b < LIFT_MIN_RISE || !hasDistinct(hits, LIFT_MIN_DISTINCT)) {
    return null;
  }
  return { key, inside: a, outside: b };
}

/**
 * Cards run far more often in `inside` than in `outside`, biggest rise first. A card needs five
 * lists and three distinct 60s inside, so one pilot entering the same 60 twice can't make it.
 */
export function lift(
  pool: FilterPool,
  inside: readonly PoolList[],
  outside: readonly PoolList[],
  skip: ReadonlySet<string>
): Lift[] {
  if (inside.length < LIFT_MIN_LISTS || outside.length < LIFT_MIN_LISTS) {
    return [];
  }
  const out: Lift[] = [];
  for (const [key, card] of pool.faces) {
    if (skip.has(key) || isBasicEnergy(card.name)) {
      continue;
    }
    const found = liftOf(key, inside, outside);
    if (found) {
      out.push({ ...found, card });
    }
  }
  return out.sort((p, q) => q.inside - q.outside - (p.inside - p.outside));
}

const ruleKeys = (spec: FilterSpec, extra?: string): Set<string> =>
  new Set([...spec.rules.map(r => r.key), ...(extra ? [extra] : [])]);

/** Cards run far more often alongside this one, at its current filter, than in the lists without it. */
export function partners(pool: FilterPool, spec: FilterSpec, key: string): Lift[] {
  const rule = spec.rules.find(r => r.key === key);
  if (rule && isNone(rule)) {
    return [];
  }
  const lists = subset(pool, spec, key);
  const hit = (list: PoolList) => (rule ? passes(list, rule) : list.counts.has(key));
  return lift(
    pool,
    lists.filter(hit),
    lists.filter(list => !hit(list)),
    ruleKeys(spec, key)
  ).slice(0, PARTNERS);
}

/** What the filters (cards, finish or venue) make more common: these lists against the rest. */
export function rising(pool: FilterPool, spec: FilterSpec): Lift[] {
  if (!isFiltered(spec)) {
    return [];
  }
  const inside = subset(pool, spec);
  const kept = new Set(inside);
  const field = spec.rules.length ? scopeLists(pool, spec) : pool.lists;
  return lift(
    pool,
    inside,
    field.filter(list => !kept.has(list)),
    ruleKeys(spec)
  ).slice(0, RISING);
}

/** One choice in a card's menu. */
export interface MenuRow {
  allow: readonly number[];
  label: string;
  /** Share of the lists the other filters leave, 0 to 100. */
  pct: number;
  /** Lists the choice leaves; a row that leaves none greys out but stays. */
  lists: number;
  on: boolean;
}

/**
 * A card's menu rows. The rows come from the whole archetype, so they never change while the menu
 * is open: With it, each count run in two or more lists (when there are several), Without it.
 */
export function menuRows(pool: FilterPool, spec: FilterSpec, key: string): MenuRow[] {
  const all = copyTally(pool.lists, key);
  const counts = [1, 2, 3, 4].filter(k => all[k] >= ROW_MIN_LISTS);
  const choices: { allow: readonly number[]; label: string }[] = [{ allow: ANY, label: 'With it' }];
  if (counts.length > 1) {
    choices.push(...counts.map(k => ({ allow: [k], label: k === 4 ? '4 or more' : `Exactly ${k}` })));
  }
  if (all[0] >= ROW_MIN_LISTS) {
    choices.push({ allow: NONE, label: 'Without it' });
  }
  const lists = subset(pool, spec, key);
  const tally = copyTally(lists, key);
  const rule = spec.rules.find(r => r.key === key);
  return choices.map(choice => {
    const n = choice.allow.reduce((sum, k) => sum + tally[k], 0);
    return {
      ...choice,
      lists: n,
      pct: (100 * n) / Math.max(1, lists.length),
      on: Boolean(rule) && same(rule!.allow, choice.allow)
    };
  });
}

/**
 * "3 Night Stretcher", "No Moltres", "4+ Iono".
 * @param name - The card as the page labels it (see FilterPool.labels)
 */
export function ruleText(rule: CardRule, name = rule.card.name): string {
  if (isNone(rule)) {
    return `No ${name}`;
  }
  if (isAny(rule)) {
    return name;
  }
  return `${rule.allow.map(k => (k === 4 ? '4+' : k)).join(' or ')} ${name}`;
}

/** What a rule asks of its card, as its menu row says it: "With it", "Exactly 2", "Without it". */
export function ruleTag(rule: CardRule): string {
  if (isNone(rule)) {
    return 'Without it';
  }
  if (isAny(rule)) {
    return 'With it';
  }
  return rule.allow.map(k => (k === 4 ? '4 or more' : `Exactly ${k}`)).join(', ');
}

/** The mark on a filtered card's frame: + with it, − without, or the count. */
export function ruleBadge(rule: CardRule): string {
  if (isNone(rule)) {
    return '−';
  }
  if (isAny(rule)) {
    return '+';
  }
  return rule.allow.map(k => (k === 4 ? '4+' : `${k}×`)).join(' ');
}

/** A row in the card search. */
export interface SearchRow extends StripCard {
  /** "2 to 4 copies" for a staple whose count splits. */
  tag?: string;
  rule?: CardRule;
}

/** A group of search rows, with an optional heading. */
export interface SearchGroup {
  label?: string;
  rows: SearchRow[];
}

const copiesTag = (counts: readonly number[]): string =>
  `${counts[0]} to ${counts[counts.length - 1] === 4 ? '4+' : counts[counts.length - 1]} copies`;

/** Each card's share of the lists the other filters leave. Independent of the search text. */
export function sharesFor(pool: FilterPool, spec: FilterSpec): Map<string, number> {
  const shares = new Map<string, number>();
  const base = spec.rules.length ? null : subset(pool, spec);
  for (const key of pool.faces.keys()) {
    shares.set(key, runShare(base ?? subset(pool, spec, key), key));
  }
  return shares;
}

/**
 * The card search. Typed, every card whose name matches, most played first. Idle: the filtered
 * cards, then what the filters make more common, then every card, the staples whose count splits
 * first and the near-certain ones last.
 */
export function searchGroups(
  pool: FilterPool,
  spec: FilterSpec,
  query: string,
  shares: ReadonlyMap<string, number> = sharesFor(pool, spec)
): SearchGroup[] {
  const row = (key: string, extra: Partial<SearchRow> = {}): SearchRow => ({
    key,
    card: pool.faces.get(key)!,
    share: shares.get(key) ?? 0,
    rule: spec.rules.find(r => r.key === key),
    ...extra
  });
  const byShare = (keys: string[]) => keys.sort((a, b) => (shares.get(b) ?? 0) - (shares.get(a) ?? 0));
  const term = foldSearch(query.trim());
  if (term) {
    const hits = [...pool.faces].filter(([, card]) => foldSearch(card.name).includes(term)).map(([key]) => key);
    return hits.length > 0
      ? [
          {
            rows: byShare(hits)
              .slice(0, SEARCH_CAP)
              .map(key => row(key))
          }
        ]
      : [];
  }
  return idleGroups(pool, spec, { shares, row, byShare });
}

interface RowMaker {
  shares: ReadonlyMap<string, number>;
  row: (key: string, extra?: Partial<SearchRow>) => SearchRow;
  byShare: (keys: string[]) => string[];
}

function idleGroups(pool: FilterPool, spec: FilterSpec, { shares, row, byShare }: RowMaker): SearchGroup[] {
  const seen = new Set<string>();
  const take = (keys: string[]) => keys.filter(key => !seen.has(key) && Boolean(seen.add(key)));
  const scoped = scopeLists(pool, spec);
  const mine = take(spec.rules.map(r => r.key));
  const up = take(rising(pool, spec).map(l => l.key));
  const splits = splitters(pool, scoped);
  const counts = new Map(splits.map(s => [s.key, s.counts]));
  const split = take(byShare(splits.map(s => s.key)));
  const rest = take(byShare([...pool.faces.keys()]));
  const certain = (key: string) => (shares.get(key) ?? 0) >= CERTAIN_SHARE && runCounts(scoped, key).length < 2;
  const groups: SearchGroup[] = [
    { rows: mine.map(key => row(key)) },
    { label: 'More common in these lists', rows: up.map(key => row(key)) },
    {
      rows: [
        ...split.map(key => row(key, { tag: copiesTag(counts.get(key) ?? []) })),
        ...rest.filter(key => !certain(key)).map(key => row(key)),
        ...rest.filter(certain).map(key => row(key))
      ]
    }
  ];
  return groups.filter(g => g.rows.length > 0);
}

/**
 * The cards a filtered set of lists plays, as report items: inclusion and copy counts over these
 * lists, in the report's own order, with cards the report lacks after the rest. A card the report
 * has keeps the report's printing and type fields, so it lands in the same section and links to
 * the same page as it does unfiltered.
 * @param lists - The lists the filters leave
 * @param report - The report's cards, whose order and fields the result keeps
 */
export function poolItems(pool: FilterPool, lists: readonly PoolList[], report: readonly CardItem[]): CardItem[] {
  const total = lists.length;
  const rank = new Map(report.map((item, i) => [item, i]));
  const items: { item: CardItem; at: number }[] = [];
  for (const [key, card] of pool.faces) {
    const tally = new Map<number, number>();
    for (const list of lists) {
      const n = list.counts.get(key);
      if (n) {
        tally.set(n, (tally.get(n) ?? 0) + 1);
      }
    }
    const found = [...tally.values()].reduce((a, b) => a + b, 0);
    if (found > 0) {
      const face = reportFace(card, report);
      items.push({
        item: { ...face, ...poolStats(found, total, tally) },
        at: rank.get(face) ?? Number.MAX_SAFE_INTEGER
      });
    }
  }
  return items.sort((a, b) => a.at - b.at || b.item.pct - a.item.pct).map(entry => entry.item);
}

/** The report's own item for a list card (by canonical UID, then name), or the card as the list has it. */
function reportFace(card: ListCard, report: readonly CardItem[]): CardItem {
  const named = report.filter(item => item.name === card.name);
  const match = named.find(item => card.uid && item.uid === card.uid) ?? named[0];
  if (match) {
    return match;
  }
  return {
    name: card.name,
    set: card.set || undefined,
    number: card.number || undefined,
    uid: card.uid || undefined,
    category: card.category,
    found: 0,
    total: 0,
    pct: 0
  };
}

function poolStats(found: number, total: number, tally: ReadonlyMap<number, number>) {
  return {
    found,
    total,
    pct: (100 * found) / Math.max(1, total),
    dist: [...tally]
      .sort((a, b) => a[0] - b[0])
      .map(([copies, players]) => ({ copies, players, percent: (100 * players) / found }))
  };
}
