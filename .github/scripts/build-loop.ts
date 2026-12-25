/**
 * Full-scope build loop → complete immutable release (DB-MASTER-PLAN Phase 6).
 *
 * Assembles a COMPLETE release across every scope:
 *  - events / catalogs: built fresh through the consolidated shared builders;
 *  - online / trends / players / prices / snapshots / assets: captured in full
 *    from the serialized producer tree. A scope is complete or is not published.
 *
 * Publishes to immutable `releases/v1/…` keys, emits `roots.json` + folder-keyed
 * `events.json` for {@link ../scripts/publish-release}, composes + validates the
 * manifest, and never touches `reports/` or the production channel. DRY RUN by
 * default; `--write` publishes. Retention runs through prune-releases.ts.
 *
 * Usage: tsx build-loop.ts [--write] [--limit N] [--allow-shrink] [--emit-roots roots.json] [--emit-events events.json]
 * @module .github/scripts/build-loop
 */

import { requireEnv } from './lib/env.ts';
import { appendFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { CopyObjectCommand, HeadObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { isPacked, PACKED_DIR, PACKED_RELEASE } from '../../shared/data/build/packed.ts';
import { composeRelease, type ReleaseRoots, type ReleaseScope } from '../../shared/data/build/release.ts';
import type { SynonymDatabase } from '../../shared/data/cardIdentity.ts';
import { canonicalStringify } from '../../shared/data/canonicalJson.ts';
import { sha256HexString } from '../../shared/data/hash.ts';
import { isRecord } from '../../shared/data/validate.ts';
import { buildTournamentCatalog } from './event-cli.ts';
import { majorTournaments } from '../../shared/data/tournamentKeys.ts';
import { releaseOrder } from '../../src/utils/printings.ts';
import { createR2Client, getJsonResult, putJson, putPackedCopy, readJson, runR2Batch, withR2Retry } from './lib/r2.mjs';
import { listR2Objects } from './lib/r2Inventory.mjs';
import { decimalBoundaries, listR2ObjectsInRanges } from './lib/build/rangedListing';
import { loadEventSources, productionScopeRoot } from './lib/build/productionRelease.ts';
import { routeTableSource } from './lib/synonymObjects';
import { capturePlayers, currentPlayerObjects, type PlayerInventory } from './lib/build/playerCapture';
import type { PlayerAggregateManifest } from '../../shared/playerTypes';
import { assertProducerComplete, inputFingerprint, type ProducerState } from './lib/build/provenance';
import {
  ARCHIVE_FILES,
  isFormatsReportObject,
  isOnlineReportObject,
  ONLINE_PREFIX,
  staleCapturedReport
} from './lib/build/capturedScope';

const CACHE = 'public, max-age=31536000, immutable';
/** How long packing may hold up a release. The next run carries on from where it stopped. */
const PACKING_MS = 15 * 60_000;
/** Server-side copies are pure latency; R2 throttling is absorbed by withR2Retry. */
const COPY_CONCURRENCY = 48;

interface ScopeObject {
  sourceKey: string;
  relativeKey: string;
  etag: string;
  size: number;
  modified?: Date;
  /** The content, for a file staged inside another object; the rest are copied. */
  body?: string;
}

async function listJsonObjects(options: {
  client: S3Client;
  bucket: string;
  prefix: string;
  relativeTo: string;
  include?: (key: string) => boolean;
  boundaries?: readonly string[];
}): Promise<ScopeObject[]> {
  const { client, bucket, prefix, relativeTo, include = () => true, boundaries } = options;
  const objects: ScopeObject[] = [];
  const listed = boundaries
    ? await listR2ObjectsInRanges({ client, bucket, prefix }, boundaries)
    : listR2Objects(client, bucket, prefix);
  for await (const object of listed) {
    const key = object.Key;
    if (key?.endsWith('.json') && object.ETag && include(key)) {
      objects.push({
        sourceKey: key,
        relativeKey: key.slice(relativeTo.length),
        etag: object.ETag,
        size: object.Size ?? 0
      });
    }
  }
  return objects.sort((a, b) => a.relativeKey.localeCompare(b.relativeKey));
}

async function describeObject(
  client: S3Client,
  bucket: string,
  sourceKey: string,
  relativeKey: string
): Promise<ScopeObject | null> {
  try {
    const object = await withR2Retry(() => client.send(new HeadObjectCommand({ Bucket: bucket, Key: sourceKey })));
    const { ETag: etag, ContentLength: size = 0, LastModified: modified } = object;
    return etag ? { sourceKey, relativeKey, etag, size, modified } : null;
  } catch (error) {
    if ((error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404) {
      return null;
    }
    throw error;
  }
}

/** How long a release may spend on optional files. It can ship without them. */
const EXTRAS_WAIT_MS = 60_000;

/** The client, with every request cut off at one shared deadline. */
function withDeadline(client: S3Client): S3Client {
  const abortSignal = AbortSignal.timeout(EXTRAS_WAIT_MS);
  return { send: (command: HeadObjectCommand) => client.send(command, { abortSignal }) } as unknown as S3Client;
}

/** The files staged in {@link ARCHIVE_FILES}; none before it is first built. */
async function stagedArchive(client: S3Client, bucket: string): Promise<ScopeObject[]> {
  const files = (await readJson<unknown>(client, bucket, ARCHIVE_FILES)) ?? {};
  if (!isRecord(files)) {
    throw new Error(`${ARCHIVE_FILES} is not a set of files`);
  }
  return Object.entries(files).map(([relativeKey, value]) => {
    const body = JSON.stringify(value);
    return { sourceKey: ARCHIVE_FILES, relativeKey, etag: sha256HexString(body), size: body.length, body };
  });
}

/** The archive and histories in the release being served. */
function servedArchive(client: S3Client, bucket: string, root: string): Promise<ScopeObject[]> {
  const prefix = `${root}/`;
  const include = (key: string) => /^(?:archive|history\/[^/]+)\.json$/.test(key.slice(prefix.length));
  return listJsonObjects({ client, bucket, prefix, relativeTo: prefix, include });
}

/** Bounded concurrency that stops admitting work at the first failure and drains what is in flight. */
function runConcurrent<T>(items: readonly T[], worker: (item: T) => Promise<void>, limit = 24): Promise<void> {
  return runR2Batch(items, worker, limit);
}

function encodedCopySource(bucket: string, key: string): string {
  return `${encodeURIComponent(bucket)}/${key.split('/').map(encodeURIComponent).join('/')}`;
}

export async function captureScope(options: {
  client: S3Client;
  bucket: string;
  scope: ReleaseScope;
  objects: ScopeObject[];
  write: boolean;
  written: string[];
  gen: (value: unknown) => string;
}): Promise<string> {
  const { client, bucket, scope, objects, write, written, gen } = options;
  const generation = gen(objects.map(({ relativeKey, etag, size }) => ({ relativeKey, etag, size })));
  const root = `releases/v1/${scope}/${generation}`;
  const markerKey = `${root}/_complete.json`;
  if (!write) {
    return `/${root}`;
  }
  const marker = await getJsonResult(client, bucket, markerKey);
  if (marker.status === 'found') {
    return `/${root}`;
  }
  if (marker.status !== 'missing') {
    throw new Error(`Cannot verify ${markerKey}: ${marker.status}`);
  }
  await runConcurrent(
    objects,
    async object => {
      const target = `${root}/${object.relativeKey}`;
      if (object.body !== undefined) {
        await putJson(client, bucket, target, object.body, { cacheControl: CACHE });
      } else {
        await withR2Retry(() =>
          client.send(
            new CopyObjectCommand({
              Bucket: bucket,
              Key: target,
              CopySource: encodedCopySource(bucket, object.sourceKey),
              CopySourceIfMatch: object.etag,
              MetadataDirective: 'REPLACE',
              ContentType: 'application/json',
              CacheControl: CACHE
            })
          )
        );
      }
      written.push(target);
    },
    COPY_CONCURRENCY
  );
  await putJson(client, bucket, markerKey, { generation, objectCount: objects.length }, { cacheControl: CACHE });
  written.push(markerKey);
  return `/${root}`;
}

/** Print prices without their prints: the synonym database beside them already lists every print in order. */
async function printPriceWriter(client: S3Client, bucket: string, root: string): Promise<(text: string) => string> {
  const slim = await readJson<Partial<SynonymDatabase>>(client, bucket, `${root}/card-synonyms-slim.json`);
  if (!slim?.synonyms || !slim.canonicalAt) {
    return text => text;
  }
  const order = releaseOrder(slim.synonyms, slim.canonicalAt);
  return text => {
    const { prints } = JSON.parse(text) as { prints: Record<string, number | null> };
    return JSON.stringify({ prints: order.map(uid => prints[uid] ?? null) });
  };
}

/**
 * Store the packed twin of every file browsers read whole (shared/data/build/packed.ts). A root packed by
 * an earlier release is left alone, so the first release packs them all and each later one a few. A run
 * that stops partway leaves its twins for the next to add to.
 */
export async function packRoot(client: S3Client, bucket: string, path: string, end = Infinity): Promise<number> {
  const root = path.replace(/^\/+/, '');
  const markerKey = `${root}/${PACKED_DIR}_complete.json`;
  if ((await readJson(withDeadline(client), bucket, markerKey)) !== null) {
    return 0;
  }
  // Player files are too many to list, and only the rankings are read whole.
  const objects = root.startsWith('releases/v1/players/')
    ? await Promise.all(
        ['index.json', 'index-slim.json', 'top.json'].map(key => describeObject(client, bucket, `${root}/${key}`, key))
      )
    : await listJsonObjects({ client: withDeadline(client), bucket, prefix: `${root}/`, relativeTo: `${root}/` });
  const keys = objects.flatMap(object => object?.relativeKey ?? []);
  const packed = keys.filter(isPacked);
  const stored = new Set(keys);
  for (const key of packed.filter(name => !stored.has(PACKED_DIR + name))) {
    if (Date.now() > end) {
      throw new Error('Packing ran out of time');
    }
    const rewrite = key === 'card-prints.json' ? await printPriceWriter(client, bucket, root) : (text: string) => text;
    // No no-transform: with it, a client that can't read brotli gets the file unpacked, and so does everyone after it.
    const copy = { from: `${root}/${key}`, to: `${root}/${PACKED_DIR}${key}`, cacheControl: CACHE, rewrite };
    await putPackedCopy(withDeadline(client), bucket, copy);
  }
  // An event without decklists says so in the twin, or its page would ask for the plain file as well.
  if (root.startsWith('releases/v1/events/') && !stored.has('lists.json')) {
    await putJson(client, bucket, `${root}/${PACKED_DIR}lists.json`, null, { cacheControl: CACHE });
  }
  await putJson(client, bucket, markerKey, { objectCount: packed.length }, { cacheControl: CACHE });
  return packed.length;
}

/** What a release's dependencies say about packing. */
const packingOf = (dependencies: Record<string, string>): Record<string, string> =>
  dependencies.packing === PACKED_RELEASE.packing ? PACKED_RELEASE : {};

/** Log a failure that leaves the release good but short of something, and have the run end red. */
async function reportStale(message: string, error: unknown): Promise<void> {
  console.error(`::error::${message}`, error);
  if (process.env.GITHUB_ENV) {
    await appendFile(process.env.GITHUB_ENV, 'EXTRAS_STALE=true\n');
  }
}

/**
 * Pack every root, and say so in the release. If any can't be, the release does as the served one did: going
 * back to plain addresses would lose visitors their offline copies, and a missing twin has its plain file.
 */
export async function packRoots(
  client: S3Client,
  bucket: string,
  roots: string[],
  served: Record<string, string>
): Promise<Record<string, string>> {
  const end = Date.now() + PACKING_MS;
  let packing: Record<string, string> = PACKED_RELEASE;
  await runConcurrent(
    roots,
    async root => {
      try {
        await packRoot(client, bucket, root, end);
      } catch (error) {
        packing = packingOf(served);
        await reportStale(`Could not pack every file of ${root}.`, error);
      }
    },
    4
  );
  return packing;
}

/** The online deck files run-deck-files.ts adds. Without them pages read the full files. */
const isDeckFile = ({ relativeKey }: ScopeObject) => /^archetypes\/[^/]+\/(?:matchups|lists)\.json$/.test(relativeKey);

/**
 * Capture a scope with its optional files: the staged card archive and histories in the trends, the
 * deck files in the online report. If those can't be read or written, the release keeps the archive it
 * serves, or goes without: an extra must not hold back the day's data. The run still ends red.
 * @param options - As {@link captureScope}'s, and the trends root being served
 */
async function captureWithExtras(options: Parameters<typeof captureScope>[0] & { served: string }): Promise<string> {
  const deckFiles = options.objects.filter(isDeckFile);
  const needed = { ...options, objects: options.objects.filter(object => !isDeckFile(object)) };
  const extras =
    options.scope === 'trends' ? [stagedArchive, servedArchive] : deckFiles.length ? [() => deckFiles] : [];
  for (const read of extras) {
    try {
      const client = withDeadline(options.client);
      const files = await read(client, options.bucket, options.served);
      return await captureScope({ ...needed, client, objects: [...needed.objects, ...files] });
    } catch (error) {
      await reportStale(`Could not publish every optional file with ${options.scope}.`, error);
    }
  }
  return captureScope(needed);
}

/**
 * Fail the build when a release would publish FEWER events than the one
 * currently served. A truncated `reports/` listing (the un-paginated
 * ListObjectsV2 bug) dropped six months of events while every run still
 * reported success, so a shrinking event set is treated as a build error
 * rather than a silent regression. Legitimate removals pass `--allow-shrink`.
 * @param folders - Event folders this build is about to publish
 * @param load - JSON reader for the bucket
 * @throws When events present in the served release are absent from this build
 */
export async function assertNoEventRegression(
  folders: string[],
  load: <T>(key: string) => Promise<T | null>
): Promise<void> {
  const pointer: { releaseId?: string; manifest?: string } | null =
    (await load<{ releaseId?: string; manifest?: string }>('current.json')) ??
    (await load<{ releaseId?: string; manifest?: string }>('build/v1/channels/production.json'));
  if (!pointer?.releaseId) {
    console.log('[build-loop] no production release to compare against — skipping regression guard');
    return;
  }
  const manifestKey = pointer.manifest?.replace(/^\/+/, '') ?? `build/v1/releases/${pointer.releaseId}.json`;
  const served = await load<{ events?: Record<string, string> }>(manifestKey);
  const previous = Object.keys(served?.events ?? {});
  const current = new Set(folders);
  const missing = previous.filter(folder => !current.has(folder));
  if (missing.length > 0) {
    throw new Error(
      `event regression: ${missing.length} event(s) in release ${pointer.releaseId} are missing from this build ` +
        `(${missing.slice(0, 5).join('; ')}${missing.length > 5 ? '; …' : ''}). ` +
        'Pass --allow-shrink if the removal is intentional.'
    );
  }
  console.log(`[build-loop] regression guard: ${previous.length} served event(s) all present`);
}

/** How many of the newest majors get a winner in `winners.json`; the home page lists fewer. */
const WINNER_MAJORS = 12;

export interface CatalogWinner {
  player: string;
  deck: string | null;
}

/**
 * Winners of the newest majors, keyed by event folder, so the home page can show each
 * winner's deck without downloading every event's players.json. Reads one players.json
 * per listed major; an event without a first place, or whose file can't be read, is left out.
 */
export async function buildWinnersCatalog(
  catalog: string[],
  events: Record<string, string>,
  load: <T>(key: string) => Promise<T | null>
): Promise<Record<string, CatalogWinner>> {
  const majors = majorTournaments(catalog).slice(0, WINNER_MAJORS);
  const entries = await Promise.all(
    majors.map(async folder => {
      const root = events[folder]?.replace(/^\/+|\/+$/g, '');
      // A failed read leaves that winner out; the list is a convenience and
      // must not stop a release.
      const players = root
        ? await load<Array<{ placement?: number; name?: string; deckName?: string | null }>>(
            `${root}/players.json`
          ).catch(() => null)
        : null;
      const first = Array.isArray(players) ? players.find(p => p.placement === 1) : undefined;
      return first?.name ? ([folder, { player: first.name, deck: first.deckName ?? null }] as const) : null;
    })
  );
  return Object.fromEntries(entries.filter(e => e !== null));
}

/**
 * Publish the event catalog and the newest majors' winners under one immutable root, named
 * for their content, and return that root. A root already complete is reused as is.
 */
async function publishCatalog(
  events: Record<string, string>,
  load: <T>(key: string) => Promise<T | null>,
  publish: (key: string, body: unknown) => Promise<void>,
  gen: (obj: unknown) => string
): Promise<string> {
  const catalog = buildTournamentCatalog(Object.keys(events));
  const winners = await buildWinnersCatalog(catalog, events, load);
  const catalogRoot = `releases/v1/catalogs/${gen({ catalog, winners })}`;
  if (!(await load(`${catalogRoot}/_complete.json`))) {
    await publish(`${catalogRoot}/tournaments.json`, catalog);
    await publish(`${catalogRoot}/winners.json`, winners);
    await publish(`${catalogRoot}/_complete.json`, { objectCount: 2 });
  }
  return `/${catalogRoot}`;
}

/** The events production serves, with an existence probe for their bodies. */
function servedEvents(client: S3Client, bucket: string, roots: Record<string, string>) {
  return { roots, exists: async (key: string) => (await describeObject(client, bucket, key, key)) !== null };
}

/** A served body's stand-in: an empty array when the object exists, as the full check needs no more. */
function servedBody(exists: (key: string) => Promise<boolean>) {
  return async <T>(key: string): Promise<T | null> => ((await exists(key)) ? ([] as T) : null);
}

/**
 * Check each event generation is complete before it is published. A root production already serves
 * was checked in full when it was first published and is immutable, so its bodies are only checked
 * to exist (HEAD requests); that skips downloading every served event (over 400 MB) on each run while
 * a body deleted out of band still blocks the release.
 */
export async function validateEventSources(
  sources: Record<string, string>,
  load: <T>(key: string) => Promise<T | null>,
  served: { roots: Record<string, string>; exists: (key: string) => Promise<boolean> } = {
    roots: {},
    exists: async () => false
  }
): Promise<Record<string, string>> {
  const started = Date.now();
  console.log(`[build-loop] validating ${Object.keys(sources).length} event generations`);
  await runConcurrent(Object.entries(sources), async ([folder, sourceRoot]) => {
    const root = sourceRoot.replace(/^\/+|\/+$/g, '');
    const body = served.roots[folder] === sourceRoot ? servedBody(served.exists) : load;
    const [marker, decks, meta, master] = await Promise.all([
      load<{ generation?: string; objectCount?: number }>(`${root}/_complete.json`),
      body<unknown[]>(`${root}/decks.json`),
      body<unknown>(`${root}/meta.json`),
      body<unknown>(`${root}/master.json`)
    ]);
    const generation = root.split('/').at(-1);
    if (
      !marker ||
      marker.generation !== generation ||
      typeof marker.objectCount !== 'number' ||
      !Number.isInteger(marker.objectCount) ||
      marker.objectCount <= 0 ||
      !Array.isArray(decks) ||
      !meta ||
      !master
    ) {
      throw new Error(`Immutable event generation is incomplete: ${folder} -> ${sourceRoot}`);
    }
  });
  console.log(`[build-loop] validated ${Object.keys(sources).length} events in ${Date.now() - started}ms`);
  return { ...sources };
}

/**
 * Whether the served player root holds the current player files, so their 200,000 keys needn't be
 * listed. The builder writes its manifest last, and it and a capture take turns on the bucket lock,
 * so a root completed after the manifest has every file it covers.
 */
export async function playersCaptured(client: S3Client, bucket: string, root: string): Promise<boolean> {
  const [built, captured] = await Promise.all(
    ['players/_manifest.json', `${root.slice(1)}/_complete.json`].map(key => describeObject(client, bucket, key, key))
  );
  return Boolean(built?.modified && captured?.modified && captured.modified > built.modified);
}

/** What each scope would publish; without the players when the served root already holds them. */
async function discoverCapturedScopes(
  client: S3Client,
  bucket: string,
  servedPlayers: string
): Promise<
  Array<{
    scope: ReleaseScope;
    objects: ScopeObject[];
  }>
> {
  const started = Date.now();
  const keepPlayers = await playersCaptured(client, bucket, servedPlayers);
  console.log(`[build-loop] listing captured scopes from R2${keepPlayers ? ', keeping the served players' : ''}`);
  const list = (
    prefix: string,
    relativeTo: string,
    include?: (key: string) => boolean,
    boundaries?: readonly string[]
  ) => listJsonObjects({ client, bucket, prefix, relativeTo, include, boundaries });
  const [online, trends, players, snapshots, assets, priceShards, priceGlobals, majors, formats] = await Promise.all([
    list(ONLINE_PREFIX, ONLINE_PREFIX, isOnlineReportObject),
    Promise.all(
      ['meta.json', 'trends.json', 'history.json'].map(relativeKey =>
        describeObject(client, bucket, `reports/Trends - Last 30 Days/${relativeKey}`, relativeKey)
      )
    ).then(objects => objects.filter((object): object is ScopeObject => object !== null)),
    // Over 200,000 keys: one page at a time took a minute, so list decimal id ranges side by side.
    keepPlayers ? [] : list('players/', 'players/', key => !key.startsWith('players/_'), decimalBoundaries('players/')),
    list('reports/Snapshots/', 'reports/Snapshots/', key => !staleCapturedReport(key)),
    list('assets/', 'assets/', key => !key.startsWith('assets/print-prices/')),
    list('reports/price-history/', 'reports/'),
    Promise.all(
      ['prices.json', 'prices-meta.json', 'prices-history.json', 'price-movers.json'].map(relativeKey =>
        describeObject(client, bucket, `reports/${relativeKey}`, relativeKey)
      )
    ),
    Promise.all(
      ['majors-trends.json', 'standard-lists.json'].map(relativeKey =>
        describeObject(client, bucket, `reports/${relativeKey}`, relativeKey)
      )
    ),
    list('reports/Formats/', 'reports/Formats/', isFormatsReportObject)
  ]);
  trends.push(...majors.filter((object): object is ScopeObject => object !== null));
  const captures: Array<{ scope: ReleaseScope; objects: ScopeObject[] }> = [
    { scope: 'online', objects: online },
    { scope: 'trends', objects: trends },
    ...(keepPlayers ? [] : [{ scope: 'players' as const, objects: players }]),
    {
      scope: 'prices',
      objects: [...priceGlobals.filter((item): item is ScopeObject => item !== null), ...priceShards]
    },
    { scope: 'snapshots', objects: snapshots },
    { scope: 'assets', objects: assets },
    // Optional: absent until the format producer first publishes.
    ...(formats.length ? [{ scope: 'formats' as const, objects: formats }] : [])
  ];
  console.log(
    `[build-loop] listed scopes in ${Date.now() - started}ms: ${captures.map(({ scope, objects }) => `${scope}=${objects.length}`).join(', ')}`
  );
  return captures;
}

async function capturePlayerScope(options: {
  client: S3Client;
  bucket: string;
  objects: ScopeObject[];
  previousRoot: string;
  write: boolean;
  load: <T>(key: string) => Promise<T | null>;
  publish: (key: string, value: unknown) => Promise<void>;
  written: string[];
}): Promise<string> {
  const { client, bucket, objects, previousRoot, write, load, publish, written } = options;
  console.log(`[players] loading previous inventory from ${previousRoot}`);
  let previous = await load<PlayerInventory>(`${previousRoot.slice(1)}/_inventory.json`);
  if (!previous) {
    console.log('[players] inventory missing; listing previous generation to reconstruct it');
    // Bootstrap reuse from the already immutable production tree without recopying it.
    const existing = await listJsonObjects({
      client,
      bucket,
      prefix: `${previousRoot.slice(1)}/`,
      relativeTo: `${previousRoot.slice(1)}/`
    });
    previous = Object.fromEntries(
      existing.map(object => [
        object.relativeKey,
        { etag: object.etag, size: object.size, path: `${previousRoot}/${object.relativeKey}` }
      ])
    );
  }
  console.log(`[players] previous inventory has ${Object.keys(previous).length} objects`);
  const result = await capturePlayers({
    objects,
    previous,
    previousRoot,
    write,
    store: {
      read: load,
      write: publish,
      copy: async (object, target) => {
        await withR2Retry(() =>
          client.send(
            new CopyObjectCommand({
              Bucket: bucket,
              Key: target,
              CopySource: encodedCopySource(bucket, object.sourceKey),
              CopySourceIfMatch: object.etag,
              MetadataDirective: 'REPLACE',
              ContentType: 'application/json',
              CacheControl: CACHE
            })
          )
        );
        written.push(target);
      }
    }
  });
  console.log(JSON.stringify({ scope: 'players', copied: result.copied, reused: result.reused }));
  return result.root;
}

function assertRequiredArtifacts(captures: Array<{ scope: ReleaseScope; objects: ScopeObject[] }>): void {
  const required: Partial<Record<ReleaseScope, string[]>> = {
    online: ['master.json', 'meta.json', 'decks/index.json', 'cardUsage.json', 'archetypes/index.json'],
    trends: ['trends.json', 'meta.json', 'majors-trends.json'],
    players: ['index.json', 'index-slim.json'],
    prices: ['prices.json'],
    assets: ['card-synonyms.json', 'data/card-types.json']
  };
  for (const { scope, objects } of captures) {
    const present = new Set(objects.map(object => object.relativeKey));
    const missing = (required[scope] ?? []).filter(path => !present.has(path));
    if (missing.length) {
      throw new Error(`${scope} scope is incomplete: missing ${missing.join(', ')}`);
    }
  }
}

/**
 * Keep the card route table only beside the synonym database it was solved from. A table left in
 * staging by a newer producer, or written by a run that died before the database, would have the
 * edge redirect by a graph the SPA does not use; without one, the edge leaves the redirect to the app.
 */
export async function dropStaleRouteTable(
  captures: Array<{ scope: ReleaseScope; objects: ScopeObject[] }>,
  load: <T>(key: string) => Promise<T | null>
): Promise<void> {
  const assets = captures.find(capture => capture.scope === 'assets');
  if (!assets?.objects.some(object => object.relativeKey === 'card-routes.json')) {
    return;
  }
  const [table, database] = await Promise.all([
    load<{ source?: unknown }>('assets/card-routes.json'),
    load<{ synonyms?: Record<string, string> }>('assets/card-synonyms.json')
  ]);
  if (table?.source !== routeTableSource(database?.synonyms ?? {})) {
    console.log('[build-loop] card-routes.json does not match card-synonyms.json; leaving it out of the release');
    assets.objects = assets.objects.filter(object => object.relativeKey !== 'card-routes.json');
  }
}

async function selectCurrentPlayerScope(
  captures: Array<{ scope: ReleaseScope; objects: ScopeObject[] }>,
  load: <T>(key: string) => Promise<T | null>
): Promise<void> {
  const playerScope = captures.find(capture => capture.scope === 'players');
  if (!playerScope) {
    return;
  }
  const playerManifest = await load<PlayerAggregateManifest>('players/_manifest.json');
  if (!playerManifest || !playerManifest.players || typeof playerManifest.players !== 'object') {
    throw new Error('Player producer manifest is missing or invalid');
  }
  const listed = playerScope.objects.length;
  playerScope.objects = currentPlayerObjects(playerScope.objects, playerManifest.players);
  console.log(`[build-loop] selected ${playerScope.objects.length}/${listed} current player objects`);
}

// Only print prices stay out of releases, so only that marker is safe to delete by hand. A partial
// price-history repair has to finish, or new history would ship beside stale shards and movers.
const REPAIR_RECOVERY: Record<string, string> = {
  'repair-price-history': '; re-run the price-history maintenance operation to clear it',
  'repair-print-prices':
    '; re-run the print-prices maintenance operation to clear it, or delete ' +
    'build/v1/producers/repair-print-prices.json if it keeps failing'
};

export async function assertNoIncompleteProducers(load: <T>(key: string) => Promise<T | null>): Promise<void> {
  for (const producer of ['daily', 'assets', 'repair-price-history', 'repair-print-prices']) {
    const state = await load<ProducerState>(`build/v1/producers/${producer}.json`);
    if (state && state.status !== 'complete') {
      const recovery = REPAIR_RECOVERY[producer] ?? '';
      throw new Error(`${producer} producer is incomplete; refusing partial publication${recovery}`);
    }
  }
}

async function emitPlan(input: {
  argv: string[];
  roots: ReleaseRoots;
  events: Record<string, string>;
  manifest: ReturnType<typeof composeRelease>;
  release: ReturnType<typeof composeRelease>;
  written: string[];
}): Promise<void> {
  const { argv, roots, events, manifest, release, written } = input;
  const arg = (flag: string) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
  if (arg('--emit-roots')) {
    await writeFile(arg('--emit-roots')!, JSON.stringify(roots, null, 2));
  }
  if (arg('--emit-events')) {
    await writeFile(arg('--emit-events')!, JSON.stringify(events, null, 2));
  }

  const changed =
    canonicalStringify({ roots, events, dependencies: manifest.dependencies }) !==
    canonicalStringify({ roots: release.roots, events: release.events, dependencies: release.dependencies });
  if (process.env.GITHUB_OUTPUT) {
    await appendFile(process.env.GITHUB_OUTPUT, `changed=${changed}\n`);
  }
  await writeFile('dependencies.json', JSON.stringify(manifest.dependencies));
  await writeFile(
    'release-plan.json',
    JSON.stringify(
      { changed, roots, events, dependencies: manifest.dependencies, objectsWritten: written.length },
      null,
      2
    )
  );
}

export async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const write = argv.includes('--write');
  if (argv.includes('--gc')) {
    throw new Error('--gc is unsafe for shared release roots; use prune-releases.ts');
  }
  const limit = argv.includes('--limit') ? Number(argv[argv.indexOf('--limit') + 1]) : Infinity;

  const bucket = requireEnv('R2_BUCKET_NAME');
  const client = createR2Client({
    accountId: requireEnv('R2_ACCOUNT_ID'),
    accessKeyId: requireEnv('R2_ACCESS_KEY_ID'),
    secretAccessKey: requireEnv('R2_SECRET_ACCESS_KEY')
  });
  const written: string[] = [];
  const load = async <T>(key: string): Promise<T | null> => {
    const r = await getJsonResult<T>(client, bucket, key);
    if (r.status !== 'found' && r.status !== 'missing') {
      throw new Error(`Cannot read release input ${key}: ${r.status}`);
    }
    return r.status === 'found' ? r.value : null;
  };
  const publish = async (key: string, body: unknown): Promise<void> => {
    if (write) {
      await putJson(client, bucket, key, body, { cacheControl: CACHE });
      written.push(key);
    }
  };
  const gen = (obj: unknown): string => sha256HexString(canonicalStringify(obj)).slice(0, 12);

  // ---- Discover scopes ----
  const { sources, release } = await loadEventSources({ read: load });
  console.log(`[build-loop] loaded ${Object.keys(sources).length} event sources`);
  assertProducerComplete(
    await load<ProducerState>('build/v1/producers/majors.json'),
    inputFingerprint(sources),
    'Major events and players'
  );
  await assertNoIncompleteProducers(load);
  const eventFolders = Object.keys(sources).sort().slice(0, limit);
  if (!argv.includes('--allow-shrink') && limit === Infinity) {
    await assertNoEventRegression(eventFolders, load);
  }

  // The served players stay unless a capture below replaces them.
  const roots: Partial<Record<ReleaseScope, string>> = { players: release.roots.players };
  const selectedSources = Object.fromEntries(eventFolders.map(folder => [folder, sources[folder]]));
  const events = await validateEventSources(selectedSources, load, servedEvents(client, bucket, release.events));
  if (!argv.includes('--allow-shrink') && limit === Infinity) {
    await assertNoEventRegression(Object.keys(events), load);
  }

  roots.catalogs = await publishCatalog(events, load, publish, gen);

  // ---- Complete captured scopes ----
  const captures = await discoverCapturedScopes(client, bucket, release.roots.players);
  await Promise.all([selectCurrentPlayerScope(captures, load), dropStaleRouteTable(captures, load)]);
  assertRequiredArtifacts(captures);
  const shared = { client, bucket, write, written, gen, served: productionScopeRoot(release, 'trends') };
  for (const capture of captures) {
    const before = written.length;
    const started = Date.now();
    console.log(`[build-loop] capturing ${capture.scope}: ${capture.objects.length} objects`);
    roots[capture.scope] =
      capture.scope === 'players'
        ? await capturePlayerScope({
            client,
            bucket,
            objects: capture.objects,
            previousRoot: release.roots.players,
            write,
            load,
            publish,
            written
          })
        : await captureWithExtras({ ...shared, ...capture });
    console.log(
      JSON.stringify({
        scope: capture.scope,
        changed: roots[capture.scope] !== release.roots[capture.scope],
        objects: capture.objects.length,
        written: written.length - before,
        durationMs: Date.now() - started
      })
    );
  }

  const packable = [...Object.values(roots), ...Object.values(events)];
  const packing = write
    ? await packRoots(client, bucket, packable, release.dependencies)
    : packingOf(release.dependencies);

  // ---- Compose + validate manifest ----
  const releaseId = `release-${gen({ roots, events })}`;
  const manifest = composeRelease({
    releaseId,
    publishedAt: '1970-01-01T00:00:00Z',
    roots: roots as ReleaseRoots,
    events,
    dependencies: { playerLayout: 'routes-v1', ...packing }
  });

  await emitPlan({ argv, roots: roots as ReleaseRoots, events, manifest, release, written });
  console.log('[build-loop] ===== SUMMARY =====');
  console.log(`  events built    : ${Object.keys(events).length}`);
  console.log(`  scope roots     : ${Object.keys(roots).length} ${Object.keys(roots).sort().join(', ')}`);
  console.log('  capture mode    : complete');
  console.log(`  manifest        : ${manifest.releaseId} (valid)`);
  console.log(write ? `  objects written : ${written.length}` : '  DRY RUN — nothing written (pass --write)');
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  main().catch((error: unknown) => {
    console.error('[build-loop]', error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
