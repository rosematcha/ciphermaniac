#!/usr/bin/env node
/**
 * Writes each online archetype's `matchups.json` and `lists.json` (see
 * shared/data/reports/deckFiles) beside its report in the staged online scope.
 *
 * Runs after the online report, which clears the files of the last one, and
 * after the standard lists, which name the majors to count.
 */

import { pathToFileURL } from 'node:url';
import { r2Config } from './lib/env';
import { ONLINE_META_CACHE_CONTROL } from './lib/onlineMeta';
import { ONLINE_PREFIX } from './lib/build/capturedScope';
import { createR2Client, putJsonIfChanged, readJson, runR2Batch } from './lib/r2.mjs';
import { loadEventSources } from './lib/build/productionRelease';
import { buildDeckFiles, type DeckFileSource } from '../../shared/data/reports/deckFiles';
import { parseStandardLists } from '../../shared/data/reports/standardLists';
import type { ArchetypeRoundsPayload } from '../../shared/data/reports/archetypeRounds';

const CONCURRENCY = 24;

export type Read = <T>(key: string) => Promise<T | null>;

async function loadSource(read: Read, key: string, root: string): Promise<DeckFileSource> {
  const prefix = root.replace(/^\/+|\/+$/g, '');
  const [index, lists] = await Promise.all([
    read<DeckFileSource['index']>(`${prefix}/archetypes/index.json`),
    read<DeckFileSource['lists']>(`${prefix}/lists.json`)
  ]);
  if (!index || !lists) {
    throw new Error(`[deck-files] ${key} is missing its archetype index or its lists`);
  }
  const rounds = new Map<string, ArchetypeRoundsPayload>();
  await runR2Batch(
    index,
    async ({ name }) => {
      const body = await read<ArchetypeRoundsPayload>(`${prefix}/archetypes/${name}/rounds.json`);
      if (body) {
        rounds.set(name, body);
      }
    },
    CONCURRENCY
  );
  return { key, root, index, lists, rounds };
}

/** Build every file from published ones; `read` returns null for a missing key. */
export async function loadDeckFiles(
  read: Read,
  online: string,
  events: Record<string, string>
): Promise<Map<string, unknown>> {
  const pool = parseStandardLists(await read('reports/standard-lists.json'));
  if (!pool) {
    throw new Error('[deck-files] reports/standard-lists.json is missing or unreadable');
  }
  const [own, ...majors] = await Promise.all([
    loadSource(read, 'online', online),
    ...pool.majors.map(key => loadSource(read, key, events[key]))
  ]);
  return buildDeckFiles(own, majors);
}

async function runDeckFiles(): Promise<void> {
  const config = r2Config();
  const client = createR2Client(config);
  const read: Read = key => readJson(client, config.bucket, key);
  const { sources } = await loadEventSources({ read });
  const files = await loadDeckFiles(read, ONLINE_PREFIX, sources);
  await runR2Batch(
    [...files],
    ([path, value]) =>
      putJsonIfChanged(client, config.bucket, `${ONLINE_PREFIX}${path}`, {
        value,
        cacheControl: ONLINE_META_CACHE_CONTROL
      }),
    CONCURRENCY
  );
  console.log('[deck-files]', { files: files.size });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runDeckFiles().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
