/**
 * The global search box's index and ranking, as pure functions.
 *
 * Entries from every searchable surface (archetypes, cards, pages, players,
 * tournaments) are flattened into one list with pre-folded match keys, then
 * ranked in tiers: exact key, label prefix, label word-start, substring. When
 * none of those match, a typo pass allows an edit or two per long word. No
 * Solid, no DOM, no fetching. The box is on every page, so it loads this module
 * after the page has.
 * @module lib/globalSearch
 */

import type { ArchivePayload } from '../../shared/data/archive';
import { getCanonicalCardFromData, itemUid, type SynonymDatabase } from '../../shared/data/cardIdentity';
import type { PlayerIndexSlimEntry } from '../../shared/playerTypes';
import { ONLINE_META_NAME, tournamentDate } from '../../shared/data/tournamentKeys';
import { formatScopeKey, type FormatsIndexEntry } from '../../shared/formats/registry';
import { prefixWithinEdits, tooManyMissing } from '../utils/editDistance';
import { foldSearch } from '../utils/searchFold';
import { formatPercent, nameFromTournamentKey, shortDate } from './format';
import { reportName } from './reportName';
import { scopeHref } from './scopeUrl';
import { SITE_PAGES } from './sitePages';
import { dateFormatter } from '../../shared/data/dateFormat';
import type { ArchetypeIndexEntry, CardItem } from '../types';

export type SearchKind = 'archetype' | 'card' | 'page' | 'player' | 'tournament';

/** Kind order within a tier. */
const KIND_PRIORITY: Record<SearchKind, number> = { archetype: 0, card: 1, page: 2, player: 3, tournament: 4 };

interface BaseEntry {
  label: string;
  sublabel: string;
  href: string;
  /** Pre-folded strings a query word can match exactly or as a substring. */
  keys: string[];
  /** Folded label, for the prefix tier. */
  labelFold: string;
  /** Folded label words, for the word-start tier; a page's other names join them. */
  labelWords: string[];
  /** Folded label with spaces and punctuation removed, so "pokepad" finds "Poké Pad". */
  compact: string;
  /** Prominence within its kind; higher ranks first. */
  weight: number;
}

export type SearchEntry = BaseEntry &
  (
    | { kind: 'archetype'; icons: string[] }
    | { kind: 'card'; set: string; number: string }
    | { kind: 'page' | 'player' }
    | { kind: 'tournament'; tournament: string; date: string }
  );

/** The archive, with the synonyms that match its cards to a scope's own prints. */
export interface SearchArchive {
  payload: ArchivePayload;
  synonyms: SynonymDatabase;
}

type FormatRow = Pick<FormatsIndexEntry, 'id' | 'label'>;

export interface SearchSources {
  cards?: readonly CardItem[] | null;
  archetypes?: readonly ArchetypeIndexEntry[] | null;
  players?: readonly PlayerIndexSlimEntry[] | null;
  /** Tournament keys, most recent first. */
  tournaments?: readonly string[] | null;
  /** The published formats; Standard joins them. */
  formats?: readonly FormatRow[] | null;
  /** Past cards and archetypes; the ones missing from `cards` and `archetypes` join the results. */
  archive?: SearchArchive | null;
}

/** 1 exact key, 2 label prefix, 3 label word-start, 4 substring, 5 within a typo or two. */
export type SearchTier = 1 | 2 | 3 | 4 | 5;

export interface SearchHit {
  entry: SearchEntry;
  tier: SearchTier;
}

export interface SearchGroup {
  kind: SearchKind;
  hits: SearchHit[];
}

export interface SearchResults {
  groups: SearchGroup[];
  /** Every hit in display order (groups concatenated), for keyboard movement. */
  hits: SearchHit[];
}

export interface SearchLimits {
  perKind: number;
  total: number;
}

const DEFAULT_LIMITS: SearchLimits = { perKind: 5, total: 20 };

function splitWords(folded: string): string[] {
  return folded.match(/[\p{L}\p{N}]+/gu) ?? [];
}

interface BaseInput {
  label: string;
  sublabel: string;
  href: string;
  extraKeys: string[];
  weight: number;
}

function base({ label, sublabel, href, extraKeys, weight }: BaseInput): BaseEntry {
  const labelFold = foldSearch(label);
  const labelWords = splitWords(labelFold);
  const compact = labelWords.join('');
  const keys = [labelFold, ...extraKeys.map(foldSearch)];
  return {
    label,
    sublabel,
    href,
    keys: keys.includes(compact) ? keys : [...keys, compact],
    labelFold,
    labelWords,
    compact,
    weight
  };
}

function archetypeEntries(
  list: readonly Pick<ArchetypeIndexEntry, 'name' | 'label' | 'percent' | 'icons'>[]
): SearchEntry[] {
  return list.map(a => ({
    ...base({
      label: a.label || a.name,
      sublabel: a.percent === null ? '' : formatPercent(a.percent),
      href: `/archetypes/${encodeURIComponent(a.name)}`,
      extraKeys: [a.name.replace(/_/g, ' ')],
      weight: a.percent ?? 0
    }),
    kind: 'archetype',
    icons: a.icons ?? []
  }));
}

function cardEntry(item: Pick<CardItem, 'name' | 'set' | 'number' | 'pct'>): SearchEntry | null {
  if (!item.set || item.number === undefined || item.number === null) {
    return null;
  }
  const { set } = item;
  const number = String(item.number);
  return {
    ...base({
      label: item.name,
      sublabel: `${set} ${number}`,
      href: `/cards/${encodeURIComponent(set)}/${encodeURIComponent(number)}`,
      extraKeys: [`${set} ${number}`, `${set}/${number}`, `${set}${number}`],
      weight: item.pct
    }),
    kind: 'card',
    set,
    number
  };
}

function playerEntries(list: readonly PlayerIndexSlimEntry[]): SearchEntry[] {
  return list.map(p => ({
    ...base({
      label: p.name,
      sublabel: `${p.eventCount} ${p.eventCount === 1 ? 'event' : 'events'}`,
      href: `/players/${encodeURIComponent(p.playerId)}`,
      extraKeys: [],
      weight: p.eventCount
    }),
    kind: 'player'
  }));
}

function tournamentEntries(keys: readonly string[]): SearchEntry[] {
  return keys.map((key, i) => {
    const date = tournamentDate(key);
    return {
      ...base({
        label: nameFromTournamentKey(key),
        sublabel: date ? dateFormatter({ year: 'numeric', month: 'long', day: 'numeric' }).format(date) : '',
        href: scopeHref(key),
        extraKeys: [key],
        weight: -i
      }),
      kind: 'tournament',
      tournament: key,
      date: date ? shortDate(date) : ''
    };
  });
}

/** Each format opens home in its scope. Events that match as well come first, so "worlds" is the latest Worlds. */
function formatEntries(formats: readonly FormatRow[]): SearchEntry[] {
  const entry = (label: string, id: string, tournament: string): SearchEntry => ({
    ...base({ label, sublabel: '', href: scopeHref(tournament), extraKeys: [id], weight: -1000 }),
    kind: 'tournament',
    tournament,
    date: 'Format'
  });
  return [
    // The online meta is the site's current Standard, though its own name never says so.
    entry('Standard', 'standard', ONLINE_META_NAME),
    ...formats.map(({ id, label }) => entry(label, id, formatScopeKey(id)))
  ];
}

/** The site's own pages and tools, listed in the code rather than loaded. */
export const PAGE_ENTRIES: readonly SearchEntry[] = SITE_PAGES.map(({ href, name, words = '' }, i) => {
  const entry = base({ label: name, sublabel: '', href, extraKeys: [], weight: -i });
  return { ...entry, labelWords: [...entry.labelWords, ...splitWords(words)], kind: 'page' };
});

/** Ranks a past entry below every current one in its tier: current weights are never negative. */
const PAST_WEIGHT = -1000;

/** When a major last had it, or the format that does. */
function whereSeen(events: readonly string[], row: { open: number; last?: number }): string {
  if (row.last === undefined) {
    return reportName(events[row.open]);
  }
  const date = tournamentDate(events[row.last]);
  return date ? `last major ${dateFormatter({ month: 'short', year: 'numeric' }).format(date)}` : '';
}

/** Entries for the archived cards and archetypes the scope's own lists lack. */
function pastEntries({ payload, synonyms }: SearchArchive, scope: SearchSources): SearchEntry[] {
  const asPast = (entry: SearchEntry, row: { open: number; pct: number; last?: number }): SearchEntry => ({
    ...entry,
    sublabel: [entry.sublabel, whereSeen(payload.events, row)].filter(Boolean).join(' · '),
    weight: PAST_WEIGHT + row.pct
  });
  // The archive names a card by today's print and a deck by its event slug; a scope may use an
  // older print, and other letter case.
  const prints = new Set((scope.cards ?? []).map(card => getCanonicalCardFromData(synonyms, itemUid(card))));
  const slugs = new Set((scope.archetypes ?? []).map(archetype => archetype.name.toLowerCase()));
  const archetypes = payload.archetypes
    .filter(row => !slugs.has(row.name.toLowerCase()))
    .flatMap(row => archetypeEntries([{ ...row, percent: null }]).map(entry => asPast(entry, row)));
  const cards = payload.cards
    .filter(row => !prints.has(itemUid(row)))
    .flatMap(row => {
      const entry = cardEntry(row);
      return entry ? [asPast(entry, row)] : [];
    });
  return [...archetypes, ...cards];
}

/**
 * Flatten every loaded source into one searchable list. Missing sources are
 * skipped, so a partially loaded index still searches what it has.
 * @param sources - Whatever indices have loaded so far
 * @returns Entries with pre-folded keys
 */
export function buildSearchIndex(sources: SearchSources): SearchEntry[] {
  const entries = archetypeEntries(sources.archetypes ?? []);
  for (const item of sources.cards ?? []) {
    const entry = cardEntry(item);
    if (entry) {
      entries.push(entry);
    }
  }
  return entries.concat(
    sources.archive ? pastEntries(sources.archive, sources) : [],
    playerEntries(sources.players ?? []),
    sources.formats ? formatEntries(sources.formats) : [],
    tournamentEntries(sources.tournaments ?? [])
  );
}

function wordTier(entry: SearchEntry, word: string): SearchTier | null {
  if (entry.keys.includes(word)) {
    return 1;
  }
  if (entry.labelFold.startsWith(word)) {
    return 2;
  }
  if (entry.labelWords.some(w => w.startsWith(word))) {
    return 3;
  }
  // The few pages match whole words or their starts, so "ca" can't list Event Locator.
  return entry.kind !== 'page' && entry.keys.some(k => k.includes(word)) ? 4 : null;
}

/** Edits a query word may carry: none under five letters, one up to eight, two from nine. */
function editBudget(word: string): number {
  if (word.length >= 9) {
    return 2;
  }
  return word.length >= 5 ? 1 : 0;
}

function typoTier(entry: SearchEntry, word: string): SearchTier | null {
  const budget = editBudget(word);
  // A name's words hold only its own letters; a page also answers to other words.
  if (!budget || (entry.kind !== 'page' && tooManyMissing(word, entry.compact, budget))) {
    return null;
  }
  // Matching the start of a word covers a reader still typing it.
  const near = (candidate: string) => prefixWithinEdits(word, candidate, budget);
  return entry.labelWords.some(near) || near(entry.compact) ? 5 : null;
}

type WordMatcher = (entry: SearchEntry, word: string) => SearchTier | null;

const strictWord: WordMatcher = wordTier;
const lenientWord: WordMatcher = (entry, word) => wordTier(entry, word) ?? typoTier(entry, word);

/** Tier of the whole query: an exact key wins outright, else the weakest word's tier. */
function entryTier(
  entry: SearchEntry,
  phrase: string,
  words: readonly string[],
  matchWord: WordMatcher
): SearchTier | null {
  if (entry.keys.includes(phrase)) {
    return 1;
  }
  let worst: SearchTier = 1;
  for (const word of words) {
    const tier = matchWord(entry, word);
    if (tier === null) {
      return null;
    }
    if (tier > worst) {
      worst = tier;
    }
  }
  return worst;
}

function compareHits(a: SearchHit, b: SearchHit): number {
  return (
    a.tier - b.tier ||
    KIND_PRIORITY[a.entry.kind] - KIND_PRIORITY[b.entry.kind] ||
    b.entry.weight - a.entry.weight ||
    a.entry.label.localeCompare(b.entry.label) ||
    a.entry.href.localeCompare(b.entry.href)
  );
}

/** Keep only the best per-kind candidates, preserving input order for ties. */
function retainHit(bucket: SearchHit[], hit: SearchHit, limit: number): void {
  let position = bucket.length;
  while (position > 0 && compareHits(hit, bucket[position - 1]) < 0) {
    position--;
  }
  if (position >= limit) {
    return;
  }
  bucket.splice(position, 0, hit);
  bucket.splice(limit);
}

/** Cap and group the retained candidates in one scan, then flatten display order. */
function groupHits(sorted: readonly SearchHit[], total: number): SearchResults {
  const groups = new Map<SearchKind, SearchGroup>();
  let count = 0;
  for (const hit of sorted) {
    if (count >= total) {
      break;
    }
    const group = groups.get(hit.entry.kind) ?? { kind: hit.entry.kind, hits: [] };
    group.hits.push(hit);
    groups.set(hit.entry.kind, group);
    count++;
  }
  const ordered = [...groups.values()];
  return { groups: ordered, hits: ordered.flatMap(group => group.hits) };
}

interface ParsedQuery {
  phrase: string;
  words: readonly string[];
}

function collectHits(
  index: readonly SearchEntry[],
  query: ParsedQuery,
  matchWord: WordMatcher,
  perKind: number
): SearchHit[] {
  const buckets: SearchHit[][] = [[], [], [], [], []];
  for (const entry of index) {
    const tier = entryTier(entry, query.phrase, query.words, matchWord);
    if (tier !== null) {
      retainHit(buckets[KIND_PRIORITY[entry.kind]], { entry, tier }, perKind);
    }
  }
  return buckets.flat();
}

/**
 * Rank the index against a query in tiers, then kind, then prominence. Typo
 * matches are a fallback: they are looked for only when nothing matches as
 * typed, so a real match is never crowded by near misses.
 * @param index - From {@link buildSearchIndex}
 * @param query - Raw input text
 * @param limits - Per-kind and total caps
 * @returns Grouped hits plus the flat display order
 */
export function searchTiered(
  index: readonly SearchEntry[],
  query: string,
  limits: SearchLimits = DEFAULT_LIMITS
): SearchResults {
  const phrase = foldSearch(query.trim()).replace(/\s+/g, ' ');
  const words = splitWords(phrase);
  if (!words.length || !(limits.perKind > 0)) {
    return { groups: [], hits: [] };
  }
  const perKind = Math.ceil(limits.perKind);
  const parsed = { phrase, words };
  const exact = collectHits(index, parsed, strictWord, perKind);
  const retained = exact.length ? exact : collectHits(index, parsed, lenientWord, perKind);
  return groupHits(retained.sort(compareHits), limits.total);
}
