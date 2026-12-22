/** The archetype Lists tab's in-person pool and 60 credits, written by the pipeline. */

import { dataClient } from './client';
import { parseStandardLists, type StandardListsPayload } from '../../../shared/data/reports/standardLists';

/** Null when the release has no such file; rejects when it didn't load. */
export async function fetchStandardLists(): Promise<StandardListsPayload | null> {
  return parseStandardLists(await dataClient.fetchJsonOptional<unknown>('/reports/standard-lists.json'));
}
