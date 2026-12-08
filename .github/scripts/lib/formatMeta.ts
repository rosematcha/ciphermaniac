/**
 * Builds every non-Standard format's report and the index that lists them.
 *
 * Each format is the Standard online meta's producer pointed at a different
 * scope (see shared/formats/registry). A format that fails keeps whatever it
 * last published and is named in the index's `failed` list, so one quiet or
 * broken format never holds back the others or the Standard data beside them.
 */

import {
  FORMAT_SCOPES,
  formatFolder,
  FORMATS_INDEX_PATH,
  type FormatScope,
  type FormatsIndex,
  type FormatsIndexEntry
} from '../../../shared/formats/registry';
import { windowDays, windowEnd } from '../../../shared/formats/window';
import { SET_CATALOG } from '../../../shared/data/canonicalPrint';
import type { CardEntry } from '../../../shared/onlineMeta/types';
import {
  type ArchetypeRule,
  matchArchetypeRule,
  ruleIcons,
  ruleThumbnails
} from '../../../shared/formats/archetypeRules';
import eternalRules from '../../../config/archetypes/eternal.json' with { type: 'json' };
import formatThumbnails from '../../../config/archetypes/format-thumbnails.json' with { type: 'json' };
import { BANLIST_FILE, type FormatBanlist } from '../../../shared/formats/banlist';
import { fetchEternalBanlist } from './eternalBanlist';
import { cityLeagueWindow, createPoliteFetcher, gatherCityLeagues } from './cityLeagues/index';
import { loadCityLeagueRules, nameCityLeagueDecks } from './cityLeagues/archetypes';
import { type OnlineMetaOptions, type ReportScope, runOnlineMeta } from './onlineMeta';
import { gatherMajors } from './limitlessMajors';
import { inputFingerprint } from './build/provenance';

export interface FormatMetaOptions extends Omit<OnlineMetaOptions, 'scope' | 'exclusions' | 'thumbnails'> {
  formats?: readonly FormatScope[];
  /** Hand-picked card thumbnails per format, keyed by archetype label. */
  thumbnails?: Record<string, Record<string, string[]>>;
  /** Hand-picked sprite icons per format, keyed by archetype label. */
  icons?: Record<string, Record<string, string[]>>;
  /** Reads a ban list source as JSON. Default: `fetch`. */
  fetchBanlistJson?: (url: string) => Promise<unknown>;
  /** Reads a limitlesstcg.com page for City Leagues. Default: the polite fetcher. */
  fetchPageText?: (url: string) => Promise<string>;
}

type BanlistLoader = (fetchJson: (url: string) => Promise<unknown>, now: Date) => Promise<FormatBanlist>;

/** Formats with a ban list worth showing, and where each one's list comes from. */
const FORMAT_BANLISTS: Record<string, BanlistLoader> = {
  eternal: fetchEternalBanlist
};

async function fetchJsonFromWeb(url: string): Promise<unknown> {
  const response = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!response.ok) {
    throw new Error(`${url} answered ${response.status}`);
  }
  return response.json();
}

/** Hand-picked card thumbnails, for archetypes whose names don't say which cards they play. */
const FORMAT_THUMBNAILS: Record<string, Record<string, string[]>> = formatThumbnails;

/** Hand-maintained archetype rules, for formats Limitless leaves unclassified. */
const FORMAT_RULES: Record<string, readonly ArchetypeRule[]> = {
  eternal: eternalRules.archetypes
};

/** The Pokémon types, as Limitless names Gym Leader Challenge decks. */
const POKEMON_TYPES = [
  'Grass',
  'Fire',
  'Water',
  'Lightning',
  'Fighting',
  'Psychic',
  'Darkness',
  'Metal',
  'Dragon',
  'Colorless',
  'Fairy'
] as const;

/**
 * Icons for formats whose archetypes are not Pokémon. A `type-` slug draws
 * the type's icon instead of a sprite (src/components/ArchetypeIcon).
 */
const FORMAT_ICONS: Record<string, Record<string, string[]>> = {
  glc: Object.fromEntries(POKEMON_TYPES.map(type => [type, [`type-${type.toLowerCase()}`]]))
};

/**
 * Pages fetched per run from limitlesstcg.com for City Leagues. At the polite
 * fetcher's spacing this is about fifteen minutes; an empty cache fills over a
 * few daily runs.
 */
const CITY_LEAGUE_FETCH_BUDGET = 600;

/**
 * Paging for a closed era, which Limitless lists years deep behind newer
 * events: about 19 pages of 500 reached 2023-11 in 2026-12. Paging stops at
 * the era's start, so the cap is far past where a working API ends; it only
 * bounds one that repeats pages.
 */
const CLOSED_ERA_PAGING = { pageSize: 500, maxPages: 1000 };

/**
 * limitlesstcg.com tournaments whose posted lists join a format, adding decks
 * but no report of their own. EFG: its era's Regionals, LAIC São Paulo and
 * Special Event Utrecht.
 */
const FORMAT_MAJORS: Record<string, readonly number[]> = {
  efg: [391, 392, 393, 394, 395, 396, 397, 398, 399, 404, 407, 408, 418]
};

/**
 * Bump to rebuild every closed era after a change to how reports are built.
 * Its own definition changing rebuilds one era without this.
 */
const CLOSED_ERA_BUILD = 1;

/** The Limitless Play query for a Play-sourced format; empty for any other source. */
function playFetch(format: FormatScope): ReportScope['fetch'] {
  const { source } = format;
  if (source.kind !== 'limitless-online') {
    return {};
  }
  return {
    formats: [source.format],
    query: { format: source.format, ...(source.organizerId ? { organizerId: source.organizerId } : {}) },
    ...(source.nameIncludes ? { nameIncludes: source.nameIncludes } : {}),
    ...(format.window.kind === 'range' ? CLOSED_ERA_PAGING : {})
  };
}

/**
 * The sets a closed era never had: those that went legal after its newest.
 * An event playing one ran after rotation. Empty for any other format.
 */
function laterSets(format: FormatScope): string[] {
  const sets = format.canon?.sets;
  if (format.window.kind !== 'range' || typeof sets !== 'object' || !sets.newest) {
    return [];
  }
  const limit = SET_CATALOG.find(entry => entry.code === sets.newest)?.legalFrom ?? '';
  return SET_CATALOG.filter(entry => (entry.legalFrom ?? '') > limit).map(entry => entry.code);
}

function closedEraFilter(format: FormatScope): Pick<ReportScope, 'offFormat'> {
  const later = new Set(laterSets(format));
  return later.size ? { offFormat: (card: CardEntry) => later.has(card.set ?? '') } : {};
}

/** The City League source for a run, reading through the run's store. */
function cityLeagueGather(format: FormatScope, options: FormatMetaOptions): NonNullable<ReportScope['gather']> {
  const days = windowDays(format.window, options.now);
  return async cardTypesDb => {
    const gathered = await gatherCityLeagues({
      store: options.store,
      fetchText: options.fetchPageText ?? createPoliteFetcher().fetchText,
      now: options.now,
      windowDays: days,
      cardTypesDb,
      fetchBudget: CITY_LEAGUE_FETCH_BUDGET
    });
    const window = cityLeagueWindow(options.now, days);
    const rules = await loadCityLeagueRules(
      () => options.fetchJson('/games/PTCG/decks', { env: { LIMITLESS_API_KEY: options.limitlessApiKey } }),
      options.warn ?? console.warn
    );
    const named = nameCityLeagueDecks(gathered.decks, rules);
    return {
      tournaments: gathered.tournaments,
      decks: named.decks,
      archetypeIcons: named.icons,
      windowStart: `${window.start}T00:00:00.000Z`,
      windowEnd: `${window.end}T00:00:00.000Z`
    };
  };
}

/** The producer scope for one format. */
export function formatReportScope(
  format: FormatScope,
  now: Date,
  icons: Record<string, string[]> = {},
  sources: Pick<ReportScope, 'gather' | 'supplement'> = {}
): ReportScope {
  const rules = FORMAT_RULES[format.id] ?? [];
  return {
    folder: formatFolder(format.id).replace(/^reports\//, ''),
    name: format.label,
    windowDays: windowDays(format.window, now),
    windowEnd: windowEnd(format.window, now),
    fetch: playFetch(format),
    ...sources,
    ...closedEraFilter(format),
    minFieldPlayers: format.minFieldPlayers,
    minMatchupFieldPlayers: format.minMatchupFieldPlayers,
    ...(FORMAT_BANLISTS[format.id] ? { keep: [BANLIST_FILE] } : {}),
    icons: { ...ruleIcons(rules), ...FORMAT_ICONS[format.id], ...icons },
    ...(format.canon ? { canon: format.canon } : {}),
    ...(format.archetypePages ? { archetypePages: format.archetypePages } : {}),
    ...(rules.length ? { classify: deck => matchArchetypeRule(deck.cards, rules)?.name ?? null } : {})
  };
}

function indexEntry(format: FormatScope, meta: Record<string, unknown>): FormatsIndexEntry {
  return {
    id: format.id,
    label: format.label,
    ...(format.windowLabel ? { window: format.windowLabel } : {}),
    events: Number(meta.tournamentCount) || 0,
    decks: Number(meta.deckTotal) || 0,
    windowStart: String(meta.windowStart ?? ''),
    windowEnd: String(meta.windowEnd ?? '')
  };
}

type FormatOutcome = { entry: FormatsIndexEntry; complete: boolean } | { failure: { id: string; message: string } };

/** Whether every event the run asked Limitless for answered. */
function fetchedEverything(meta: Record<string, unknown>): boolean {
  const skipped = (meta.skipped ?? {}) as Record<string, unknown[]>;
  return ['standingsFailures', 'detailsFailures', 'pairingsFailures'].every(key => !skipped[key]?.length);
}

/** A format's decks from outside Limitless Play: City Leagues, or a closed era's majors. */
function formatSources(format: FormatScope, options: FormatMetaOptions): Pick<ReportScope, 'gather' | 'supplement'> {
  if (format.source.kind === 'limitless-jp') {
    return { gather: cityLeagueGather(format, options) };
  }
  const majors = FORMAT_MAJORS[format.id];
  if (!majors) {
    return {};
  }
  const fetchText = options.fetchPageText ?? createPoliteFetcher().fetchText;
  return { supplement: cardTypesDb => gatherMajors(majors, fetchText, cardTypesDb) };
}

/** Build one format's report; a failure is caught and reported rather than thrown. */
async function runFormat(format: FormatScope, options: FormatMetaOptions): Promise<FormatOutcome> {
  const { formats: _formats, thumbnails = FORMAT_THUMBNAILS, icons = {}, ...shared } = options;
  try {
    const meta = await runOnlineMeta({
      ...shared,
      exclusions: {},
      thumbnails: { ...ruleThumbnails(FORMAT_RULES[format.id] ?? []), ...thumbnails[format.id] },
      scope: formatReportScope(format, shared.now, icons[format.id], formatSources(format, options))
    });
    return { entry: indexEntry(format, meta), complete: fetchedEverything(meta) };
  } catch (error) {
    return { failure: { id: format.id, message: (error as Error)?.message || String(error) } };
  }
}

/**
 * Refresh a format's ban list beside its report. A failed read keeps the
 * previous list rather than publishing none.
 */
async function publishBanlist(format: FormatScope, options: FormatMetaOptions): Promise<void> {
  const load = FORMAT_BANLISTS[format.id];
  if (!load) {
    return;
  }
  const folder = formatFolder(format.id).replace(/^reports\//, '');
  try {
    const banlist = await load(options.fetchBanlistJson ?? fetchJsonFromWeb, options.now);
    await options.store.write(`${options.reportsPrefix}/${folder}/${BANLIST_FILE}`, banlist);
  } catch (error) {
    (options.warn ?? console.warn)(`[format-meta] ${format.id} ban list not refreshed: ${(error as Error)?.message}`);
  }
}

/**
 * What a closed era's report is built from, or null for a rolling format. A
 * closed era's events never change, so it is rebuilt only when this does.
 */
function closedEraFingerprint(format: FormatScope, options: FormatMetaOptions): string | null {
  if (format.window.kind !== 'range') {
    return null;
  }
  const thumbnails = (options.thumbnails ?? FORMAT_THUMBNAILS)[format.id] ?? null;
  return inputFingerprint({
    build: CLOSED_ERA_BUILD,
    format,
    majors: FORMAT_MAJORS[format.id] ?? null,
    laterSets: laterSets(format),
    thumbnails,
    icons: options.icons?.[format.id] ?? null
  });
}

/**
 * One format's index entry: a closed era's previous entry while its inputs
 * are unchanged, else a fresh build, else (on failure) the previous entry.
 */
async function formatEntry(
  format: FormatScope,
  options: FormatMetaOptions,
  kept: FormatsIndexEntry | undefined
): Promise<{ entry?: FormatsIndexEntry; failure?: { id: string; message: string } }> {
  const fingerprint = closedEraFingerprint(format, options);
  if (fingerprint && kept?.fingerprint === fingerprint) {
    return { entry: kept };
  }
  const outcome = await runFormat(format, options);
  await publishBanlist(format, options);
  if (!('entry' in outcome)) {
    return { entry: kept, failure: outcome.failure };
  }
  // A closed era built while some requests failed is published but not
  // fingerprinted, so the next run builds it again.
  return { entry: fingerprint && outcome.complete ? { ...outcome.entry, fingerprint } : outcome.entry };
}

/**
 * Build every format, then write the index. Resolves with the index written.
 * @param options - Store, Limitless client, clock, and per-format overrides
 */
export async function runFormatMetas(options: FormatMetaOptions): Promise<FormatsIndex> {
  const { store, now, reportsPrefix, formats = FORMAT_SCOPES } = options;
  const warn = options.warn ?? (message => console.warn(message));
  // Keys follow the run's reports prefix, which is `reports` in production.
  const indexKey = `${reportsPrefix}/${FORMATS_INDEX_PATH.replace(/^reports\//, '')}`;
  const previous = await store.read<FormatsIndex>(indexKey);
  const entries: FormatsIndexEntry[] = [];
  const failed: NonNullable<FormatsIndex['failed']> = [];

  for (const format of formats) {
    const result = await formatEntry(
      format,
      options,
      previous?.formats.find(entry => entry.id === format.id)
    );
    if (result.failure) {
      warn(`[format-meta] ${format.id} failed; keeping its previous report: ${result.failure.message}`);
      failed.push(result.failure);
    }
    if (result.entry) {
      entries.push(result.entry);
    }
  }

  const index: FormatsIndex = {
    generatedAt: now.toISOString(),
    formats: entries,
    ...(failed.length ? { failed } : {})
  };
  await store.write(indexKey, index);
  return index;
}
