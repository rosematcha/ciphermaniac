#!/usr/bin/env node
/**
 * Writes `reports/standard-lists.json`: the in-person pool the archetype Lists
 * tab reads and each 60's earliest top 8 (see shared/data/reports/standardLists).
 *
 * Reads every major's `lists.json` from its release root; majors built before
 * list indexes existed have none and are left out of both the pool and credits.
 * Runs after every ingest and daily in Card Assets: the pool moves when a set
 * turns legal, and credit keys move with the synonym database.
 */

import { pathToFileURL } from 'node:url';
import { r2Config } from './lib/env';
import { ONLINE_META_CACHE_CONTROL } from './lib/onlineMeta';
import { createR2Client, putJsonIfChanged, readJson, runR2Batch } from './lib/r2.mjs';
import { loadEventSources } from './lib/build/productionRelease';
import { legalDates } from '../../shared/formats/window';
import { majorTournaments } from '../../shared/data/tournamentKeys';
import { requireSynonymDatabase } from '../../shared/data/cardIdentity.js';
import type { ListIndexPayload } from '../../shared/data/reports/listIndex';
import {
  buildCredits,
  parseStandardLists,
  poolMajors,
  STANDARD_LISTS_SCHEMA_VERSION,
  type StandardListsPayload
} from '../../shared/data/reports/standardLists';

const ARTIFACT_KEY = 'reports/standard-lists.json';
const SYNONYMS_KEY = 'assets/card-synonyms.json';

export async function runStandardLists(now = new Date()): Promise<StandardListsPayload> {
  const config = r2Config();
  const client = createR2Client(config);
  const read = <T>(key: string) => readJson<T>(client, config.bucket, key);
  const [{ sources }, rawSynonyms] = await Promise.all([loadEventSources({ read }), read(SYNONYMS_KEY)]);
  // Keys must use canonical prints as the browser does; raw prints would silently drop credits.
  const synonyms = requireSynonymDatabase(rawSynonyms, SYNONYMS_KEY);
  const events: { key: string; lists: ListIndexPayload }[] = [];
  // Majors only: a League Cup published by hand must not fill the pool or take credit.
  const majorKeys = new Set(majorTournaments(Object.keys(sources)));
  const majors = Object.entries(sources).filter(([key]) => majorKeys.has(key));
  await runR2Batch(majors, async ([key, root]) => {
    const lists = await read<ListIndexPayload>(`${root.replace(/^\/+/, '')}/lists.json`);
    if (lists) {
      events.push({ key, lists });
    }
  });
  // Reads land in any order; key order keeps the written file stable.
  events.sort((a, b) => a.key.localeCompare(b.key));
  const today = now.toISOString().slice(0, 10);
  const payload: StandardListsPayload = {
    schemaVersion: STANDARD_LISTS_SCHEMA_VERSION,
    majors: poolMajors(
      events.map(event => event.key),
      today,
      legalDates(today)[0] ?? today
    ),
    credits: buildCredits(events, synonyms)
  };
  // A file the browser would reject must fail here, not void the credits on the site.
  if (!parseStandardLists(payload)) {
    throw new Error('[standard-lists] built a payload that fails its own validation');
  }
  await putJsonIfChanged(client, config.bucket, ARTIFACT_KEY, {
    value: payload,
    cacheControl: ONLINE_META_CACHE_CONTROL
  });
  console.log('[standard-lists]', { majors: payload.majors, credits: Object.keys(payload.credits).length });
  return payload;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runStandardLists().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
