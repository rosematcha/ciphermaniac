/**
 * Adds `archetypes/{base}/rounds.json` to published events built before the
 * Matchups tab read it. Each event's objects are copied unchanged, inside R2,
 * to a new immutable root with the rounds added, and the new roots go to
 * `pending-events.json` together once every one is complete. Tournament
 * Data's watch then sees them as unpublished, rebuilds players against them
 * and publishes. A preview by default; `--write` copies.
 *
 * Usage: tsx backfill-event-rounds.ts [--write]
 * @module .github/scripts/backfill-event-rounds
 */

import { pathToFileURL } from 'node:url';
import { type _Object, CopyObjectCommand } from '@aws-sdk/client-s3';
import { requireEnv } from './lib/env.ts';
import { createR2Client, putJson, readJson, runR2Batch, withR2Retry } from './lib/r2.mjs';
import { listR2Objects } from './lib/r2Inventory.mjs';
import { PACKED_ROOT } from '../../shared/data/build/packed';
import { createR2ObjectStore } from './lib/build/r2ObjectStore.mjs';
import { loadEventSources } from './lib/build/productionRelease.ts';
import { updatePointer } from '../../shared/data/build/channel.ts';
import { canonicalStringify } from '../../shared/data/canonicalJson.ts';
import { sha256HexString } from '../../shared/data/hash.ts';
import { isRecord } from '../../shared/data/validate.ts';
import { type DeckArtifactRow, eventRoundsFiles } from '../../shared/data/reports/eventArtifacts.ts';
import { listRowIds } from '../../shared/data/reports/listIndex.ts';
import type { PlayerMatchRow } from '../../shared/data/reports/eventMatches.ts';

const ROUNDS = /^archetypes\/([^/]+)\/rounds\.json$/;
const CARDS = /^archetypes\/([^/]+)\/cards\.json$/;
const SOURCES = ['decks.json', 'playerMatches.json', 'lists.json'];
const CACHE = 'public, max-age=31536000, immutable';
const COPY_CONCURRENCY = 24;

/** One published event: its keys relative to the root, and the files the rounds come from. */
export interface PublishedEvent {
  keys: string[];
  decks: unknown;
  playerMatches: unknown;
  lists: unknown;
}

/** Why the root's listing alone rules the event out, or null when it may get rounds. */
export function skipByKeys(keys: readonly string[]): string | null {
  if (keys.some(key => ROUNDS.test(key))) {
    return 'has rounds';
  }
  return SOURCES.every(file => keys.includes(file)) ? null : 'no decks, matches or lists';
}

const records = (value: unknown): value is Record<string, unknown>[] => Array.isArray(value) && value.every(isRecord);

/** Whether lists.json has one row per listed deck, each with that deck's pilot, finish and archetype. */
function listsAlign(decks: DeckArtifactRow[], lists: Record<string, unknown>): boolean {
  const rows = Array.isArray(lists.decks) ? (lists.decks as unknown[]) : [];
  const archetypes = Array.isArray(lists.archetypes) ? (lists.archetypes as unknown[]) : [];
  const ids = listRowIds(decks);
  const matches = (row: unknown, deck: DeckArtifactRow) =>
    Array.isArray(row) &&
    row[0] === (deck.player ?? '') &&
    row[2] === (typeof deck.placement === 'number' && deck.placement > 0 ? deck.placement : 0) &&
    archetypes[row[3] as number] === (deck.archetype ?? '');
  return (
    ids.filter(id => id >= 0).length === rows.length && ids.every((id, i) => id < 0 || matches(rows[id], decks[i]))
  );
}

/** Each archetype page's folder by its lowercase name; null where two folders share one. */
function pageFolders(keys: readonly string[]): Map<string, string | null> {
  const out = new Map<string, string | null>();
  for (const folder of keys.flatMap(key => CARDS.exec(key)?.[1] ?? [])) {
    out.set(folder.toLowerCase(), out.has(folder.toLowerCase()) ? null : folder);
  }
  return out;
}

/** The sources, if they have the shape the rounds are built from. */
function sourcesOf(event: PublishedEvent) {
  const { decks, playerMatches, lists } = event;
  const cardsOk = records(decks) && decks.every(deck => deck.cards === undefined || records(deck.cards));
  return cardsOk && records(playerMatches) && isRecord(lists)
    ? { decks: decks as unknown as DeckArtifactRow[], matches: playerMatches as unknown as PlayerMatchRow[], lists }
    : null;
}

/**
 * The rounds files to add to one event, written beside its archetype pages'
 * own folders (older events kept their names' case), or why it gets none.
 * @param event - The event's keys and source files
 * @returns Rounds bodies keyed by relative path and how many had no page, or the reason for none
 */
export function planEventRounds(event: PublishedEvent): { files: Map<string, unknown>; dropped: number } | string {
  const skip = skipByKeys(event.keys);
  const sources = sourcesOf(event);
  if (skip || !sources) {
    return skip ?? 'unreadable decks, matches or lists';
  }
  if (!listsAlign(sources.decks, sources.lists)) {
    return 'lists.json rows do not match decks.json';
  }
  const folders = pageFolders(event.keys);
  const files = new Map<string, unknown>();
  const built = eventRoundsFiles(sources.decks, sources.matches);
  for (const [path, body] of built) {
    const folder = folders.get((ROUNDS.exec(path)?.[1] ?? '').toLowerCase());
    if (folder) {
      files.set(`archetypes/${folder}/rounds.json`, body);
    }
  }
  return files.size > 0 ? { files, dropped: built.size - files.size } : 'no rounds';
}

interface Bucket {
  client: ReturnType<typeof createR2Client>;
  bucket: string;
}

interface EventRoot {
  folder: string;
  prefix: string;
  objects: _Object[];
}

function copySource(bucket: string, key: string): string {
  return `${encodeURIComponent(bucket)}/${key.split('/').map(encodeURIComponent).join('/')}`;
}

/**
 * Copy the event's objects, unchanged, to a new root and add the rounds. The
 * generation hashes what it holds, so a rerun lands on the same root and
 * finds it complete.
 */
async function copyWithRounds(
  { client, bucket }: Bucket,
  event: EventRoot,
  rounds: Map<string, unknown>
): Promise<string> {
  const copies = event.objects.filter(object => object.Key !== `${event.prefix}_complete.json`);
  const relative = (key: string | undefined) => (key ?? '').slice(event.prefix.length);
  const generation = sha256HexString(
    canonicalStringify({
      copies: copies.map(object => [relative(object.Key), object.ETag, object.Size]),
      rounds: [...rounds].sort(([a], [b]) => a.localeCompare(b))
    })
  ).slice(0, 12);
  const root = `releases/v1/events/${event.folder}/${generation}`;
  if ((await readJson(client, bucket, `${root}/_complete.json`)) !== null) {
    return `/${root}`;
  }
  await runR2Batch(
    copies,
    (object: _Object) =>
      withR2Retry(() =>
        client.send(
          new CopyObjectCommand({
            Bucket: bucket,
            Key: `${root}/${relative(object.Key)}`,
            CopySource: copySource(bucket, object.Key ?? ''),
            CopySourceIfMatch: object.ETag,
            MetadataDirective: 'REPLACE',
            ContentType: 'application/json',
            CacheControl: CACHE
          })
        )
      ),
    COPY_CONCURRENCY
  );
  await runR2Batch(
    [...rounds],
    ([path, body]: [string, unknown]) =>
      putJson(client, bucket, `${root}/${path}`, canonicalStringify(body), { cacheControl: CACHE }),
    COPY_CONCURRENCY
  );
  const objectCount = copies.length + rounds.size;
  await putJson(client, bucket, `${root}/_complete.json`, canonicalStringify({ generation, objectCount }), {
    cacheControl: CACHE
  });
  return `/${root}`;
}

async function listRoot(r2: Bucket, prefix: string): Promise<_Object[]> {
  const objects: _Object[] = [];
  for await (const object of listR2Objects(r2.client, r2.bucket, prefix)) {
    objects.push(object as _Object);
  }
  return objects;
}

/** One event's new root ('preview' when not writing), or null when it gets no rounds. */
async function backfillEvent(r2: Bucket, folder: string, root: string, write: boolean): Promise<string | null> {
  const prefix = `${root.replace(/^\/+/, '')}/`;
  const objects = (await listRoot(r2, prefix)).filter(object => !object.Key?.startsWith(prefix + PACKED_ROOT));
  const keys = objects.map(object => (object.Key ?? '').slice(prefix.length));
  const read = (path: string): Promise<unknown> => readJson(r2.client, r2.bucket, `${prefix}${path}`);
  const complete = (await read('_complete.json')) as { objectCount?: unknown } | null;
  const early = complete?.objectCount === keys.length - 1 ? skipByKeys(keys) : 'incomplete root';
  if (early) {
    console.log(`[event-rounds] ${folder}: skipped (${early})`);
    return null;
  }
  const [decks, playerMatches, lists] = await Promise.all(SOURCES.map(read));
  const plan = planEventRounds({ keys, decks, playerMatches, lists });
  if (typeof plan === 'string') {
    console.log(`[event-rounds] ${folder}: skipped (${plan})`);
    return null;
  }
  const target = write ? await copyWithRounds(r2, { folder, prefix, objects }, plan.files) : null;
  console.log(
    `[event-rounds] ${folder}: ${plan.files.size} archetypes, ${plan.dropped} without a page -> ${target ?? 'preview'}`
  );
  return target ?? 'preview';
}

type Pending = { events?: Record<string, string>; updatedAt?: string } | null;

/**
 * Pending roots with each copied event moved to its new root, unless the
 * event was re-ingested meanwhile; its newer root then stays.
 */
export function pendingWith(current: Pending, moves: readonly [string, string, string][]): Pending {
  const events = { ...(current?.events ?? {}) };
  for (const [folder, from, to] of moves) {
    if (events[folder] === undefined || events[folder] === from) {
      events[folder] = to;
    }
  }
  return { events, updatedAt: new Date().toISOString() };
}

async function main(): Promise<void> {
  const write = process.argv.includes('--write');
  const client = createR2Client({
    accountId: requireEnv('R2_ACCOUNT_ID'),
    accessKeyId: requireEnv('R2_ACCESS_KEY_ID'),
    secretAccessKey: requireEnv('R2_SECRET_ACCESS_KEY')
  });
  const bucket = requireEnv('R2_BUCKET_NAME');
  const { sources } = await loadEventSources({
    read: <T>(key: string) => readJson(client, bucket, key) as Promise<T | null>
  });
  const store = createR2ObjectStore<NonNullable<Pending>>(client, bucket);
  const moves: [string, string, string][] = [];
  for (const [folder, root] of Object.entries(sources)) {
    const target = await backfillEvent({ client, bucket }, folder, root, write);
    if (target) {
      moves.push([folder, root, target]);
    }
  }
  console.log(`[event-rounds] ${moves.length} events ${write ? 'copied' : 'would be copied'}`);
  if (write && moves.length > 0) {
    await updatePointer(store, 'pending-events.json', current => pendingWith(current, moves));
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
