/**
 * Builds the card and deck histories (shared/data/history) from the reports the
 * archive reads. Pure: the caller resolves card UIDs to their global canonical.
 */

import {
  HISTORY_SCHEMA_VERSION,
  type HistoryCompanion,
  type HistoryEntry,
  type HistoryFile,
  type HistoryRow,
  type HistoryShare
} from '../../../shared/data/history';
import {
  cardUid,
  getCanonicalCardFromData,
  parseCardUid,
  type SynonymDatabase
} from '../../../shared/data/cardIdentity.js';
import type { ListIndexPayload } from '../../../shared/data/reports/listIndex';
import { ONLINE_META_NAME } from '../../../shared/data/tournamentKeys';
import { FORMAT_SCOPES, formatScopeKey } from '../../../shared/formats/registry';

const CITY_LEAGUES = formatScopeKey('city-leagues');

/** Reports in the order the page lists them: Standard, then the formats as the site orders them. */
const ROW_ORDER = [ONLINE_META_NAME, ...FORMAT_SCOPES.map(({ id }) => formatScopeKey(id))];

/** What a report's published lists say, counted once per deck. */
interface ListTally {
  /** Canonical UID to how many lists play the card, by deck name and by copies. */
  byCard: ReadonlyMap<string, { decks: ReadonlyMap<string, number>; copies: ReadonlyMap<number, number> }>;
  /** Lists under each deck name. */
  lists: ReadonlyMap<string, number>;
  /** Events each deck name won. */
  wins: ReadonlyMap<string, number>;
}

/** One report, with every card UID resolved to its global canonical. */
export interface HistoryReport {
  key: string;
  deckTotal: number;
  cards: readonly {
    uid: string;
    /** The print the report shows. */
    set: string;
    number: string;
    found: number;
    category?: string;
  }[];
  archetypes: readonly { name: string; label: string; deckCount: number | null; icons?: string[] }[];
  /** Majors go without. */
  tally?: ListTally;
}

function count<K>(counts: Map<K, number>, key: K, by = 1): void {
  counts.set(key, (counts.get(key) ?? 0) + by);
}

/** Count a report's list index by card and by deck. */
export function tallyLists(payload: ListIndexPayload, synonyms: SynonymDatabase): ListTally {
  const uids = payload.cards.map(([name, set, number]) =>
    getCanonicalCardFromData(synonyms, cardUid(name, set, number) ?? name)
  );
  const byCard = new Map<string, { decks: Map<string, number>; copies: Map<number, number> }>();
  const lists = new Map<string, number>();
  const wins = new Map<string, number>();
  for (const [, , placement, archetype, , , pairs] of payload.decks) {
    const name = payload.archetypes[archetype] ?? '';
    count(lists, name);
    if (placement === 1) {
      count(wins, name);
    }
    // Pairs of card and copies; two printings of a card are one card.
    const played = new Map<string, number>();
    for (let at = 0; at < pairs.length; at += 2) {
      count(played, uids[pairs[at]], pairs[at + 1]);
    }
    for (const [uid, copies] of played) {
      const card = byCard.get(uid) ?? { decks: new Map(), copies: new Map() };
      byCard.set(uid, card);
      count(card.decks, name);
      count(card.copies, copies);
    }
  }
  return { byCard, lists, wins };
}

/** How many of a report's lists play a card. */
export function decksPlaying({ byCard }: ListTally, uid: string): number {
  return [...(byCard.get(uid)?.copies.values() ?? [])].reduce((sum, lists) => sum + lists, 0);
}

type Archetype = HistoryReport['archetypes'][number];

const nameOf = (uid: string) => parseCardUid(uid)?.name ?? uid;

/** "Other" gathers the unnamed decks; it is no archetype to look up. */
const isNamed = ({ name }: { name: string }) => name !== '' && name.toLowerCase() !== 'other';

function shareOf(decks: number, { deckTotal }: { deckTotal: number }): HistoryShare {
  return { decks, pct: deckTotal > 0 ? Math.round((decks / deckTotal) * 10_000) / 100 : 0 };
}

/** Enough decks to list a format: five, and either half a percent of the field or a hundred. */
const isListed = ({ decks, pct }: HistoryShare) => decks >= 5 && (pct >= 0.5 || decks >= 100);

/** City Leagues are worth a row when they play it far more than Standard does here, or it isn't here at all. */
function isAhead(there: HistoryShare, here: readonly number[]): boolean {
  const most = Math.max(...here);
  return there.decks >= 20 && (most === 0 || (there.pct >= 2 * most && there.pct - most >= 3));
}

/** The copies its decks run: one count when at least half run it, else the two most common. */
function usualCopies(uid: string, { tally }: HistoryReport): Pick<HistoryRow, 'copies' | 'always'> {
  const counts = [...(tally?.byCard.get(uid)?.copies ?? [])].sort(([a, most], [b, next]) => next - most || a - b);
  if (counts.length === 0) {
    return {};
  }
  const isUsual = counts[0][1] * 2 >= decksPlaying(tally!, uid);
  const usual = counts.slice(0, isUsual ? 1 : 2).map(([copies]) => copies);
  return { copies: usual.sort((a, b) => a - b), ...(counts.length === 1 && { always: true }) };
}

/**
 * Up to three decks that play the card most: at least a twentieth of its decks,
 * and five of them unless they are a tenth.
 */
function decksWith(uid: string, decks: number, report: HistoryReport): HistoryCompanion[] {
  return [...(report.tally?.byCard.get(uid)?.decks ?? [])]
    .filter(([name, lists]) => isNamed({ name }) && lists * 20 >= decks && (lists >= 5 || lists * 10 >= decks))
    .sort(([, a], [, b]) => b - a)
    .slice(0, 3)
    .map(([name]) => {
      const icons = report.archetypes.find(({ label }) => label === name)?.icons;
      return { name, ...(icons?.length && { icons }) };
    });
}

/** Put a report's row together, or null when it says too little to list. */
function toRow(key: string, share: HistoryShare, here: { online: HistoryShare; recent: number[] }): HistoryRow | null {
  if (key !== CITY_LEAGUES) {
    return isListed(share) ? { key, ...share } : null;
  }
  return isAhead(share, [here.online.pct, ...here.recent]) ? { key, ...share, online: here.online } : null;
}

interface Tally {
  majors: HistoryEntry['majors'];
  /** By report key. */
  shares: Map<string, HistoryShare>;
}

/** Its rows in page order. `recent` holds the last three majors' shares, 0 where it wasn't played. */
function rowsFor({ majors, shares }: Tally, events: HistoryFile['events']): HistoryRow[] {
  const recent = events
    .map(([, deckTotal], index) => shareOf(majors.find(([event]) => event === index)?.[1] ?? 0, { deckTotal }).pct)
    .slice(-3);
  const online = shares.get(ONLINE_META_NAME) ?? { decks: 0, pct: 0 };
  return ROW_ORDER.flatMap(key => {
    const share = shares.get(key);
    return (share && toRow(key, share, { online, recent })) ?? [];
  });
}

function tallyFor(tallies: Map<string, Tally>, id: string): Tally {
  const tally = tallies.get(id) ?? { majors: [], shares: new Map() };
  tallies.set(id, tally);
  return tally;
}

/** Order the reports, and list the majors as the files do. */
function arrange(majors: readonly HistoryReport[]) {
  const ordered = [...majors].sort((a, b) => a.key.localeCompare(b.key));
  return { ordered, events: ordered.map(({ key, deckTotal }): [string, number] => [key, deckTotal]) };
}

/**
 * One history file per card set, keyed by set code.
 * @param majors - Every published major, in any order
 * @param formats - The online report and each format's, with their lists tallied
 */
export function buildCardHistory(
  majors: readonly HistoryReport[],
  formats: readonly HistoryReport[]
): Map<string, HistoryFile> {
  const { ordered, events } = arrange(majors);
  const tallies = new Map<string, Tally>();
  ordered.forEach((report, index) => {
    for (const { uid, found } of report.cards) {
      tallyFor(tallies, uid).majors.push([index, found]);
    }
  });
  const byKey = new Map(formats.map(report => [report.key, report]));
  for (const report of formats) {
    for (const { uid, found } of report.cards) {
      tallyFor(tallies, uid).shares.set(report.key, shareOf(found, report));
    }
  }
  const files = new Map<string, HistoryFile>();
  for (const [uid, tally] of [...tallies].sort(([a], [b]) => a.localeCompare(b))) {
    const print = parseCardUid(uid);
    if (!print) {
      continue;
    }
    const file = files.get(print.set) ?? { schemaVersion: HISTORY_SCHEMA_VERSION, events, entries: {} };
    files.set(print.set, file);
    const rows = rowsFor(tally, events).map(row => {
      const report = byKey.get(row.key)!;
      const played = decksWith(uid, row.decks, report);
      return { ...row, ...usualCopies(uid, report), ...(played.length > 0 && { with: played }) };
    });
    // Every set keeps its file, so one whose last row goes doesn't leave the old one behind.
    if (rows.length > 0 || tally.majors.length > 0) {
      file.entries[print.number] = { majors: tally.majors, rows };
    }
  }
  return files;
}

/** The cards at least half a deck's lists play: canonical UID to the lists that do. */
function deckCards({ tally }: HistoryReport, label: string): Map<string, number> {
  const half = (tally?.lists.get(label) ?? 0) / 2;
  const cards = [...(tally?.byCard ?? [])].map(([uid, { decks }]): [string, number] => [uid, decks.get(label) ?? 0]);
  return new Map(cards.filter(([, lists]) => lists > 0 && lists >= half));
}

/** The Pokémon at least half a deck's lists play. */
function deckPokemon(report: HistoryReport, label: string): Set<string> {
  const cards = deckCards(report, label);
  return new Set(report.cards.filter(c => c.category === 'pokemon' && cards.has(c.uid)).map(c => c.uid));
}

/** The major with the most of each deck that a format also names, to compare their cards. */
export function decksToCompare(
  majors: readonly HistoryReport[],
  formats: readonly HistoryReport[]
): Map<string, string> {
  const named = new Set(formats.flatMap(({ archetypes }) => archetypes.map(({ name }) => name.toLowerCase())));
  const best = new Map<string, { key: string; decks: number }>();
  for (const { key, archetypes } of majors) {
    for (const { name, deckCount } of archetypes) {
      const decks = deckCount ?? 0;
      if (isNamed({ name }) && named.has(name) && decks > (best.get(name)?.decks ?? 0)) {
        best.set(name, { key, decks });
      }
    }
  }
  return new Map([...best].map(([name, { key }]) => [name, key]));
}

/**
 * The history of every named deck.
 * @param majors - Every published major, in any order
 * @param formats - The online report and each format's, with their lists tallied
 * @param pokemon - For each of {@link decksToCompare}, the Pokémon half its lists played at that major
 */
export function buildDeckHistory(
  majors: readonly HistoryReport[],
  formats: readonly HistoryReport[],
  pokemon: ReadonlyMap<string, ReadonlySet<string>>
): HistoryFile {
  const { ordered, events } = arrange(majors);
  const seenAtMajors = new Set(majors.flatMap(({ cards }) => cards.map(({ uid }) => nameOf(uid))));
  const tallies = new Map<string, Tally>();
  ordered.forEach((report, index) => {
    for (const { name, deckCount } of report.archetypes) {
      if (isNamed({ name }) && deckCount) {
        tallyFor(tallies, name.toLowerCase()).majors.push([index, deckCount]);
      }
    }
  });
  const byKey = new Map(formats.map(report => [report.key, report]));
  for (const { name } of formats.flatMap(({ archetypes }) => archetypes.filter(isNamed))) {
    tallyFor(tallies, name.toLowerCase());
  }

  const describe = (id: string, tally: Tally): HistoryEntry => {
    const decks = new Map<string, Archetype>();
    const apart: string[] = [];
    // Most decks first: a deck no major had is known by the report that plays it most.
    const named = formats
      .flatMap(report => {
        const deck = report.archetypes.find(({ name }: Archetype) => name.toLowerCase() === id);
        return deck?.deckCount ? { report, deck, share: shareOf(deck.deckCount, report) } : [];
      })
      .sort((a, b) => b.share.decks - a.share.decks);
    const known = pokemon.get(id) ?? (named[0] ? deckPokemon(named[0].report, named[0].deck.label) : new Set());
    for (const { report, deck, share } of named) {
      if ([...deckPokemon(report, deck.label)].some(uid => known.has(uid))) {
        decks.set(report.key, deck);
        tally.shares.set(report.key, share);
      } else {
        apart.push(report.key);
      }
    }
    const rows = rowsFor(tally, events);
    const cards = new Map(rows.map(({ key }) => [key, deckCards(byKey.get(key)!, decks.get(key)!.label)]));
    const described = rows.map(row => {
      const report = byKey.get(row.key)!;
      const { name: slug, label } = decks.get(row.key)!;
      const elsewhere = new Set(
        [...cards].flatMap(([key, list]) => (key === row.key ? [] : [...list.keys()].map(nameOf)))
      );
      const only = [...cards.get(row.key)!]
        .filter(([uid]) => !seenAtMajors.has(nameOf(uid)) && !elsewhere.has(nameOf(uid)))
        .sort(([, a], [, b]) => b - a)
        .slice(0, 3)
        .flatMap(([uid]) => report.cards.find(card => card.uid === uid) ?? [])
        .map(({ uid, set, number }) => ({ name: nameOf(uid), set, number }));
      const wins = report.tally?.wins.get(label);
      return { ...row, slug, ...(wins && { wins }), ...(only.length > 0 && { with: only }) };
    });
    return { majors: tally.majors, rows: described, ...(apart.length > 0 && { apart }) };
  };

  const entries = [...tallies]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, tally]): [string, HistoryEntry] => [id, describe(id, tally)])
    // One report alone is the page itself.
    .filter(([, { majors: played, rows }]) => played.length > 0 || rows.length > 1);
  return { schemaVersion: HISTORY_SCHEMA_VERSION, events, entries: Object.fromEntries(entries) };
}
