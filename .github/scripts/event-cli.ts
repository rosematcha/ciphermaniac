/**
 * Event build CLI.
 *
 * Turns a validated NORMALIZED event record into the full set of serving
 * artifacts (via {@link buildEventArtifacts}) and writes them to a local
 * directory, or publishes a Labs source directly to an immutable event root. This is the
 * TypeScript event builder the plan calls for: the Python Labs adapter emits
 * normalized records, and this CLI — the one home for artifact generation —
 * consumes them.
 *
 * Usage:
 *   tsx event-cli.ts build --input <normalized.json> --out-dir <dir> [--card-types <card-types.json>]
 *   tsx event-cli.ts publish-source --input <labs-source.json>
 *
 * R2 mode needs R2_ACCOUNT_ID / R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY /
 * R2_BUCKET_NAME in the environment.
 * @module .github/scripts/event-cli
 */

import { requireEnv } from './lib/env.ts';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { validateNormalizedEvent } from '../../shared/data/contracts.ts';
import { buildEventArtifacts, orderArchetypeCards } from '../../shared/data/reports/eventArtifacts.ts';
import { producerFacets } from '../../shared/data/cardOrder.ts';
import type { CardTypesDatabase } from '../../shared/data/cardTypesDatabase.ts';
import { type LabsSourceEvent, labsSourceToNormalized } from '../../shared/data/adapters/labsSource.ts';
import type { SynonymDatabase } from '../../shared/data/cardIdentity.ts';
import { createR2Client, readJson } from './lib/r2.mjs';
import { canonicalStringify } from '../../shared/data/canonicalJson.ts';
import { sha256HexString } from '../../shared/data/hash.ts';
import { type ConditionalPointerStore, updatePointer } from '../../shared/data/build/channel.ts';
import { createR2ObjectStore } from './lib/build/r2ObjectStore.mjs';

interface BuildArgs {
  input: string;
  /** 'normalized' (default) or 'labs-source' (run the adapter first). */
  from?: 'normalized' | 'labs-source';
  outDir?: string;
  /** Path to `assets/data/card-types.json`, for deck-ordered archetype cards. */
  cardTypes?: string;
}

const VALUE_FLAGS: Record<string, 'input' | 'outDir' | 'cardTypes'> = {
  '--input': 'input',
  '--out-dir': 'outDir',
  '--card-types': 'cardTypes'
};

function parseArgs(argv: string[]): BuildArgs {
  const args: Partial<BuildArgs> = { from: 'normalized' };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = argv[++i];
    if (flag === '--from') {
      if (value !== 'normalized' && value !== 'labs-source') {
        throw new Error(`--from must be normalized|labs-source, got "${value}"`);
      }
      args.from = value;
      continue;
    }
    const key = Object.hasOwn(VALUE_FLAGS, flag) ? VALUE_FLAGS[flag] : undefined;
    if (!key) {
      throw new Error(`Unknown flag: ${flag}`);
    }
    if (!value || value.startsWith('--')) {
      throw new Error(`${flag} needs a value`);
    }
    args[key] = value;
  }
  if (!args.input) {
    throw new Error('Missing --input <event.json>');
  }
  if (!args.outDir) {
    throw new Error('Provide --out-dir <dir>');
  }
  return args as BuildArgs;
}

async function loadJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, 'utf8')) as unknown;
}

/**
 * Validate a normalized event and build its artifacts. Exits non-zero with the
 * collected validation errors when the record is invalid — a malformed record
 * never publishes.
 */
export async function buildFromFile(args: BuildArgs): Promise<Map<string, unknown>> {
  const raw = await loadJson(args.input);
  // A Labs source record is adapted (all policy applied) before validation.
  const candidate = args.from === 'labs-source' ? labsSourceToNormalized(raw as LabsSourceEvent) : raw;
  const result = validateNormalizedEvent(candidate);
  if (!result.ok) {
    throw new Error(`Invalid normalized event (${result.errors.length} errors):\n  ${result.errors.join('\n  ')}`);
  }
  const artifacts = buildEventArtifacts(result.value, { synonymDb: null });
  const cardTypes = args.cardTypes ? ((await loadJson(args.cardTypes)) as CardTypesDatabase) : null;
  orderArchetypeCards(artifacts, producerFacets(cardTypes, warnEventCli), warnEventCli);
  return artifacts;
}

function warnEventCli(message: string): void {
  console.warn(`[event-cli] ${message}`);
}

async function writeLocal(artifacts: Map<string, unknown>, outDir: string): Promise<void> {
  for (const [path, body] of artifacts) {
    const full = join(outDir, path);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, JSON.stringify(body));
  }
  console.log(`[event-cli] Wrote ${artifacts.size} artifacts to ${outDir}`);
}

interface ImmutableEventStore extends ConditionalPointerStore<{ events?: Record<string, string>; updatedAt?: string }> {
  get(key: string): Promise<string | null>;
  putIfAbsent(key: string, body: string): Promise<void>;
}

function eventFolder(source: LabsSourceEvent): string {
  const date = String(source.meta?.date ?? '').trim();
  const name = String(source.meta?.name ?? '')
    .replace(/[<>:"/\\|?*]/g, '')
    .trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !name) {
    throw new Error('Labs source needs a valid event date and name');
  }
  return `${date}, ${name}`;
}

async function putImmutable(store: ImmutableEventStore, key: string, body: string): Promise<void> {
  const existing = await store.get(key);
  if (existing !== null) {
    try {
      if (canonicalStringify(JSON.parse(existing) as unknown) === body) {
        return;
      }
    } catch {
      // A corrupt body at an immutable key is a conflict, never an overwrite.
    }
    throw new Error(`Immutable event object has conflicting content: ${key}`);
  }
  await store.putIfAbsent(key, body);
}

export async function publishEventArtifacts(
  store: ImmutableEventStore,
  folder: string,
  artifacts: Map<string, unknown>,
  now = new Date().toISOString()
): Promise<string> {
  const entries = [...artifacts.entries()].sort(([a], [b]) => a.localeCompare(b));
  const generation = sha256HexString(canonicalStringify(entries)).slice(0, 12);
  const root = `releases/v1/events/${folder}/${generation}`;
  await Promise.all(entries.map(([path, body]) => putImmutable(store, `${root}/${path}`, canonicalStringify(body))));
  await putImmutable(store, `${root}/_complete.json`, canonicalStringify({ generation, objectCount: artifacts.size }));
  await updatePointer(store, 'pending-events.json', current => ({
    events: { ...(current?.events ?? {}), [folder]: `/${root}` },
    updatedAt: now
  }));
  return `/${root}`;
}

/**
 * The card-types database for ordering archetype cards. Ordering is optional,
 * so an unreadable or corrupt copy is logged and treated as missing rather
 * than stopping the publish; the cards then ship unmarked in category order.
 */
async function readCardTypes(read: <T>(key: string) => Promise<T | null>): Promise<CardTypesDatabase | null> {
  try {
    return await read<CardTypesDatabase>('assets/data/card-types.json');
  } catch (error) {
    warnEventCli(`Could not read card types (${error instanceof Error ? error.message : String(error)})`);
    return null;
  }
}

async function publishSource(input: string): Promise<void> {
  const source = (await loadJson(input)) as LabsSourceEvent;
  const accountId = requireEnv('R2_ACCOUNT_ID');
  const bucket = requireEnv('R2_BUCKET_NAME');
  const client = createR2Client({
    accountId,
    accessKeyId: requireEnv('R2_ACCESS_KEY_ID'),
    secretAccessKey: requireEnv('R2_SECRET_ACCESS_KEY')
  });
  const root = await publishLabsSource(
    source,
    key => readJson(client, bucket, key),
    createR2ObjectStore<{ events?: Record<string, string>; updatedAt?: string }>(client, bucket)
  );
  console.log(`[event-cli] Published immutable event ${root}`);
}

/**
 * Build a Labs source event's artifacts and publish them to an immutable root.
 * @param source - The Labs source record
 * @param read - Reads a JSON object from the bucket (null when missing, throws when unreadable)
 * @param store - The immutable event store
 * @returns The published root
 */
export async function publishLabsSource(
  source: LabsSourceEvent,
  read: <T>(key: string) => Promise<T | null>,
  store: ImmutableEventStore
): Promise<string> {
  const synonymDb = await read<SynonymDatabase>('assets/card-synonyms.json');
  const candidate = labsSourceToNormalized(source, { synonymDb });
  const validated = validateNormalizedEvent(candidate);
  if (!validated.ok) {
    throw new Error(
      `Invalid normalized event (${validated.errors.length} errors):\n  ${validated.errors.join('\n  ')}`
    );
  }
  const { date } = source.meta;
  const printPrices = await read<{ prices?: Record<string, number | null> }>(`assets/print-prices/${date}.json`);
  const artifacts = buildEventArtifacts(validated.value, {
    synonymDb,
    rollingCanonicals: true,
    printPrices: printPrices?.prices ?? null
  });
  orderArchetypeCards(artifacts, producerFacets(await readCardTypes(read), warnEventCli), warnEventCli);
  return publishEventArtifacts(store, eventFolder(source), artifacts);
}

const DATE_PREFIX_RE = /^(\d{4}-\d{2}-\d{2}),\s+/;

function extractDatePrefix(name: string): string | null {
  const m = DATE_PREFIX_RE.exec(name.trim());
  if (!m) {
    return null;
  }
  const candidate = m[1];
  const d = new Date(`${candidate}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === candidate ? candidate : null;
}

function stripDatePrefix(name: string): string {
  const text = name.trim();
  const m = DATE_PREFIX_RE.exec(text);
  return m ? text.slice(m[0].length).trim() : text;
}

/**
 * Rebuild the `reports/tournaments.json` catalog from event folder names:
 * dedupe by (date, display name), keeping the dated/lexicographically-smaller
 * entry; drop undated folders (online window, snapshots, trends); sort by date
 * descending then name. Ported from `rebuild_tournaments_json_from_reports`;
 * dated folders derive their date from the name, so no per-folder reads.
 * @param folders - Event folder names (without the `reports/` prefix)
 * @returns The catalog entries in canonical order
 */
export function buildTournamentCatalog(folders: string[]): string[] {
  // Dedupe by (date, lowercased display name).
  const byKey = new Map<string, string>();
  const order: string[] = [];
  for (const name of folders) {
    const dateIso = extractDatePrefix(name) ?? '';
    const key = `${dateIso}::${stripDatePrefix(name).toLowerCase()}`;
    const existing = byKey.get(key);
    if (existing === undefined) {
      byKey.set(key, name);
      order.push(key);
    } else {
      const existingDated = extractDatePrefix(existing) !== null;
      const candidateDated = extractDatePrefix(name) !== null;
      const replace = candidateDated !== existingDated ? candidateDated : name < existing;
      if (replace) {
        byKey.set(key, name);
      }
    }
  }
  const deduped = order.map(key => byKey.get(key)!);
  // Keep only dated entries.
  const dated = deduped.filter(name => extractDatePrefix(name) !== null);
  // Sort by date descending, then name (case-insensitive).
  return dated.sort((a, b) => {
    const da = extractDatePrefix(a)!;
    const db = extractDatePrefix(b)!;
    if (da !== db) {
      return da < db ? 1 : -1;
    }
    return a.toLowerCase() < b.toLowerCase() ? -1 : a.toLowerCase() > b.toLowerCase() ? 1 : 0;
  });
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  if (command === 'build') {
    const args = parseArgs(rest);
    const artifacts = await buildFromFile(args);
    if (args.outDir) {
      await writeLocal(artifacts, args.outDir);
    }
    return;
  }
  if (command === 'publish-source') {
    if (rest.length !== 2 || rest[0] !== '--input' || !rest[1]) {
      throw new Error('Usage: publish-source --input <labs-source.json>');
    }
    await publishSource(rest[1]);
    return;
  }
  throw new Error(`Unknown command "${command ?? ''}". Supported: build, publish-source`);
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  main().catch((error: unknown) => {
    console.error('[event-cli]', error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
