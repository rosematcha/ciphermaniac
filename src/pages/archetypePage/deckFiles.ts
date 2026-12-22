/**
 * An online archetype's own files: its matchups summed, and its lists cut out
 * of each source's (see shared/data/reports/deckFiles). Null for either means
 * the page reads the originals: a release without them, or one whose majors
 * have moved on since they were written.
 */
import { normalizeArchetypeKey } from '../../../shared/data/archetypes/winRate';
import type { DeckLists, DeckMajor, DeckMatchups } from '../../../shared/data/reports/deckFiles';
import { isRecord } from '../../../shared/data/validate';
import { dataClient } from '../../lib/data/client';
import { ONLINE, tournamentPath } from '../../lib/data/paths';
import type { RoundTally } from '../../lib/matchups';
import { embeddedRelease } from '../../lib/releaseClient';
import { inPersonMajors } from './majorsPool';
import type { Venue } from './listsModel';

/** Whether the files count the majors this release has: the same events, at the same roots. */
export function countsCurrent(
  majors: readonly DeckMajor[],
  events: Readonly<Record<string, string>>,
  now: number
): boolean {
  const keys = majors.map(([key]) => key);
  return (
    majors.every(([key, root]) => events[key] === root) &&
    inPersonMajors(keys, Object.keys(events), now).join('\n') === keys.join('\n')
  );
}

async function fetchDeckFile<T extends { schemaVersion: number; majors: DeckMajor[] }>(
  slug: string,
  file: string
): Promise<T | null> {
  const path = `${tournamentPath(ONLINE)}/archetypes/${encodeURIComponent(slug)}/${file}`;
  const body = await dataClient.fetchJsonOptional<T>(path).catch(() => null);
  const usable = isRecord(body) && body.schemaVersion === 1 && Array.isArray(body.majors);
  return usable && countsCurrent(body.majors, embeddedRelease?.events ?? {}, Date.now()) ? body : null;
}

export const fetchDeckLists = (slug: string) => fetchDeckFile<DeckLists>(slug, 'lists.json');

/** The archetype's whole record: what an unfiltered table counts, without its rounds. */
export interface MatchupTotals {
  majors: readonly DeckMajor[];
  tallies: (venue: Venue | 'all') => Map<string, RoundTally>;
  /** An opponent's percent of the venue's decks; null when none played it. */
  shares: (venue: Venue | 'all') => (label: string) => number | null;
}

export function matchupTotals(body: DeckMatchups): MatchupTotals {
  const halves = (venue: Venue | 'all') => [
    ...(venue === 'live' ? [] : [body.online]),
    ...(venue === 'online' ? [] : [body.live])
  ];
  return {
    majors: body.majors,
    tallies: venue => {
      const out = new Map<string, RoundTally>();
      for (const [label, , losses, wins, ties, doubleLosses] of halves(venue).flatMap(half => half.opponents)) {
        const matches = losses + wins + ties + doubleLosses;
        const key = normalizeArchetypeKey(label);
        const met = out.get(key) ?? { label, wins: 0, losses: 0, ties: 0, doubleLosses: 0, matches: 0 };
        if (matches > 0) {
          out.set(key, {
            label: met.label,
            wins: met.wins + wins,
            losses: met.losses + losses,
            ties: met.ties + ties,
            doubleLosses: met.doubleLosses + doubleLosses,
            matches: met.matches + matches
          });
        }
      }
      return out;
    },
    shares: venue => {
      const counted = halves(venue);
      const total = counted.reduce((sum, half) => sum + half.decks, 0);
      const decks = new Map<string, number>();
      for (const [label, count] of counted.flatMap(half => half.opponents)) {
        const key = normalizeArchetypeKey(label);
        decks.set(key, (decks.get(key) ?? 0) + count);
      }
      return label => {
        const count = decks.get(normalizeArchetypeKey(label));
        return count && total ? (100 * count) / total : null;
      };
    }
  };
}

export async function fetchMatchupTotals(slug: string): Promise<MatchupTotals | null> {
  const body = await fetchDeckFile<DeckMatchups>(slug, 'matchups.json');
  return body && matchupTotals(body);
}
