/**
 * Pure compute for the archetype page's Lists tab: which cards in a list are
 * unusual for the archetype, which lists are the same 60, which real 60s are
 * pinned as its standard lists, and which cards the tech filter offers. Kept
 * free of Solid and the DOM so it is unit-testable.
 */
import { compareFinish } from '../cardPage/playedInModel';
import type { ListCard, ListRecord } from '../../lib/data/lists';
import { type ListCredit, listKey } from '../../../shared/data/reports/standardLists';

/** Where a list was played. Online lists come from the rolling window; live ones from majors. */
export type Venue = 'online' | 'live';

/** One published list of the archetype, tagged with its source. */
export interface ArchetypeList {
  /** Unique across every source merged into the tab. */
  key: string;
  record: ListRecord;
  /** Tournament key of the index it came from, which `record.id` numbers. */
  source: string;
  venue: Venue;
  /** From a source beside the scope's own report: a recent major on the online scope. */
  secondary?: true;
}

/**
 * Share of slots marked. A slot (a card at a count) is marked when fewer of the
 * archetype's lists run it than this percentile of all its slots, so a tight
 * archetype and a loose one both mark about a quarter of what varies.
 */
export const MARK_PERCENTILE = 25;
const MIN_BAR = 5;
const MAX_BAR = 60;

/** Tech filter candidates: cards in this band of the archetype's lists. */
const TECH_MIN_SHARE = 3;
const TECH_MAX_SHARE = 90;
const TECH_CAP = 18;

const BASIC_ENERGY = /^(Basic )?(Grass|Fire|Water|Lightning|Psychic|Fighting|Darkness|Metal|Fairy) Energy$/;

/** Basic energy counts swing with the rest of the deck, so they are never marked or offered as techs. */
export function isBasicEnergy(name: string): boolean {
  return BASIC_ENERGY.test(name);
}

/** What two printings must share to be one card here: the canonical UID, or the name without synonyms. */
export const cardIdentity = (card: ListCard, record: ListRecord): string =>
  record.canonicalIdentityAvailable === false ? card.name : card.uid || card.name;

const pairKey = (name: string, count: number): string => `${name}|${count}`;

/**
 * The list's cards with printings of the same card folded together: 2 PAL Iono
 * and 2 PAF Iono are one 4-of Iono. The first printing stands in for the art.
 */
export function mergedCards(record: ListRecord): ListCard[] {
  const byIdentity = new Map<string, ListCard>();
  for (const card of record.cards) {
    const identity = cardIdentity(card, record);
    const seen = byIdentity.get(identity);
    byIdentity.set(identity, seen ? { ...seen, count: seen.count + card.count } : card);
  }
  return [...byIdentity.values()];
}

/** How common each card, and each card at each count, is across an archetype's lists. */
export interface SlotStats {
  /** Percent of lists running the canonical identity (or fallback name) at exactly this count. */
  pairShare: (identity: string, count: number) => number;
  /** Percent of lists running the canonical identity (or fallback name) at all. */
  nameShare: (identity: string) => number;
  /** Slots under this percent are marked. */
  bar: number;
  /** Cards so widely run that skipping one is a slot under the bar, with a printing to show. */
  staples: { identity: string; card: ListCard; share: number }[];
}

function countBy(lists: readonly ArchetypeList[]): {
  names: Map<string, number>;
  pairs: Map<string, number>;
  faces: Map<string, ListCard>;
} {
  const names = new Map<string, number>();
  const pairs = new Map<string, number>();
  const faces = new Map<string, ListCard>();
  for (const { record } of lists) {
    for (const card of mergedCards(record)) {
      const identity = cardIdentity(card, record);
      names.set(identity, (names.get(identity) ?? 0) + 1);
      if (!faces.has(identity)) {
        faces.set(identity, card);
      }
      const key = pairKey(identity, card.count);
      pairs.set(key, (pairs.get(key) ?? 0) + 1);
    }
  }
  return { names, pairs, faces };
}

function percentileBar(shares: number[], percentile: number): number {
  if (shares.length === 0) {
    return MAX_BAR;
  }
  shares.sort((a, b) => a - b);
  const at = shares[Math.min(shares.length - 1, Math.floor((percentile / 100) * shares.length))];
  return Math.max(MIN_BAR, Math.min(MAX_BAR, Math.round(at)));
}

/**
 * Slot statistics over every list of the archetype. The bar is taken over all
 * slots (not distinct ones), so the cards everyone plays pull it up and the
 * marks land on what genuinely varies.
 * @param lists - Every list of the archetype, before any filter
 * @param percentile - Share of slots to mark
 */
export function slotStats(lists: readonly ArchetypeList[], percentile = MARK_PERCENTILE): SlotStats {
  const total = lists.length || 1;
  const { names, pairs, faces } = countBy(lists);
  const pairShare = (identity: string, count: number) => (100 * (pairs.get(pairKey(identity, count)) ?? 0)) / total;
  const nameShare = (identity: string) => (100 * (names.get(identity) ?? 0)) / total;
  const shares: number[] = [];
  for (const { record } of lists) {
    for (const card of mergedCards(record)) {
      if (!isBasicEnergy(card.name)) {
        shares.push(pairShare(cardIdentity(card, record), card.count));
      }
    }
  }
  const bar = percentileBar(shares, percentile);
  const staples = [...faces]
    .map(([identity, card]) => ({ identity, card, share: 100 - nameShare(identity) }))
    .filter(s => s.share > 0 && s.share < bar && !isBasicEnergy(s.card.name));
  return { pairShare, nameShare, bar, staples };
}

/** A marked slot: the card as the list runs it and how many lists share that exact slot. */
export interface OddSlot {
  card: ListCard;
  share: number;
  /** The list skips a card most lists run; `card.count` is 0. */
  absent?: true;
}

/**
 * The list's marked slots, rarest first. A common card at an unusual count is
 * marked too, and so is a staple the list skips, as a slot at 0 copies.
 */
export function oddSlots(record: ListRecord, stats: SlotStats): OddSlot[] {
  const cards = mergedCards(record);
  const runs = new Set(cards.map(card => cardIdentity(card, record)));
  const odd: OddSlot[] = cards
    .filter(card => !isBasicEnergy(card.name))
    .map(card => ({ card, share: stats.pairShare(cardIdentity(card, record), card.count) }))
    .filter(slot => slot.share < stats.bar);
  const skipped: OddSlot[] = stats.staples
    .filter(staple => !runs.has(staple.identity))
    .map(staple => ({ card: { ...staple.card, count: 0 }, share: staple.share, absent: true }));
  return [...odd, ...skipped].sort((a, b) => a.share - b.share);
}

/** Lists that are the same 60, card for card and count for count. */
export interface Same60Group {
  /** The best finish among them. */
  face: ArchetypeList;
  /** Everyone else who ran it, best finish first. */
  others: ArchetypeList[];
}

// Filtering keeps the same immutable records, so each deck needs sorting only once.
const signatures = new WeakMap<ListRecord, string>();

function signature(record: ListRecord): string {
  const cached = signatures.get(record);
  if (cached !== undefined) {
    return cached;
  }
  const key = mergedCards(record)
    .map(card => pairKey(cardIdentity(card, record), card.count))
    .sort()
    .join(';');
  signatures.set(record, key);
  return key;
}

const byFinish = (a: ArchetypeList, b: ArchetypeList): number => compareFinish(a.record, b.record);

/** Collapse identical 60s into one group each, best face first. */
export function collapseSame60(lists: readonly ArchetypeList[]): Same60Group[] {
  const bySignature = new Map<string, ArchetypeList[]>();
  for (const list of lists) {
    const key = signature(list.record);
    const bucket = bySignature.get(key);
    if (bucket) {
      bucket.push(list);
    } else {
      bySignature.set(key, [list]);
    }
  }
  return [...bySignature.values()]
    .map(group => {
      const [face, ...others] = group.sort(byFinish);
      return { face, others };
    })
    .sort((a, b) => byFinish(a.face, b.face));
}

/** Whether two lists are the same 60, card for card and count for count. */
export const isSame60 = (a: ListRecord, b: ListRecord): boolean => signature(a) === signature(b);

/** A finish worth pinning: top 64 in person, top 4 online. */
const PIN_CUT: Record<Venue, number> = { live: 64, online: 4 };
const VENUE_RANK: Record<Venue, number> = { live: 0, online: 1 };

// Each record's cards by identity, worked out once: the standard lists read them many times over.
const slotCache = new WeakMap<ListRecord, Map<string, number>>();

function slots(record: ListRecord): Map<string, number> {
  let cached = slotCache.get(record);
  if (!cached) {
    cached = new Map(mergedCards(record).map(card => [cardIdentity(card, record), card.count]));
    slotCache.set(record, cached);
  }
  return cached;
}

/** The count most lists run, from lists-per-count; a tie goes to the smaller count, as in src/lib/deckCost. */
function modal(byCount: ReadonlyMap<number, number>): number {
  let best = 0;
  let most = 0;
  for (const [count, n] of byCount) {
    if (n > most || (n === most && count < best)) {
      best = count;
      most = n;
    }
  }
  return best;
}

/**
 * Each card in at least half the lists at the count most of them run: the
 * typical list the page header prices (src/lib/deckCost).
 */
function typicalCounts(lists: readonly ArchetypeList[]): Map<string, number> {
  const byCard = new Map<string, Map<number, number>>();
  const runs = new Map<string, number>();
  for (const { record } of lists) {
    for (const [identity, count] of slots(record)) {
      let byCount = byCard.get(identity);
      if (!byCount) {
        byCount = new Map();
        byCard.set(identity, byCount);
      }
      byCount.set(count, (byCount.get(count) ?? 0) + 1);
      runs.set(identity, (runs.get(identity) ?? 0) + 1);
    }
  }
  const typical = new Map<string, number>();
  for (const [identity, byCount] of byCard) {
    if (2 * (runs.get(identity) ?? 0) >= lists.length) {
      typical.set(identity, modal(byCount));
    }
  }
  return typical;
}

/** Copies the list is away from the typical list, adds and cuts both counted. */
function distance(record: ListRecord, typical: ReadonlyMap<string, number>): number {
  const own = slots(record);
  let off = 0;
  for (const [identity, count] of own) {
    off += Math.abs(count - (typical.get(identity) ?? 0));
  }
  for (const [identity, count] of typical) {
    off += own.has(identity) ? 0 : count;
  }
  return off;
}

/** Splits worth a standard list: cards run by this band of lists, in percent. */
const SPLIT_MIN = 10;
const SPLIT_MAX = 90;
/** Standard lists beyond the typical one. */
const MAX_SPLITS = 3;
/** A split's list must be within this many copies of what its side typically runs. */
const SPLIT_REACH = 6;

/** A complete 60 with a finish worth pinning. */
const isStrong = (list: ArchetypeList): boolean =>
  list.record.placement > 0 &&
  list.record.placement <= PIN_CUT[list.venue] &&
  list.record.cards.reduce((sum, card) => sum + card.count, 0) === 60;

/** The strong finish closest to a typical list: in person first on a tie, then the better finish. */
function closest(
  strong: readonly ArchetypeList[],
  typical: ReadonlyMap<string, number>
): { list: ArchetypeList; off: number } | null {
  let best: { list: ArchetypeList; off: number } | null = null;
  for (const list of strong) {
    const off = distance(list.record, typical);
    if (
      !best ||
      (off - best.off || VENUE_RANK[list.venue] - VENUE_RANK[best.list.venue] || byFinish(list, best.list)) < 0
    ) {
      best = { list, off };
    }
  }
  return best;
}

/** Cards many lists run and many don't, the most even split first. */
function splitCards(lists: readonly ArchetypeList[]): string[] {
  const runs = new Map<string, number>();
  for (const { record } of lists) {
    for (const identity of slots(record).keys()) {
      runs.set(identity, (runs.get(identity) ?? 0) + 1);
    }
  }
  const total = lists.length;
  const minority = (n: number) => Math.min(n, total - n);
  return [...runs]
    .filter(([identity, n]) => {
      const share = (100 * n) / total;
      // An identity is a UID (name::set::number) or a bare name.
      return share >= SPLIT_MIN && share <= SPLIT_MAX && !isBasicEnergy(identity.split('::')[0]);
    })
    .sort((a, b) => minority(b[1]) - minority(a[1]))
    .map(([identity]) => identity);
}

const runsCard = (list: ArchetypeList, identity: string): boolean => slots(list.record).has(identity);

/**
 * The archetype's standard lists, each a real 60 with everyone else who ran
 * it. First the strong finish closest to the typical list, then one per big
 * split: the closest strong finish among the lists on the other side of the
 * typical list. Each is a different 60, close to what its side runs.
 */
export function standardGroups(lists: readonly ArchetypeList[]): Same60Group[] {
  let groups = standardCache.get(lists);
  if (!groups) {
    groups = pickStandard(lists);
    standardCache.set(lists, groups);
  }
  return groups;
}

// One pick per loaded set of lists: clearing a filter shows them again without redoing the work.
const standardCache = new WeakMap<readonly ArchetypeList[], Same60Group[]>();

function pickStandard(lists: readonly ArchetypeList[]): Same60Group[] {
  const strong = lists.filter(isStrong);
  const typical = typicalCounts(lists);
  const main = closest(strong, typical);
  if (!main) {
    return [];
  }
  const picks = [main.list];
  for (const identity of splitCards(lists)) {
    if (picks.length > MAX_SPLITS) {
      break;
    }
    const onSide = (list: ArchetypeList) => runsCard(list, identity) !== typical.has(identity);
    const fresh = strong.filter(list => onSide(list) && !picks.some(pick => isSame60(pick.record, list.record)));
    const side = fresh.length > 0 ? closest(fresh, typicalCounts(lists.filter(onSide))) : null;
    if (side && side.off <= SPLIT_REACH) {
      picks.push(side.list);
    }
  }
  return picks.map(face => ({
    face,
    others: lists.filter(list => list !== face && isSame60(list.record, face.record)).sort(byFinish)
  }));
}

/**
 * Credit a standard list to the earliest top 8 with its exact 60, the pilot
 * who first did well with it. A credited list already in the group leads it;
 * otherwise the credit leads, with every list of the group under it.
 */
export function creditGroup(group: Same60Group, credits: Readonly<Record<string, ListCredit>>): Same60Group {
  const credit = credits[listKey(slots(group.face.record))];
  if (!credit) {
    return group;
  }
  const [name, date, player, placement, players, eventId] = credit;
  const credited = ({ record, venue }: ArchetypeList) =>
    venue === 'live' && record.event?.id === eventId && record.player === player && record.placement === placement;
  const all = [group.face, ...group.others];
  const found = all.find(credited);
  if (found === group.face && found.record.event?.name === name && found.record.event.date === date) {
    return group;
  }
  // A found pilot takes the credit's event name and date, which its own index may have left empty.
  const record: ListRecord = found
    ? { ...found.record, event: { ...found.record.event!, name, date } }
    : { ...group.face.record, player, placement, country: '', event: { id: '', name, date, players } };
  // The group keeps its key, so a row opened before the credits land stays open.
  return {
    face: { ...group.face, venue: found?.venue ?? 'live', record },
    others: all.filter(list => list !== found).sort(byFinish)
  };
}

/** A card the tech filter offers, with a printing to show and its share of lists. */
export interface TechCandidate {
  /** The card's identity (see cardIdentity), which a pick filters on. */
  key: string;
  name: string;
  card: ListCard;
  share: number;
}

/** Cards that vary across the lists (in 3–90% of them), most played first. */
export function techCandidates(lists: readonly ArchetypeList[]): TechCandidate[] {
  const seen = new Map<string, { card: ListCard; lists: number }>();
  for (const { record } of lists) {
    for (const card of mergedCards(record)) {
      const key = cardIdentity(card, record);
      const entry = seen.get(key);
      if (entry) {
        entry.lists += 1;
      } else {
        seen.set(key, { card, lists: 1 });
      }
    }
  }
  const total = lists.length || 1;
  return [...seen]
    .map(([key, { card, lists: count }]) => ({ key, name: card.name, card, share: (100 * count) / total }))
    .filter(t => t.share >= TECH_MIN_SHARE && t.share < TECH_MAX_SHARE && !isBasicEnergy(t.name) && t.card.set)
    .sort((a, b) => b.share - a.share)
    .slice(0, TECH_CAP);
}

export function inVenue(list: ArchetypeList, venue: Venue | 'all'): boolean {
  return venue === 'all' || list.venue === venue;
}

/** The list's lines to mark: every printing in an unusual slot or of a picked tech. */
export function markedCards(
  record: ListRecord,
  odd: readonly OddSlot[],
  techs: ReadonlySet<string>
): ReadonlySet<ListCard> {
  const keys = new Set([...techs, ...odd.map(slot => cardIdentity(slot.card, record))]);
  return new Set(record.cards.filter(card => keys.has(cardIdentity(card, record))));
}
