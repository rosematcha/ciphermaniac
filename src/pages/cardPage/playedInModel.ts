/**
 * Pure compute for the card page's "Played in" block: the archetypes that play
 * the card, each carrying its usage figures and the actual lists behind them,
 * best finish first. Kept free of Solid + DOM so it is unit-testable; the
 * component layers state and rendering on top.
 */
import type { ArchetypeUsageRow } from './model';
import type { ListRecord } from '../../lib/data/lists';
import { normalizeArchetypeName } from '../../../shared/cardUtils.js';
import type { CardDistributionEntry, CardItem } from '../../types';

/** The finish tiers the block offers; every tag is one the producers emit. */
export const FINISH_OPTIONS: { value: string; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'top50', label: 'Top 50%' },
  { value: 'top25', label: 'Top 25%' },
  { value: 'winner', label: 'Winners' }
];

/** Archetype rows shown before the block folds. */
export const VISIBLE_GROUPS = 6;
/** The fold only happens when it hides at least this many, so seven rows never fold away one. */
export const MIN_HIDDEN_GROUPS = 5;
/** Lists shown per archetype before its own "Show more". */
export const LISTS_PER_GROUP = 3;
export const LISTS_PER_GROUP_MORE = 10;

/** A list that plays the card, with the copies it runs. */
export interface CardList {
  record: ListRecord;
  copies: number;
}

/** One archetype's row in the block. */
export interface PlayedInGroup {
  usage: ArchetypeUsageRow;
  /** Copy-count buckets with at least one deck, as the usage index reports them. */
  dist: CardDistributionEntry[];
  modal: CardDistributionEntry | null;
  /** Lists in the current finish tier, best finish first. Empty without an index or before it loads. */
  lists: CardList[];
  /** The archetype's lists in the tier that skip the card, best finish first. */
  without: CardList[];
  /** How many lists the group ranks by: those in the finish tier running the card, or at the picked count. */
  count: number;
}

/** Every list in the report with the copies of the card it runs, 0 when it skips the card. */
export function listsForCard(records: readonly ListRecord[], uid: string | null): CardList[] {
  if (!uid) {
    return [];
  }
  return records.map(record => ({
    record,
    copies: record.uids.has(uid)
      ? record.cards.reduce((sum, card) => (card.uid === uid ? sum + card.count : sum), 0)
      : 0
  }));
}

/** One copy count's decks. */
export interface CopyRow {
  copies: number;
  decks: number;
}

/** Played in at least half the decks, so skipping the card is a choice worth a 0× row. */
export function normallyPlayed(item: Pick<CardItem, 'found' | 'total'>): boolean {
  return item.total > 0 && item.found * 2 >= item.total;
}

/**
 * The card's decks by copy count, 0× first when asked for and some decks skip
 * it. Shares are over `item.total`, so with 0× the rows add up to every deck.
 */
export function copyRows(item: Pick<CardItem, 'dist' | 'found' | 'total'>, withZero: boolean): CopyRow[] {
  const rows = (item.dist ?? []).flatMap(entry =>
    entry.copies !== undefined && (entry.players ?? 0) > 0 ? [{ copies: entry.copies, decks: entry.players ?? 0 }] : []
  );
  const skipped = item.total - item.found;
  return withZero && skipped > 0 ? [{ copies: 0, decks: skipped }, ...rows] : rows;
}

/** Over this share of decks, 0× would swamp the bar, so the bar shows only the decks that run the card. */
const ZERO_BAR_CAP = 30;

/** The rows a bar draws: all of them, unless 0× is over the cap. */
export function barRows(rows: CopyRow[], total: number): CopyRow[] {
  return rows.filter(row => row.copies > 0 || 100 * row.decks <= ZERO_BAR_CAP * total);
}

export function inFinish(record: ListRecord, finish: string): boolean {
  return finish === 'all' || record.tags.has(finish);
}

/** Best finish first: known placements ascend, bigger fields break ties, unknown placements last. */
export function compareFinish(a: ListRecord, b: ListRecord): number {
  const placementGap = (a.placement || Number.MAX_SAFE_INTEGER) - (b.placement || Number.MAX_SAFE_INTEGER);
  return placementGap || fieldSize(b) - fieldSize(a) || eventDate(b).localeCompare(eventDate(a));
}

const fieldSize = (record: ListRecord): number => record.event?.players ?? 0;
const eventDate = (record: ListRecord): string => record.event?.date ?? '';

function distOf(row: ArchetypeUsageRow): { dist: CardDistributionEntry[]; modal: CardDistributionEntry | null } {
  const dist: CardDistributionEntry[] = [];
  let modal: CardDistributionEntry | null = null;
  for (const entry of row.item.dist ?? []) {
    if (entry.copies === undefined || !((entry.players ?? 0) > 0)) {
      continue;
    }
    dist.push(entry);
    if (modal === null || (entry.players ?? 0) > (modal.players ?? 0)) {
      modal = entry;
    }
  }
  return { dist, modal };
}

/** The finish tier's lists, by normalized archetype name. */
function listsByArchetype(lists: readonly CardList[], finish: string): Map<string, CardList[]> {
  const byArchetype = new Map<string, CardList[]>();
  for (const list of lists) {
    if (!inFinish(list.record, finish)) {
      continue;
    }
    const key = normalizeArchetypeName(list.record.archetype);
    const bucket = byArchetype.get(key);
    if (bucket) {
      bucket.push(list);
    } else {
      byArchetype.set(key, [list]);
    }
  }
  return byArchetype;
}

/** The group's lists at a copy count: every list running the card for null, the ones skipping it for 0. */
export function listsAt(group: Pick<PlayedInGroup, 'lists' | 'without'>, copies: number | null): CardList[] {
  if (copies === null) {
    return group.lists;
  }
  return copies === 0 ? group.without : group.lists.filter(list => list.copies === copies);
}

/**
 * How many lists the group ranks by: its lists in the finish tier, or with a
 * copy count picked, its lists at that count (its decks at that count, from the
 * usage split, until the list index loads). 0 counts only where the archetype
 * normally plays the card.
 */
function groupCount(group: PlayedInGroup, finish: string, copies: number | null, listed: boolean): number {
  if (copies === null) {
    return group.usage.listCounts?.[finish] ?? group.lists.length;
  }
  const { item } = group.usage;
  if (copies === 0 && !normallyPlayed(item)) {
    return 0;
  }
  return listed ? listsAt(group, copies).length : (copyRows(item, true).find(row => row.copies === copies)?.decks ?? 0);
}

/**
 * Join usage rows to their lists and rank them. With list counts (from the
 * usage index, or else from the list index), archetypes rank by how many of
 * their lists sit in the finish tier, or at the picked copy count; without
 * either (a snapshot, an event built before `lists.json`), by how many decks
 * run the card, so a large deck's high count outweighs a tiny deck's high rate.
 * @param rows - Usage rows for the card (from cardUsage.json)
 * @param lists - Every list in the report (see listsForCard), or null when there is no index (or it has not loaded)
 * @param finish - A {@link FINISH_OPTIONS} value
 * @param copies - A copy count to rank and filter by, or null for every list running the card
 */
export function buildPlayedInGroups(
  rows: readonly ArchetypeUsageRow[],
  lists: readonly CardList[] | null,
  finish: string,
  copies: number | null = null
): PlayedInGroup[] {
  const byArchetype = listsByArchetype(lists ?? [], finish);
  const counted = lists !== null || copies !== null || rows.some(row => row.listCounts);
  const groups: PlayedInGroup[] = [];
  for (const usage of rows) {
    const mine = (byArchetype.get(normalizeArchetypeName(usage.entry.name)) ?? []).sort((a, b) =>
      compareFinish(a.record, b.record)
    );
    const running = mine.filter(list => list.copies > 0);
    const group = {
      usage,
      ...distOf(usage),
      lists: running,
      without: mine.filter(list => list.copies === 0),
      count: 0
    };
    group.count = groupCount(group, finish, copies, lists !== null);
    if (!counted || group.count > 0) {
      groups.push(group);
    }
  }
  const found = (g: PlayedInGroup) => g.usage.item.found ?? 0;
  const pct = (g: PlayedInGroup) => g.usage.item.pct ?? 0;
  if (counted) {
    return groups.sort((a, b) => b.count - a.count || found(b) - found(a));
  }
  return groups.sort((a, b) => found(b) - found(a) || pct(b) - pct(a));
}

/** How many groups to show when folded: all of them unless the fold hides enough to be worth it. */
export function foldedCount(total: number): number {
  return total < VISIBLE_GROUPS + MIN_HIDDEN_GROUPS ? total : VISIBLE_GROUPS;
}

/**
 * True when the whole report is one event, so naming it per row says nothing.
 * Judged on every list in the report, not the card's: a niche card played
 * twice at one weekly still needs its rows to say where.
 */
export function singleEvent(records: readonly ListRecord[]): boolean {
  const firstId = records[0]?.event?.id ?? '';
  for (const record of records) {
    if ((record.event?.id ?? '') !== firstId) {
      return false;
    }
  }
  return true;
}
