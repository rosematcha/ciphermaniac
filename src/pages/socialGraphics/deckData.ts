/**
 * Loads what the deck graphics draw, only while one of them is chosen.
 * @module src/pages/socialGraphics/deckData
 */

import { type Accessor, createMemo, createResource } from 'solid-js';
import { fetchMatchupProfiles, fetchParticipants } from '../../lib/data';
import { getArchetypeIconMap, loadArchetypeIconMap } from '../../lib/data/archetypes';
import { loadSpecies } from '../../lib/deckIcons';
import { resolved } from '../../lib/resource';
import {
  type DeckConversion,
  deckConversion,
  type MatchupGrid,
  matchupGrid,
  topDecks,
  usablePairs,
  usablePlayers
} from './decks';
import { isDeckMode, type Mode } from './model';

/** How many of the most played decks each deck graphic shows. */
const CONVERSION_DECKS = 10;
const MATCHUP_DECKS = 8;

export interface DeckData {
  conversion: Accessor<DeckConversion | null>;
  grid: Accessor<MatchupGrid | null>;
  loading: Accessor<boolean>;
  /** Whether the chosen deck graphic has everything it draws. */
  ready: Accessor<boolean>;
}

/**
 * @param mode - The chosen graphic
 * @param event - The chosen tournament, or null for a scope without one event's results
 */
export function createDeckData(mode: Accessor<Mode>, event: Accessor<string | null>): DeckData {
  // Both graphics rank decks by how many players brought them. Their sprites
  // come from the icon map or the Pokémon chunk, so both are in before the
  // graphic draws and the export never catches a deck without its sprites.
  const [participants] = createResource(
    () => (isDeckMode(mode()) ? event() : null),
    async key => {
      const [players] = await Promise.all([
        fetchParticipants(key),
        loadSpecies().catch(() => undefined),
        getArchetypeIconMap().size > 0 ? undefined : loadArchetypeIconMap().catch(() => undefined)
      ]);
      return usablePlayers(players);
    }
  );
  const [profiles] = createResource(
    () => (mode() === 'matchups' ? event() : null),
    async key => usablePairs((await fetchMatchupProfiles(key))?.profiles?.all?.byArchetypePair)
  );
  // Resolved only, so switching events shows the skeleton, never the last event's numbers.
  const conversion = createMemo(() => {
    const players = resolved(participants);
    return players ? deckConversion(players, CONVERSION_DECKS) : null;
  });
  const grid = createMemo(() => {
    const players = resolved(participants);
    const pairs = resolved(profiles);
    return players && pairs ? matchupGrid(pairs, topDecks(players, MATCHUP_DECKS)) : null;
  });
  const ready = () => (mode() === 'matchups' ? grid() : conversion()) !== null;
  return { conversion, grid, ready, loading: () => participants.loading || profiles.loading };
}
