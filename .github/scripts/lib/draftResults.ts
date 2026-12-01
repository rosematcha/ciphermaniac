/**
 * What Draft settles from, beside the card book (see shared/draft/files):
 *
 * - The players file: by seat key, every player in the players index with a
 *   top cut or at least two day 2s, written with the book while it's still
 *   being rebuilt, so player picks are priced from the records known when
 *   picks open. That is who could be featured (24 players by their top 8
 *   chance) and anyone at a top table whose record says much. The rest are
 *   left out so a Pages Function reads it in well under a millisecond; the
 *   house prices anyone it doesn't list as the field.
 * - The lists: once an event is in the production release, for every card
 *   the decks in the top cut and in day 2 that ran it, how far the best of
 *   them went and its copies there, and each deck's lists in day 2, the top
 *   128 and the top cut. Every print counts as its canonical one, as in the
 *   book. Each tier gives the share of its players with a list, and the file
 *   says whether the release has the event as final (`releaseFinal`), since
 *   Draft settles a miss or a deck's share only on enough lists.
 * @module .github/scripts/lib/draftResults
 */

import { requireSynonymDatabase, type SynonymDatabase } from '../../../shared/data/cardIdentity';
import type { ListOutcomes } from '../../../shared/draft/book';
import { type CardOutcome, cardUid, type Placement } from '../../../shared/draft/cards';
import { LIST_TIERS, type ListTier } from '../../../shared/draft/event';
import type { PlayersFile } from '../../../shared/draft/files';
import { seatKey } from '../../../shared/live/view';
import { decodeSlimIndex } from '../../../shared/playerTypes';
import type { JsonReader } from './build/productionRelease';
import {
  canonicalList,
  type CardEntry,
  eventKey,
  type Finish,
  IN_TIER,
  readRequired,
  SYNONYMS_KEY
} from './draftCards';

const PLAYERS_INDEX_KEY = 'players/index-slim.json';

/** Every player in the index with a top cut or two day 2s: events, day 2s and top cuts. */
export async function draftPlayers(reader: JsonReader): Promise<PlayersFile> {
  const index = decodeSlimIndex(await readRequired<unknown>(reader, PLAYERS_INDEX_KEY)) ?? [];
  const players: PlayersFile['players'] = {};
  for (const p of index.filter(entry => entry.topCuts > 0 || entry.day2s > 1)) {
    players[seatKey({ name: p.name, country: p.country ?? '' })] = [p.eventCount, p.day2s, p.topCuts];
  }
  return { players };
}

/** A deck in the release's `decks.json`, as far as the lists need it. */
export interface ReleaseDeck extends Finish {
  archetype: string;
  cards: CardEntry[];
}

const ORDER: Placement[] = ['win', 'finals', 'top4', 'cut', 'topcut', 'top16', 'top32', 'day2'];

function cutPlace(placement: number): Placement {
  if (placement === 1) {
    return 'win';
  }
  return placement === 2 ? 'finals' : placement <= 4 ? 'top4' : 'cut';
}

function day2Place(deck: ReleaseDeck, placement: number): Placement {
  if (deck.madeTopCut) {
    return 'topcut';
  }
  return placement <= 16 ? 'top16' : placement <= 32 ? 'top32' : 'day2';
}

/** Adds one counted deck to a card's outcome: one more deck, and its finish and copies if it went further. */
function count(outcome: CardOutcome | undefined, place: Placement, copies: number): CardOutcome {
  if (!outcome) {
    return { decks: 1, placement: place, copies };
  }
  const better = ORDER.indexOf(place) < ORDER.indexOf(outcome.placement);
  return {
    decks: outcome.decks + 1,
    placement: better ? place : outcome.placement,
    copies: better ? copies : outcome.copies
  };
}

/** A player in the release's `players.json`, as far as the lists need one. */
type ReleasePlayer = Finish;

const tiered = <T>(of: (tier: ListTier) => T) =>
  Object.fromEntries(LIST_TIERS.map(t => [t, of(t)])) as Record<ListTier, T>;

/** The share of the players who made each tier with a list there. */
function coverage(listed: readonly ReleaseDeck[], players: readonly ReleasePlayer[]): ListOutcomes['coverage'] {
  return tiered(tier => {
    const of = players.filter(IN_TIER[tier]).length;
    return of === 0 ? 1 : Math.min(1, listed.filter(IN_TIER[tier]).length / of);
  });
}

/** Each deck's lists in each tier, by the label the lists give it. */
function deckCounts(listed: readonly ReleaseDeck[]): ListOutcomes['decks'] {
  return tiered(tier => {
    const counts: Record<string, number> = {};
    for (const deck of listed.filter(IN_TIER[tier])) {
      counts[deck.archetype] = (counts[deck.archetype] ?? 0) + 1;
    }
    return counts;
  });
}

/** What each card did in the top cut and in day 2, each deck's lists in every tier, and which tiers they cover. */
export function listOutcomes(
  decks: readonly ReleaseDeck[],
  players: readonly ReleasePlayer[],
  synonyms: SynonymDatabase
): Omit<ListOutcomes, 'final'> {
  const cards: ListOutcomes['cards'] = {};
  // Best first, so a card's copies come from the best-placed deck that runs it.
  const ranked = [...decks].sort((a, b) => (a.placement ?? Infinity) - (b.placement ?? Infinity));
  for (const deck of ranked.filter(d => d.madePhase2 && d.cards.length > 0)) {
    const placement = deck.placement ?? Infinity;
    for (const card of canonicalList(deck, synonyms).cards) {
      const row = (cards[cardUid(card)] ??= {});
      row.day2 = count(row.day2, day2Place(deck, placement), card.count);
      if (deck.madeTopCut) {
        row.cut = count(row.cut, cutPlace(placement), card.count);
      }
    }
  }
  const listed = decks.filter(d => d.cards.length > 0);
  return { cards, decks: deckCounts(listed), coverage: coverage(listed, players) };
}

/** The release event's `meta.json`, as far as the lists need it. */
export interface ReleaseMeta {
  rk9Id?: string | null;
  completed?: boolean | null;
  decklistCount?: number | null;
}

/** Whether the release has the event as final: labs' `completed` and `decklists`, which ingest waits for too. */
export const releaseFinal = (meta: ReleaseMeta): boolean => meta.completed === true && (meta.decklistCount ?? 0) > 0;

/** The lists' outcomes for one release event, or null when it has no top cut lists yet. */
export async function eventOutcomes(reader: JsonReader, root: string, meta: ReleaseMeta): Promise<ListOutcomes | null> {
  const decks = await reader.read<ReleaseDeck[]>(eventKey({ root }, 'decks.json'));
  if (!decks?.some(deck => deck.madeTopCut && deck.cards.length > 0)) {
    return null;
  }
  const players = await readRequired<ReleasePlayer[]>(reader, eventKey({ root }, 'players.json'));
  const synonyms = requireSynonymDatabase(await reader.read(SYNONYMS_KEY), SYNONYMS_KEY);
  return { ...listOutcomes(decks, players, synonyms), final: releaseFinal(meta) };
}
