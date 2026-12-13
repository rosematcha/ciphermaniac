/** The archetype Lists tab's in-person pool and 60 credits, written by the pipeline. */

import { dataClient } from './client';
import { parseStandardLists, type StandardListsPayload } from '../../../shared/data/reports/standardLists';

/** Null when the file is missing or unreadable; the Lists tab then falls back. */
export async function fetchStandardLists(): Promise<StandardListsPayload | null> {
  const raw = await dataClient.fetchJsonOptional<unknown>('/reports/standard-lists.json').catch(() => null);
  return parseStandardLists(raw);
}
