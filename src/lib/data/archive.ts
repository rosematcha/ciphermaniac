/**
 * The card and archetype archive (`reports/archive.json`): every card and
 * archetype a published report recorded, with the report to open for each.
 *
 * Optional by contract. A release built before the archive existed has none,
 * and every caller treats a missing archive as "nothing archived".
 * @module src/lib/data/archive
 */

import { dataClient } from './client';
import { ONLINE } from './paths';
import { type ArchivePayload, parseArchive } from '../../../shared/data/archive';
import { cardNumberIndexKey } from '../../../shared/data/cardIdentity';

/** Null when the file is missing or unreadable. */
export async function fetchArchive(): Promise<ArchivePayload | null> {
  return parseArchive(await dataClient.fetchJsonOptional<unknown>('/reports/archive.json').catch(() => null));
}

/**
 * The report to open for the card at a URL's set and number, in any case or
 * padding, when the `from` report lacks it; null when none recorded it.
 */
export function findArchivedCard(
  archive: ArchivePayload,
  print: { set: string; number: string },
  from: string
): string | null {
  const setCode = print.set.toUpperCase();
  const key = cardNumberIndexKey(print.number);
  const card = archive.cards.find(c => c.set.toUpperCase() === setCode && cardNumberIndexKey(c.number) === key);
  if (card?.online && from !== ONLINE) {
    return ONLINE;
  }
  return card ? archive.events[card.open] : null;
}

/**
 * The archived archetype for a URL slug, whatever its case, when the `from`
 * report lacks it: the report to open, and its slug there.
 */
export function findArchivedArchetype(
  archive: ArchivePayload,
  slug: string,
  from: string
): { event: string; slug: string } | null {
  const lower = slug.toLowerCase();
  const entry = archive.archetypes.find(a => a.name.toLowerCase() === lower);
  if (entry?.online && from !== ONLINE) {
    return { event: ONLINE, slug: entry.online };
  }
  return entry ? { event: archive.events[entry.open], slug: entry.name } : null;
}
