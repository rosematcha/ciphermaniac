#!/usr/bin/env node
/**
 * Builds `archive.json`, every card and archetype a published report recorded
 * with the report to open for each (see shared/data/archive), and `history/`,
 * where else each one is played (see shared/data/history).
 *
 * Runs after the daily reports, every ingest and a synonym update. Reads each event's master and archetype index from its release root, and the
 * formats' and the online meta's from the folders their own jobs just wrote.
 */

import { pathToFileURL } from 'node:url';
import { r2Config } from './lib/env';
import { createR2Client, putJson, readJson, runR2Batch } from './lib/r2.mjs';
import { ARCHIVE_FILES } from './lib/build/capturedScope';
import { loadEventSources } from './lib/build/productionRelease';
import {
  buildCardHistory,
  buildDeckHistory,
  decksPlaying,
  decksToCompare,
  type HistoryReport,
  tallyLists
} from './lib/history';
import {
  getCanonicalCardFromData,
  itemUid,
  requireSynonymDatabase,
  type SynonymDatabase
} from '../../shared/data/cardIdentity.js';
import { buildArchive } from '../../shared/data/archive';
import { calculatePercentage } from '../../shared/reportUtils.js';
import type { ListIndexPayload } from '../../shared/data/reports/listIndex';
import { ONLINE_META_NAME } from '../../shared/data/tournamentKeys';
import { formatFolder, FORMATS_INDEX_PATH, formatScopeKey, type FormatsIndex } from '../../shared/formats/registry';
import { canonicalizeReport } from '../../src/lib/data/compat';
import type { MasterPayload } from '../../src/lib/data';
import type { ArchetypeIndexEntry, ArchetypeReport } from '../../src/types';

const SYNONYMS_KEY = 'assets/card-synonyms.json';

type Read = <T>(key: string) => Promise<T | null>;

/** A report as the archive and the histories read it. */
type Report = HistoryReport & Parameters<typeof buildArchive>[0][number];

interface Reports {
  synonyms: SynonymDatabase;
  /** Each major's release root, by tournament key. */
  roots: Map<string, string>;
  majors: Report[];
  /** The online report and every published format's. */
  formats: Report[];
}

/** Read a file of a published report. Without it the run fails, and the last good files stay. */
async function need<T>(read: Read, key: string): Promise<T> {
  const value = await read<T>(key);
  if (value === null) {
    throw new Error(`[archive] ${key} is missing`);
  }
  return value;
}

/** Read every published report; `read` returns null for a missing key. */
export async function loadReports(read: Read): Promise<Reports> {
  const [{ sources }, rawSynonyms, published] = await Promise.all([
    loadEventSources({ read }),
    read(SYNONYMS_KEY),
    need<FormatsIndex>(read, FORMATS_INDEX_PATH)
  ]);
  const synonyms = requireSynonymDatabase(rawSynonyms, SYNONYMS_KEY);
  const loadReport = async (key: string, root: string, lists?: ListIndexPayload): Promise<Report> => {
    const [raw, archetypes] = await Promise.all([
      need<MasterPayload>(read, `${root}/master.json`),
      need<ArchetypeIndexEntry[]>(read, `${root}/archetypes/index.json`)
    ]);
    const tally = lists && tallyLists(lists, synonyms);
    // Merged as the page merges it, then keyed by today's print: a report keeps the prints of its day.
    const { deckTotal, items } = canonicalizeReport(raw, synonyms);
    const cards = new Map<string, Report['cards'][number]>();
    for (const item of items) {
      const uid = getCanonicalCardFromData(synonyms, itemUid(item));
      // Two prints can be one card since the report was built. Its lists count each deck once;
      // a major is read without lists, so there the print in more decks stands for both.
      const found = tally ? decksPlaying(tally, uid) : item.found;
      if (found > (cards.get(uid)?.found ?? 0)) {
        const { set = '', number = '', category } = item;
        cards.set(uid, {
          uid,
          set,
          number: String(number),
          category,
          found,
          pct: calculatePercentage(found, deckTotal)
        });
      }
    }
    return { key, deckTotal, cards: [...cards.values()], archetypes, tally };
  };
  const roots = new Map(Object.entries(sources).map(([key, root]) => [key, root.replace(/^\/+/, '')]));
  const majors: Report[] = [];
  const formats: Report[] = [];
  await runR2Batch([...roots], async ([key, root]) => {
    majors.push(await loadReport(key, root));
  });
  // A format the index leaves out has never published.
  const folders = published.formats.map(({ id }) => [formatScopeKey(id), formatFolder(id)]);
  await runR2Batch([[ONLINE_META_NAME, `reports/${ONLINE_META_NAME}`], ...folders], async ([key, root]) => {
    formats.push(await loadReport(key, root, await need<ListIndexPayload>(read, `${root}/lists.json`)));
  });
  return { synonyms, roots, majors, formats };
}

/** Build every file, by its path within the trends scope. */
export async function buildFiles(read: Read): Promise<Record<string, unknown>> {
  const { synonyms, roots, majors, formats } = await loadReports(read);
  const pokemon = new Map<string, Set<string>>();
  await runR2Batch([...decksToCompare(majors, formats)], async ([slug, major]) => {
    const { items } = await need<ArchetypeReport>(read, `${roots.get(major)}/archetypes/${slug}/cards.json`);
    const played = items.filter(item => item.category === 'pokemon' && item.pct >= 50);
    pokemon.set(slug, new Set(played.map(item => getCanonicalCardFromData(synonyms, itemUid(item)))));
  });
  const history = buildCardHistory(majors, formats).set('decks', buildDeckHistory(majors, formats, pokemon));
  return {
    'archive.json': buildArchive(majors, formats),
    ...Object.fromEntries([...history].map(([name, file]) => [`history/${name}.json`, file]))
  };
}

async function runArchive(): Promise<void> {
  const config = r2Config();
  const client = createR2Client(config);
  const files = await buildFiles(key => readJson(client, config.bucket, key));
  await putJson(client, config.bucket, ARCHIVE_FILES, files);
  console.log(`[archive] ${Object.keys(files).length} files`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runArchive().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
