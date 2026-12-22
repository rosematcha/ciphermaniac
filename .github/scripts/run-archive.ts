#!/usr/bin/env node
/**
 * Writes `reports/archive.json`: every card and archetype a published report
 * recorded, with the report to open for each (see shared/data/archive).
 *
 * Runs after every ingest and daily, so card names keep up with the synonym
 * database. Reads each event's master and archetype index from its release root, and the
 * formats' and the online meta's from the folders their own jobs just wrote.
 */

import { pathToFileURL } from 'node:url';
import { r2Config } from './lib/env';
import { ONLINE_META_CACHE_CONTROL } from './lib/onlineMeta';
import { createR2Client, putJsonIfChanged, readJson, runR2Batch } from './lib/r2.mjs';
import { loadEventSources } from './lib/build/productionRelease';
import { getCanonicalCardFromData, itemUid, requireSynonymDatabase } from '../../shared/data/cardIdentity.js';
import { type ArchivePayload, type ArchiveReportInput, buildArchive } from '../../shared/data/archive';
import { ONLINE_META_NAME } from '../../shared/data/tournamentKeys';
import { FORMAT_SCOPES, formatFolder, formatScopeKey } from '../../shared/formats/registry';
import { canonicalizeReport } from '../../src/lib/data/compat';
import type { MasterPayload } from '../../src/lib/data';
import type { ArchetypeIndexEntry } from '../../src/types';

const ARTIFACT_KEY = 'reports/archive.json';
const SYNONYMS_KEY = 'assets/card-synonyms.json';

/** Every report beside the majors, with its R2 folder. */
const REPORT_FOLDERS: Array<[key: string, root: string]> = [
  [ONLINE_META_NAME, `reports/${ONLINE_META_NAME}`],
  ...FORMAT_SCOPES.map(({ id }): [string, string] => [formatScopeKey(id), formatFolder(id)])
];

/** Build the archive from published reports; `read` returns null for a missing key. */
export async function loadArchive(read: <T>(key: string) => Promise<T | null>): Promise<ArchivePayload> {
  const [{ sources }, rawSynonyms] = await Promise.all([loadEventSources({ read }), read(SYNONYMS_KEY)]);
  const synonyms = requireSynonymDatabase(rawSynonyms, SYNONYMS_KEY);
  const loadReport = async (key: string, root: string): Promise<ArchiveReportInput | null> => {
    const [raw, archetypes] = await Promise.all([
      read<MasterPayload>(`${root}/master.json`),
      read<ArchetypeIndexEntry[]>(`${root}/archetypes/index.json`)
    ]);
    if (!raw) {
      return null;
    }
    // Merged as the page merges it, then keyed by today's print: a report keeps the prints of its day.
    const { deckTotal, items } = canonicalizeReport(raw, synonyms);
    const cards = items.map(item => ({
      uid: getCanonicalCardFromData(synonyms, itemUid(item)),
      pct: item.pct,
      found: item.found
    }));
    // The release check covers the card report, not the archetype index.
    return { key, deckTotal, cards, archetypes: archetypes ?? [] };
  };
  const events: ArchiveReportInput[] = [];
  const formats: ArchiveReportInput[] = [];
  await runR2Batch(Object.entries(sources), async ([key, root]) => {
    const report = await loadReport(key, root.replace(/^\/+/, ''));
    if (!report) {
      throw new Error(`[archive] ${key} is missing its card report`);
    }
    events.push(report);
  });
  // A format that has never published has no report, and nothing to open.
  await runR2Batch(REPORT_FOLDERS, async ([key, root]) => {
    const report = await loadReport(key, root);
    if (report) {
      formats.push(report);
    }
  });
  return buildArchive(events, formats);
}

async function runArchive(): Promise<void> {
  const config = r2Config();
  const client = createR2Client(config);
  const payload = await loadArchive(key => readJson(client, config.bucket, key));
  await putJsonIfChanged(client, config.bucket, ARTIFACT_KEY, {
    value: payload,
    cacheControl: ONLINE_META_CACHE_CONTROL
  });
  const { events, cards, archetypes } = payload;
  console.log('[archive]', { reports: events.length, cards: cards.length, archetypes: archetypes.length });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runArchive().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
