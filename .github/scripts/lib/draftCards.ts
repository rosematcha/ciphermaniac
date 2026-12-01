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
 * Card rates come from the decklists of the six majors before picks open: each
 * tracked deck's share of lists running a card, and the same share among every
 * other list for `other`. A tracked deck too new to have major lists takes its
 * rates from the online report. Copy shares pool the same lists. Every print of
 * a card counts as its canonical print, as the synonyms database names it.
 * @module .github/scripts/lib/draftCards
 */

import {
  cardUidOrName,
  getCanonicalCardFromData,
  parseCardUid,
  requireSynonymDatabase,
  type SynonymDatabase
} from '../../../shared/data/cardIdentity';
import { type JsonReader, loadProductionRelease } from './build/productionRelease';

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
}

export interface DraftBook {
  event: string;
  picksOpen: string;
  source: string;
  decks: string[];
  /** Each tracked deck's icons, from the site's archetype icon map; none where it has no entry. */
  icons: string[][];
  shares: number[];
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
    return counts.map(count => round(count / total, 3));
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
 * Every card a list at the event runs at least LISTED of the time, most played
 * first. `other` is counted among the lists outside the tracked decks, so it is
 * a share by construction.
 */
function cardRates(inputs: RateInputs): DraftCard[] {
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
    .filter(({ rate }) => rate >= LISTED)
    .sort((a, b) => b.rate - a.rate)
    .map(({ row }) => row);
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
    `Per-deck and other-deck rates from ${pool.length} majors, ${pool[pool.length - 1].date} to ${pool[0].date}${newDecks}`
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
  const lists = (await Promise.all(pool.map(event => readRequired<MajorList[]>(reader, eventKey(event, 'decks.json')))))
    .flat()
    .map(list => canonicalList(list, synonyms));
  const labels = labelsFrom(days, lists);
  const keys = request.decks?.map(archetypeKey) ?? trackedDecks(field, played);
  const decks = keys.map(key => labels[key] ?? key);
  const shares = keys.map(key => round(field[key] ?? 0, 4));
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
  return {
    event: request.eventDate,
    picksOpen: request.picksOpen,
    source: describe(request, recent, pool, Object.keys(online)),
    decks,
    icons: keys.map(key => iconMap.get(key) ?? []),
    shares,
    cards: cardRates({ decks, shares, lists, online })
  };
}

/** How many days ahead of picks opening the book is rebuilt each day; it freezes once they open. */
const BUILD_AHEAD_DAYS = 6;

/** Whether an event's book is due a rebuild today: from a few days before picks open until they do. */
export function bookDue(picksOpen: string, today: string): boolean {
  const ahead = daysBetween(today, picksOpen);
  return ahead >= 0 && ahead <= BUILD_AHEAD_DAYS;
}
