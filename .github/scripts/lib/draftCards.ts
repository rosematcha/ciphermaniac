/**
 * Draft's card book for one event, built from what is known when picks open.
 *
 * The predicted field follows `.scratch/draft-redteam/field.md`: each deck is
 * 0.4 of its online share in the two weeks before picks open (scaled to the
 * last major) plus 0.6 of its average share at the last two major weekends. A
 * deck seen at neither counts at 0.4 of its online share, and one that arrived
 * with a set not legal by the event counts as none. The shares are then scaled
 * to the mass the last major gave the decks they name; the rest is other decks.
 *
 * Each tracked deck's predicted share of day 2, the top 128 and the cut is its
 * predicted field share times its conversion into that finish at the same six
 * majors the card rates use (`conversions`), times its change in online play
 * (`onlineTrend`). A conversion is the deck's share of the finish's lists over
 * its share of the field, with CONVERSION_PRIOR lists added to both sides at
 * the rate its online record predicts (lib/draftPerformance), so a deck with
 * little history at majors converts as it wins online, and a deck the field
 * plays a lot but that wins little expects few lists however many play it. The online change is the
 * square root of its share in the week before picks open over the week
 * before that, kept within TREND_RANGE: a deck players are picking up has
 * usually been refined. Every other deck converts as one, and the finish's
 * shares are scaled so the tracked decks and the rest fill it exactly.
 *
 * Card rates come from the decklists of the six majors before picks open: each
 * tracked deck's share of lists running a card, and the same share among every
 * other list for `other`. A tracked deck too new to have major lists takes its
 * rates from the online report. Copy shares pool the same lists. Every print of
 * a card counts as its canonical print, as the synonyms database names it.
 * @module .github/scripts/lib/draftCards
 */

import { createHash } from 'node:crypto';
import {
  cardUidOrName,
  getCanonicalCardFromData,
  parseCardUid,
  requireSynonymDatabase,
  type SynonymDatabase
} from '../../../shared/data/cardIdentity';
import { isRecord } from '../../../shared/data/validate';
import { LIST_TIERS, type ListTier } from '../../../shared/draft/event';
import { type JsonReader, loadProductionRelease } from './build/productionRelease';
import { onlineConversions, onlineRecords } from './draftPerformance';

const DAY_MS = 86_400_000;
const ONLINE_WEIGHT = 0.4;
const NEW_DECK_WEIGHT = 0.4;
/** Under this at the last two majors, and at least SEEN online, a deck is new since them. */
const NEW_AT_MAJORS = 0.003;
const SEEN = 0.005;
const ONLINE_DAYS = 14;
/** A deck first reaching SEEN online this soon after a set's release arrived with that set. */
const ARRIVAL_DAYS = 10;
/** Sets go legal on the second Friday after release. */
const LEGAL_AFTER_RELEASE_DAYS = 14;
const RATE_MAJORS = 6;
/** Fewer major lists than this and a tracked deck takes its rates from online play. */
const MIN_DECK_LISTS = 20;
const TRACKED_DECKS = 11;
/** Lists added at the field's rate to a deck's count in a finish, so a deck seen a few times converts near the average. */
const CONVERSION_PRIOR = 2;
/** The most a deck's change in online play can move its conversion, either way. */
const TREND_RANGE = { least: 0.8, most: 1.25 };
const TREND_DAYS = 7;
/** A card in fewer than about one list in two thousand isn't a pick. */
const LISTED = 0.0005;
const TRENDS_HISTORY_KEY = 'reports/Trends - Last 30 Days/history.json';
const ONLINE_PREFIX = 'reports/Online - Last 14 Days/';
export const SYNONYMS_KEY = 'assets/card-synonyms.json';
const ICONS_KEY = 'assets/archetype-icons.json';

interface LedgerDay {
  date: string;
  lists: number;
  archetypes: Record<string, { displayName: string; lists: number }>;
}

/** A set with its legal date, as the set catalog lists it. */
interface SetWindow {
  code: string;
  legalFrom?: string;
  legalUntil?: string | null;
}

interface MajorWeekend {
  /** Day 1 share by archetype key, pooled by size across the weekend's majors. */
  field: Record<string, number>;
  names: string[];
}

interface CardId {
  name: string;
  set: string;
  number: string;
}

export interface CardEntry extends CardId {
  count: number;
}

export interface MajorList {
  archetype: string;
  cards: CardEntry[];
}

/** How far a player or their deck went, as the release's `players.json` and `decks.json` record it. */
export interface Finish {
  placement?: number | null;
  madePhase2?: boolean;
  madeTopCut?: boolean;
}

/** Whether a player or deck finished in each tier. */
export const IN_TIER: Record<ListTier, (entry: Finish) => boolean> = {
  day2: entry => entry.madePhase2 === true,
  t128: entry => (entry.placement ?? Infinity) <= 128,
  cut: entry => entry.madeTopCut === true
};

interface OnlineCards {
  items: (CardId & { pct: number; dist?: { copies: number; players: number }[] })[];
}

export interface FieldInputs {
  online: Record<string, number>;
  last: Record<string, number>;
  before: Record<string, number>;
  /** When each archetype first reached SEEN online over a trailing week; `start` is the ledger's first day. */
  firstSeen: Record<string, string>;
  start: string;
  sets: readonly SetWindow[];
  /** The day legality is judged on. */
  eventDate: string;
}

interface DraftCard {
  name: string;
  set: string;
  number: string;
  copies: number[];
  decks: number[];
  other: number;
  /** Found by search alone (`bookCards`). */
  unlisted?: true;
}

/** Every deck in the predicted field the book doesn't track, found by search alone. */
interface DraftUnlisted {
  decks: string[];
  icons: string[][];
  shares: number[];
  tiers: Record<ListTier, number[]>;
}

export interface DraftBook {
  event: string;
  picksOpen: string;
  source: string;
  decks: string[];
  /** Each tracked deck's icons, from the site's archetype icon map; none where it has no entry. */
  icons: string[][];
  shares: number[];
  /** Each tracked deck's predicted share of each finish, in `decks` order. */
  tiers: Record<ListTier, number[]>;
  unlisted: DraftUnlisted;
  cards: DraftCard[];
}

const archetypeKey = (label: string): string => label.trim().toLowerCase().replace(/ /g, '_');
const addDays = (day: string, days: number): string =>
  new Date(Date.parse(day) + days * DAY_MS).toISOString().slice(0, 10);
const daysBetween = (from: string, to: string): number => (Date.parse(to) - Date.parse(from)) / DAY_MS;
const round = (value: number, places: number): number => Number(value.toFixed(places));
const sum = (values: Iterable<number>): number => [...values].reduce((total, value) => total + value, 0);

/** Each archetype's share of the ledger's lists on the days in [from, to). */
function ledgerShares(days: readonly LedgerDay[], from: string, to: string): Record<string, number> {
  const inside = days.filter(day => day.date >= from && day.date < to);
  const total = sum(inside.map(day => day.lists));
  const shares: Record<string, number> = {};
  for (const day of inside) {
    for (const [key, archetype] of Object.entries(day.archetypes)) {
      shares[key] = (shares[key] ?? 0) + archetype.lists / total;
    }
  }
  return shares;
}

const onlineShares = (days: readonly LedgerDay[], picksOpen: string): Record<string, number> =>
  ledgerShares(days, addDays(picksOpen, -ONLINE_DAYS), picksOpen);

/** The first day each archetype held SEEN of online lists over the week ending that day. */
function firstSeen(days: readonly LedgerDay[]): Record<string, string> {
  const seen: Record<string, string> = {};
  for (const day of days) {
    const week = ledgerShares(days, addDays(day.date, -6), addDays(day.date, 1));
    for (const [key, share] of Object.entries(week)) {
      if (share >= SEEN && !(key in seen)) {
        seen[key] = day.date;
      }
    }
  }
  return seen;
}

/** Whether a deck arrived with a set that isn't legal by the event. A deck seen from the ledger's start has no known arrival. */
function arrivedTooEarly(first: string | undefined, inputs: FieldInputs): boolean {
  if (!first || first <= inputs.start) {
    return false;
  }
  return inputs.sets.some(set => {
    if (!set.legalFrom || set.legalFrom <= inputs.eventDate) {
      return false;
    }
    const sinceRelease = daysBetween(addDays(set.legalFrom, -LEGAL_AFTER_RELEASE_DAYS), first);
    return sinceRelease >= 0 && sinceRelease <= ARRIVAL_DAYS;
  });
}

function blendedShare(key: string, inputs: FieldInputs, scale: number): number {
  const online = scale * (inputs.online[key] ?? 0);
  const majors = ((inputs.last[key] ?? 0) + (inputs.before[key] ?? 0)) / 2;
  const unseen = majors < NEW_AT_MAJORS;
  // Majors play only legal sets, so only a deck new since them can be waiting on one.
  if (unseen && arrivedTooEarly(inputs.firstSeen[key], inputs)) {
    return 0;
  }
  return unseen && online >= SEEN ? NEW_DECK_WEIGHT * online : ONLINE_WEIGHT * online + (1 - ONLINE_WEIGHT) * majors;
}

/** The predicted share of every archetype online or at the last two majors; what's left is other decks. */
export function predictField(inputs: FieldInputs): Record<string, number> {
  const named = Object.keys(inputs.online).filter(key => inputs.online[key] > 0);
  // Online names fewer decks than a major plays, so its shares scale to what the last major gave those decks.
  const scale = sum(named.map(key => inputs.last[key] ?? 0)) / sum(named.map(key => inputs.online[key]));
  const keys = new Set([...named, ...Object.keys(inputs.last), ...Object.keys(inputs.before)]);
  const raw = Object.fromEntries([...keys].map(key => [key, blendedShare(key, inputs, scale)]));
  const kept = Object.keys(raw).filter(key => raw[key] > 0);
  const target = sum(kept.map(key => inputs.last[key] ?? 0));
  const total = sum(kept.map(key => raw[key]));
  return Object.fromEntries(kept.map(key => [key, (raw[key] * target) / total]));
}

/**
 * Each tracked deck's conversion into each finish at the pool's majors, and
 * last every other deck's as one: its share of the finish's lists over its
 * share of every list, with CONVERSION_PRIOR lists added to both at the rate
 * `online` gives it (in the same order; the field's rate without one).
 */
export function conversions(
  keys: readonly string[],
  lists: readonly (MajorList & Finish)[],
  online?: Record<ListTier, number[]>
): Record<ListTier, number[]> {
  const tracked = new Set(keys);
  const count = (from: readonly MajorList[]) => {
    const counts = new Map<string, number>();
    for (const list of from) {
      const key = tracked.has(archetypeKey(list.archetype)) ? archetypeKey(list.archetype) : '';
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  };
  const field = count(lists);
  const into = (tier: ListTier) => {
    const listed = lists.filter(list => IN_TIER[tier](list) && list.cards.length > 0);
    const made = count(listed);
    return [...keys, ''].map((key, i) => {
      const expected = ((field.get(key) ?? 0) / lists.length) * listed.length;
      const prior = CONVERSION_PRIOR * (online?.[tier][i] ?? 1);
      return ((made.get(key) ?? 0) + prior) / (expected + CONVERSION_PRIOR);
    });
  };
  return Object.fromEntries(LIST_TIERS.map(tier => [tier, into(tier)])) as Record<ListTier, number[]>;
}

/** Each deck's share of the online report's lists, by key. */
function onlineShares14(index: unknown): Record<string, number> {
  const rows: unknown[] = Array.isArray(index) ? index : [];
  return Object.fromEntries(
    rows.flatMap(row =>
      isRecord(row) && typeof row.label === 'string' && typeof row.percent === 'number'
        ? [[archetypeKey(row.label), row.percent]]
        : []
    )
  );
}

/** Decks' field shares, each with its conversion into a finish and its online trend. */
interface Predicted {
  shares: readonly number[];
  converts: readonly number[];
  trend: readonly number[];
}

const unscaled = (decks: Predicted) => decks.shares.map((share, i) => share * decks.converts[i] * decks.trend[i]);

/**
 * Each tracked deck's predicted share of a finish (`conversions` last holds
 * every other deck's), the whole finish filled, and each unlisted deck's on
 * the same scale, never under the least tracked deck's: a deck pick pays
 * without a cap, so a deck the book left out can't be priced as rarer than
 * one it kept.
 */
function finishShares(tracked: Predicted, unlisted: Predicted): { tracked: number[]; unlisted: number[] } {
  const raw = unscaled(tracked);
  const total = sum(raw) + (1 - sum(tracked.shares)) * tracked.converts[tracked.shares.length];
  const shares = raw.map(share => round(share / total, 5));
  const least = Math.min(1, ...shares.filter(share => share > 0));
  return { tracked: shares, unlisted: unscaled(unlisted).map(share => round(Math.max(least, share / total), 5)) };
}

/** Each deck's change in online play: the root of its share in the week before picks open over the week before, in TREND_RANGE; 1 unless both have it. */
export function onlineTrend(days: readonly LedgerDay[], picksOpen: string, keys: readonly string[]): number[] {
  const week = addDays(picksOpen, -TREND_DAYS);
  const recent = ledgerShares(days, week, picksOpen);
  const before = ledgerShares(days, addDays(week, -TREND_DAYS), week);
  return keys.map(key => {
    const [now, then] = [recent[key] ?? 0, before[key] ?? 0];
    return now > 0 && then > 0 ? Math.min(TREND_RANGE.most, Math.max(TREND_RANGE.least, Math.sqrt(now / then))) : 1;
  });
}

/** The decks a book tracks, by predicted share: the field's top eleven and every other deck at least SEEN online. */
export function trackedDecks(field: Record<string, number>, online: Record<string, number>): string[] {
  return Object.keys(field)
    .sort((a, b) => field[b] - field[a])
    .filter((key, i) => i < TRACKED_DECKS || (online[key] ?? 0) >= SEEN);
}

const cardId = (card: CardId): string => cardUidOrName(card.name, card.set, card.number);

function canonical<T extends CardId>(card: T, synonyms: SynonymDatabase): T {
  return { ...card, ...parseCardUid(getCanonicalCardFromData(synonyms, cardId(card))) };
}

/** A list with every print as its canonical one, copies of one card summed. */
export function canonicalList(list: MajorList, synonyms: SynonymDatabase): MajorList {
  const cards = new Map<string, CardEntry>();
  for (const card of list.cards.map(entry => canonical(entry, synonyms))) {
    const id = cardId(card);
    cards.set(id, { ...card, count: (cards.get(id)?.count ?? 0) + card.count });
  }
  return { archetype: list.archetype, cards: [...cards.values()] };
}

const canonicalOnline = (report: OnlineCards, synonyms: SynonymDatabase): OnlineCards => ({
  items: report.items.map(item => canonical(item, synonyms))
});

/** Each card's share of the lists running it. */
function listRates(lists: readonly MajorList[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const list of lists) {
    for (const id of new Set(list.cards.map(cardId))) {
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  return new Map([...counts].map(([id, count]) => [id, count / lists.length]));
}

/** How many lists run each card at 1, 2, 3 and 4 or more copies; also the cards seen at all. */
class CopyTally {
  readonly counts = new Map<string, number[]>();
  readonly cards = new Map<string, CardId>();

  add(card: CardId, copies: number, lists: number): void {
    const id = cardId(card);
    const counts = this.counts.get(id) ?? [0, 0, 0, 0];
    counts[Math.min(4, Math.max(1, copies)) - 1] += lists;
    this.counts.set(id, counts);
    this.cards.set(id, { name: card.name, set: card.set, number: card.number });
  }

  shares(id: string): number[] {
    const counts = this.counts.get(id) ?? [0, 0, 0, 0];
    const total = sum(counts);
    // A card online play gives no copy counts has none to share.
    return counts.map(count => (total > 0 ? round(count / total, 3) : 0));
  }
}

function onlineRates(report: OnlineCards, copies: CopyTally): Map<string, number> {
  for (const item of report.items) {
    for (const row of item.dist ?? []) {
      copies.add(item, row.copies, row.players);
    }
  }
  return new Map(report.items.map(item => [cardId(item), item.pct / 100]));
}

interface RateInputs {
  /** Tracked deck labels, in book order. */
  decks: readonly string[];
  shares: readonly number[];
  lists: readonly MajorList[];
  /** The online report's card file for each tracked deck too new for major lists. */
  online: Record<string, OnlineCards>;
}

/** Tracked decks with fewer major lists than MIN_DECK_LISTS. */
function newDecks(decks: readonly string[], lists: readonly MajorList[]): string[] {
  return decks.filter(deck => lists.filter(list => list.archetype === deck).length < MIN_DECK_LISTS);
}

/**
 * Every card the lists run, with the chance a list at the event runs it, most
 * played first. `other` is counted among the lists outside the tracked decks,
 * so it is a share by construction.
 */
function cardRates(inputs: RateInputs): { rate: number; row: DraftCard }[] {
  const copies = new CopyTally();
  for (const card of inputs.lists.flatMap(list => list.cards)) {
    copies.add(card, card.count, 1);
  }
  const decks = inputs.decks.map(deck =>
    inputs.online[deck]
      ? onlineRates(inputs.online[deck], copies)
      : listRates(inputs.lists.filter(list => list.archetype === deck))
  );
  const tracked = new Set(inputs.decks);
  const others = listRates(inputs.lists.filter(list => !tracked.has(list.archetype)));
  const otherShare = 1 - sum(inputs.shares);
  return [...copies.cards]
    .map(([id, card]) => {
      const inDecks = decks.map(rates => rates.get(id) ?? 0);
      const other = others.get(id) ?? 0;
      const rate = sum(inDecks.map((deck, i) => deck * inputs.shares[i])) + otherShare * other;
      const row = {
        ...card,
        copies: copies.shares(id),
        decks: inDecks.map(deck => round(deck, 4)),
        other: round(other, 5)
      };
      return { rate, row };
    })
    .sort((a, b) => b.rate - a.rate);
}

/**
 * Whether any print of a card is legal on the event's day: its canonical print
 * may be from a set that has rotated while a reprint plays on. A set the
 * catalog doesn't date is taken as legal.
 */
function legalOn(sets: readonly SetWindow[], day: string, synonyms: SynonymDatabase): (card: CardId) => boolean {
  const window = new Map(sets.map(set => [set.code, set]));
  const legalSet = (code: string) => {
    const set = window.get(code);
    return !set || ((set.legalFrom ?? '') <= day && !(set.legalUntil && set.legalUntil <= day));
  };
  const prints = new Map<string, string[]>();
  for (const [print, canonical] of Object.entries(synonyms.synonyms)) {
    prints.set(canonical, [...(prints.get(canonical) ?? []), parseCardUid(print)?.set ?? '']);
  }
  return card => [card.set, ...(prints.get(cardId(card)) ?? [])].some(legalSet);
}

/**
 * Every card the book lists, LISTED or more, then every other card online play
 * in the last two weeks or the majors' lists ran, legal by the event: those
 * are found by search alone, at 0.4 of their online share plus 0.6 of their
 * rate from the majors, as the field blends a deck's. No floor: Treasure
 * Tracker, in 3 of 6,641 online lists and 1 of about 25,000 at ten majors,
 * prices at 0.02%, and cards gone from the last two majors made the next
 * day 2 1% of the time. Their
 * rate rides on `other` alone (`otherShare` of the field), so a book read by
 * code that doesn't know them still prices them alike.
 */
function bookCards(
  rated: { rate: number; row: DraftCard }[],
  master: OnlineCards,
  unlisted: { legal: (card: CardId) => boolean; otherShare: number }
): DraftCard[] {
  const listed = rated.filter(({ rate }) => rate >= LISTED).map(({ row }) => row);
  const known = new Set(listed.map(cardId));
  const majors = new Map(rated.map(({ rate, row }) => [cardId(row), rate]));
  const online = new Map(master.items.map(item => [cardId(item), item.pct / 100]));
  const tally = new CopyTally();
  onlineRates(master, tally);
  const rest = new Map<string, DraftCard>();
  // Online rows first, so a card online play ran takes its copy counts from there.
  const rows = [
    ...master.items.map(item => ({ ...item, copies: tally.shares(cardId(item)) })),
    ...rated.map(r => r.row)
  ];
  for (const row of unlisted.otherShare > 0 ? rows : []) {
    const id = cardId(row);
    const rate = ONLINE_WEIGHT * (online.get(id) ?? 0) + (1 - ONLINE_WEIGHT) * (majors.get(id) ?? 0);
    const other = round(rate / unlisted.otherShare, 6);
    if (other > 0 && !known.has(id) && !rest.has(id) && unlisted.legal(row)) {
      const { name, set, number, copies } = row;
      rest.set(id, {
        name,
        set,
        number,
        copies,
        decks: [],
        other,
        unlisted: true
      });
    }
  }
  return [...listed, ...[...rest.values()].sort((x, y) => y.other - x.other)];
}

interface EventFiles {
  folder: string;
  date: string;
  root: string;
}

export async function readRequired<T>(reader: JsonReader, key: string): Promise<T> {
  const value = await reader.read<T>(key);
  if (value === null) {
    throw new Error(`Missing ${key}`);
  }
  return value;
}

export const eventKey = (event: { root: string }, file: string): string => `${event.root.replace(/^\/+/, '')}/${file}`;

/** The majors a release serves from before a date, newest first. */
async function majorsBefore(reader: JsonReader, day: string): Promise<EventFiles[]> {
  const release = await loadProductionRelease(reader);
  return Object.entries(release.events)
    .map(([folder, root]) => ({ folder, root, date: folder.slice(0, 10) }))
    .filter(event => event.date < day)
    .sort((a, b) => b.date.localeCompare(a.date) || a.folder.localeCompare(b.folder));
}

/** The day 1 field of the majors held on one date, pooled by player count. */
async function weekendField(reader: JsonReader, events: readonly EventFiles[]): Promise<MajorWeekend> {
  const read = await Promise.all(
    events.map(async event => ({
      meta: await readRequired<{ playerCount: number }>(reader, eventKey(event, 'meta.json')),
      index: await readRequired<{ name: string; percent: number }[]>(reader, eventKey(event, 'archetypes/index.json'))
    }))
  );
  const players = sum(read.map(({ meta }) => meta.playerCount));
  const field: Record<string, number> = {};
  for (const { meta, index } of read) {
    for (const row of index.filter(entry => entry.name !== 'other')) {
      field[row.name] = (field[row.name] ?? 0) + (row.percent * meta.playerCount) / players;
    }
  }
  return { field, names: events.map(event => event.folder.slice(12)) };
}

function weekends(events: readonly EventFiles[]): EventFiles[][] {
  const dates = [...new Set(events.map(event => event.date))].slice(0, 2);
  return dates.map(date => events.filter(event => event.date === date));
}

/** The archetype labels the field's sources use, by key. */
function labelsFrom(days: readonly LedgerDay[], lists: readonly MajorList[]): Record<string, string> {
  const labels: Record<string, string> = {};
  for (const list of lists) {
    labels[archetypeKey(list.archetype)] = list.archetype;
  }
  for (const day of days) {
    for (const [key, archetype] of Object.entries(day.archetypes)) {
      labels[key] ??= archetype.displayName;
    }
  }
  return labels;
}

export interface BookRequest {
  /** The day legality is judged on. */
  eventDate: string;
  picksOpen: string;
  /** Deck labels to track, in order; `trackedDecks` when absent. */
  decks?: readonly string[];
  sets: readonly SetWindow[];
}

function describe(request: BookRequest, recent: MajorWeekend[], pool: readonly EventFiles[], online: string[]): string {
  const from = addDays(request.picksOpen, -ONLINE_DAYS);
  const to = addDays(request.picksOpen, -1);
  const newDecks = online.length ? `; ${online.join(', ')} from online lists, too new for majors` : '';
  return (
    `Deck mix predicted for ${request.eventDate} from what was known on ${request.picksOpen}: ` +
    `0.4 of each deck's online share ${from} to ${to} (scaled to ${recent[0].names.join(' and ')}) ` +
    `plus 0.6 of its average share at ${recent.map(weekend => weekend.names.join(' and ')).join(' and ')}, ` +
    `0.4 of its online share for a deck at neither, and none for a deck whose set isn't legal yet. ` +
    `Per-deck and other-deck rates, and each deck's conversion into day 2, the top 128 and the cut, from ` +
    `${pool.length} majors, ${pool[pool.length - 1].date} to ${pool[0].date}${newDecks}`
  );
}

/** Build the card book for one event from the reports bucket. */
export async function buildDraftBook(reader: JsonReader, request: BookRequest): Promise<DraftBook> {
  const ledger = await readRequired<{ days: LedgerDay[] }>(reader, TRENDS_HISTORY_KEY);
  const days = ledger.days.filter(day => day.date < request.picksOpen).sort((a, b) => a.date.localeCompare(b.date));
  const majors = await majorsBefore(reader, request.picksOpen);
  const recent = await Promise.all(weekends(majors).map(events => weekendField(reader, events)));
  if (recent.length < 2 || days.length === 0) {
    throw new Error(`Not enough history before ${request.picksOpen} to predict a field`);
  }
  const played = onlineShares(days, request.picksOpen);
  const field = predictField({
    online: played,
    last: recent[0].field,
    before: recent[1].field,
    firstSeen: firstSeen(days),
    start: days[0].date,
    sets: request.sets,
    eventDate: request.eventDate
  });
  const pool = majors.slice(0, RATE_MAJORS);
  const synonyms = requireSynonymDatabase(await reader.read(SYNONYMS_KEY), SYNONYMS_KEY);
  const pooled = (
    await Promise.all(pool.map(event => readRequired<(MajorList & Finish)[]>(reader, eventKey(event, 'decks.json'))))
  ).flat();
  const lists = pooled.map(list => canonicalList(list, synonyms));
  const labels = labelsFrom(days, lists);
  const keys = request.decks?.map(archetypeKey) ?? trackedDecks(field, played);
  const decks = keys.map(key => labels[key] ?? key);
  const shares = keys.map(key => round(field[key] ?? 0, 4));
  const index = await reader.read<unknown>(`${ONLINE_PREFIX}archetypes/index.json`);
  const records = onlineRecords(index, archetypeKey);
  // Every other deck in the predicted field is found by search alone, priced as a tracked deck is, at no less than
  // its share online in the last two weeks: the ledger leaves out decks too small to make a day's top 32.
  const online14 = onlineShares14(index);
  const restShare = (key: string) => Math.max(field[key], online14[key] ?? 0);
  const rest = Object.keys(field)
    .filter(key => !keys.includes(key))
    .sort((a, b) => restShare(b) - restShare(a));
  const predict = (of: readonly string[], fieldShares: readonly number[]) => {
    const converts = conversions(of, pooled, onlineConversions(of, records));
    const trend = onlineTrend(days, request.picksOpen, of);
    return (tier: ListTier): Predicted => ({ shares: fieldShares, converts: converts[tier], trend });
  };
  const [kept, left] = [predict(keys, shares), predict(rest, rest.map(restShare))];
  const finishes = Object.fromEntries(LIST_TIERS.map(tier => [tier, finishShares(kept(tier), left(tier))]));
  const tierShares = (side: 'tracked' | 'unlisted') =>
    Object.fromEntries(LIST_TIERS.map(tier => [tier, finishes[tier][side]])) as Record<ListTier, number[]>;
  const iconMap = new Map(
    Object.entries((await reader.read<Record<string, string[]>>(ICONS_KEY)) ?? {}).map(([label, slugs]) => [
      archetypeKey(label),
      slugs
    ])
  );
  // A deck online play doesn't name either keeps what few major lists it has.
  const reports = await Promise.all(
    newDecks(decks, lists).map(async deck => {
      const report = await reader.read<OnlineCards>(`${ONLINE_PREFIX}archetypes/${deck.replace(/ /g, '_')}/cards.json`);
      return report ? [[deck, canonicalOnline(report, synonyms)] as const] : [];
    })
  );
  const online: Record<string, OnlineCards> = Object.fromEntries(reports.flat());
  const master = canonicalOnline(await readRequired<OnlineCards>(reader, `${ONLINE_PREFIX}master.json`), synonyms);
  return {
    event: request.eventDate,
    picksOpen: request.picksOpen,
    source: describe(request, recent, pool, Object.keys(online)),
    decks,
    icons: keys.map(key => iconMap.get(key) ?? []),
    shares,
    tiers: tierShares('tracked'),
    unlisted: {
      decks: rest.map(key => labels[key] ?? key),
      icons: rest.map(key => iconMap.get(key) ?? []),
      shares: rest.map(key => round(restShare(key), 4)),
      tiers: tierShares('unlisted')
    },
    cards: bookCards(cardRates({ decks, shares, lists, online }), master, {
      legal: legalOn(request.sets, request.eventDate, synonyms),
      otherShare: 1 - sum(shares)
    })
  };
}

/** How many days ahead of picks opening the book is rebuilt each day; it freezes once they open. */
const BUILD_AHEAD_MS = 6 * DAY_MS;

/**
 * Whether an event's book may be written at `now`: from a few days before its
 * picks open (`opens`, shared/live/draftDay `opensAt`) until they do, after
 * which every pick is placed on the book as it stands.
 */
export function bookDue(opens: number, now: number): boolean {
  return now < opens && opens - now <= BUILD_AHEAD_MS;
}

/** The book with its revision, which a card pick names so it can't fill on a book the player didn't see. */
export function withRevision<T extends object>(book: T): T & { revision: string } {
  return { ...book, revision: createHash('sha256').update(JSON.stringify(book)).digest('hex').slice(0, 12) };
}
