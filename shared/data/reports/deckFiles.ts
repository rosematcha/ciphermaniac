/**
 * The online archetype page's own cut of the big files, two per deck, in the
 * online scope beside the deck's report:
 * - `archetypes/{base}/matchups.json`: its record against each opponent, online
 *   and in person, with how many decks played that opponent.
 * - `archetypes/{base}/lists.json`: its rows of each source's `lists.json`.
 *
 * Both are sums and subsets of published files, so neither can say anything
 * those don't. Each names the majors it counts by their immutable roots: a
 * reader holding any other set of majors must read the originals instead.
 * @module shared/data/reports/deckFiles
 */

import { normalizeArchetypeKey } from '../archetypes/winRate';
import type { ArchetypeRoundsPayload } from './archetypeRounds';
import type { ListIndexPayload } from './listIndex';

/** `[event folder key, its immutable root, the deck's folder there or null when nobody played it]`, newest first. */
export type DeckMajor = [key: string, root: string, folder: string | null];

/** One opponent: how many decks played it, then the pilots' results in `ROUND_RESULTS` order. */
export type DeckOpponent = [
  label: string,
  decks: number,
  losses: number,
  wins: number,
  ties: number,
  doubleLosses: number
];

/** One venue's half of the matchups. Both halves list every opponent either one met. */
export interface DeckMatchupsHalf {
  /** Every deck in the venue, the whole a share is out of. */
  decks: number;
  opponents: DeckOpponent[];
}

export interface DeckMatchups {
  schemaVersion: number;
  majors: DeckMajor[];
  online: DeckMatchupsHalf;
  live: DeckMatchupsHalf;
}

/** One deck's rows of a `lists.json`, with the row each had there, which its rounds name. */
export interface DeckListIndex extends ListIndexPayload {
  ids: number[];
}

export interface DeckLists {
  schemaVersion: number;
  majors: DeckMajor[];
  online: DeckListIndex;
  /** Aligned with `majors`. */
  live: DeckListIndex[];
}

export const DECK_FILES_SCHEMA_VERSION = 1;

/** The published files of one scope. */
export interface DeckFileSource {
  key: string;
  root: string;
  index: readonly { name: string; label: string; deckCount?: number | null; percent?: number | null }[];
  lists: ListIndexPayload;
  /** The rounds of each archetype folder that has them. */
  rounds: ReadonlyMap<string, ArchetypeRoundsPayload>;
}

/** Every deck in a scope, and how many played each archetype key; its lists count those its index leaves out. */
function fieldOf({ index, lists }: DeckFileSource): { decks: number; counts: Map<string, number> } {
  const counts = new Map<string, number>();
  for (const [, , , archetype] of lists.decks) {
    const key = normalizeArchetypeKey(lists.archetypes[archetype] ?? '');
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (const entry of index) {
    counts.set(normalizeArchetypeKey(entry.label), entry.deckCount ?? 0);
  }
  // Published shares are fractions of every deck in the scope, listed or not.
  const [largest] = index;
  const { deckCount, percent } = largest ?? {};
  return { decks: deckCount && percent ? Math.round(deckCount / percent) : 0, counts };
}

type Results = [losses: number, wins: number, ties: number, doubleLosses: number];

/** A deck's results per opponent key, in the order its rounds first name them. */
function resultsOf(sources: readonly (ArchetypeRoundsPayload | undefined)[]) {
  const out = new Map<string, { label: string; results: Results }>();
  for (const { opponents, rounds } of sources.flatMap(source => source ?? [])) {
    for (const [, opponent, result] of rounds) {
      const label = opponents[opponent];
      const key = normalizeArchetypeKey(label);
      const met = out.get(key) ?? { label, results: [0, 0, 0, 0] };
      met.results[result] += 1;
      out.set(key, met);
    }
  }
  return out;
}

function half(
  fields: readonly ReturnType<typeof fieldOf>[],
  met: ReturnType<typeof resultsOf>,
  others: ReturnType<typeof resultsOf>
): DeckMatchupsHalf {
  const all = new Map([...met, ...[...others].filter(([key]) => !met.has(key))]);
  return {
    decks: fields.reduce((sum, field) => sum + field.decks, 0),
    opponents: [...all].map(([key, { label }]) => [
      label,
      fields.reduce((sum, field) => sum + (field.counts.get(key) ?? 0), 0),
      ...(met.get(key)?.results ?? ([0, 0, 0, 0] as Results))
    ])
  };
}

/** The rows of `lists` for one archetype key, holding only the cards and events they use. */
function cutLists(lists: ListIndexPayload, key: string): DeckListIndex {
  const ids: number[] = [];
  const cards = new Map<number, number>();
  const events = new Map<number, number>();
  const place = (seen: Map<number, number>, at: number) => seen.get(at) ?? seen.set(at, seen.size).get(at)!;
  const decks = lists.decks.flatMap((row, id): ListIndexPayload['decks'] => {
    const [player, country, placement, archetype, event, tags, pairs] = row;
    if (normalizeArchetypeKey(lists.archetypes[archetype] ?? '') !== key) {
      return [];
    }
    ids.push(id);
    const own = pairs.map((value, i) => (i % 2 === 0 ? place(cards, value) : value));
    return [[player, country, placement, 0, event < 0 ? event : place(events, event), tags, own]];
  });
  const label = lists.archetypes.find(name => normalizeArchetypeKey(name) === key) ?? key;
  return {
    ...lists,
    archetypes: [label],
    events: [...events.keys()].map(at => lists.events[at]),
    cards: [...cards.keys()].map(at => lists.cards[at]),
    decks,
    ids
  };
}

/**
 * Both files of every deck in the online index.
 * @param online - The online scope
 * @param majors - The in-person pool, newest first
 * @returns Bodies keyed by path in the online scope
 */
export function buildDeckFiles(online: DeckFileSource, majors: readonly DeckFileSource[]): Map<string, unknown> {
  const own = [fieldOf(online)];
  const beside = majors.map(fieldOf);
  const files = new Map<string, unknown>();
  for (const { name, label } of online.index) {
    const key = normalizeArchetypeKey(label);
    const folders = majors.map(m => m.index.find(entry => normalizeArchetypeKey(entry.label) === key)?.name ?? null);
    const met = resultsOf([online.rounds.get(name)]);
    const metLive = resultsOf(majors.map((m, i) => m.rounds.get(folders[i] ?? '')));
    const shared = {
      schemaVersion: DECK_FILES_SCHEMA_VERSION,
      majors: majors.map((m, i): DeckMajor => [m.key, m.root, folders[i]])
    };
    files.set(`archetypes/${name}/matchups.json`, {
      ...shared,
      online: half(own, met, metLive),
      live: half(beside, metLive, met)
    } satisfies DeckMatchups);
    files.set(`archetypes/${name}/lists.json`, {
      ...shared,
      online: cutLists(online.lists, key),
      live: majors.map(m => cutLists(m.lists, key))
    } satisfies DeckLists);
  }
  return files;
}
