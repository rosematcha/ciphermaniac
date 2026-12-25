/**
 * Online-meta producer: builds the "Online - Last 14 Days" report set.
 *
 * This is orchestration around the shared builders: tournaments and decks come
 * from the one shared fetcher (shared/onlineMeta/tournamentFetcher, which
 * owns the field-size policy, the event floor, the exclusion config, and the
 * fetch-failure budgets), success tags from the frozen SUCCESS_TAG_POLICY,
 * card reports from shared/data/reports/cardReport, archetype grouping from
 * shared/data/archetypes/build, and the card-usage index from
 * shared/data/reports/cardUsage. Deck ids keep the old producer's 12-char
 * sha1 prefix so published artifacts stay stable.
 *
 * Everything the run touches arrives through `OnlineMetaOptions`: the store it
 * reads and publishes to, the Limitless fetch, and the clock. The entry script
 * (run-online-meta.ts) supplies R2 and the network; tests supply memory.
 */

import { aggregateOnlineWinRate } from '../../../shared/data/archetypes/winRate';
import type { CardTypesDatabase } from '../../../shared/data/cardTypesDatabase.js';
import { deckOrderedItems, producerFacets } from '../../../shared/data/cardOrder.js';
import {
  generateArchetypeTrends,
  MIN_MATCHUP_GAMES,
  pairingRounds
} from '../../../shared/data/analysis/archetypeTrends.js';
import { generateReportFromDecks, listedDeckCount } from '../../../shared/data/reports/cardReport.js';
import { type ArchetypeBuildResult, buildArchetypeReports } from '../../../shared/data/archetypes/build.js';
import { onlineArchetypeOptions } from '../../../shared/data/reports/onlineArtifacts.js';
import { buildCardUsageIndex } from '../../../shared/data/reports/cardUsage.js';
import { buildListIndex, listRowIds } from '../../../shared/data/reports/listIndex.js';
import { type ArchetypeRoundsPayload, encodeRounds } from '../../../shared/data/reports/archetypeRounds.js';
import { buildCardSuccessIndex } from '../../../shared/data/reports/cardSuccess.js';
import { decodeTournamentDetails, decodeTournamentList } from '../../../shared/api/limitlessDecoders.js';
import {
  cardUidOrName,
  parseCardUid,
  requireSynonymDatabase,
  type SynonymDatabase
} from '../../../shared/data/cardIdentity.js';
import { makeFormatResolver } from '../../../shared/data/canonicalPrint';
import { type ArchetypePages, type FormatCanon, TOP_ARCHETYPE_PAGES } from '../../../shared/formats/registry';
import { runR2Batch } from './r2.mjs';

const R2_WRITE_CONCURRENCY = 24;
import type { fetchLimitlessJson } from './onlineFetch';
import {
  compileExclusions,
  DEFAULT_MIN_FIELD_PLAYERS,
  fetchRecentOnlineTournaments,
  gatherDecks,
  utcDayWindow
} from '../../../shared/onlineMeta/index.js';
import type {
  CardEntry,
  DiagnosticsCollector,
  FetchTournamentsOptions,
  GatheredDeck,
  OnlineTournamentSummary
} from '../../../shared/onlineMeta/types.js';
import { partitionDecks } from './build/deckShards';
import { isOnlineReportRelativeKey } from './build/capturedScope';

const WINDOW_DAYS = 14;
const CACHE_REFRESH_LOOKBACK_DAYS = 30;
export const ONLINE_META_FOLDER = 'Online - Last 14 Days';
export const ONLINE_META_CACHE_CONTROL = 'public, max-age=21600';
const MAX_PAGES = 15;
/**
 * Smallest field whose pairings feed the matchup matrix. Shares tolerate an
 * 8-player event; a win rate built from its three rounds does not.
 */
const MIN_MATCHUP_FIELD_PLAYERS = 16;
const DECK_ID_LENGTH = 12;

/** What a run had to leave out, by reason. */
export type SkippedInputs = Record<string, unknown[] | undefined>;

/**
 * What one report covers: where it is published, its window, which Limitless
 * events feed it, and the field floors its numbers are computed against.
 */
export interface ReportScope {
  /** Folder under the reports prefix, e.g. `Online - Last 14 Days` or `Formats/rspk`. */
  folder: string;
  /** `meta.json`'s `name`. */
  name: string;
  windowDays: number;
  /** When the window closes. Default: the run's clock, a rolling window. */
  windowEnd?: Date;
  fetch: Pick<FetchTournamentsOptions, 'formats' | 'query' | 'nameIncludes' | 'pageSize' | 'maxPages'>;
  minFieldPlayers: number;
  minMatchupFieldPlayers: number;
  /**
   * Emit sprite icons on archetype index entries: the ones Limitless sent in
   * standings, overridden by these. Standard leaves this unset and keeps its
   * index shape; its icons come from the site-wide icon map instead.
   */
  icons?: Record<string, string[]>;
  /** Files another producer writes into this report's folder, which the sweep must spare. */
  keep?: readonly string[];
  /**
   * Decks from somewhere other than Limitless Play's API. The source owns its
   * window, and its events carry no pairings, so the report has no matchups.
   */
  gather?: (cardTypesDb: CardTypesDatabase | null) => Promise<GatheredSource>;
  /** Throws when the report must not replace the one published; given what the run had to skip. */
  accept?: (skipped: SkippedInputs) => void;
  /** Limitless Play events to add by id, whatever their date and format. */
  events?: readonly string[];
  /**
   * Sets the format never had. A card with no print outside them is off
   * format; a later reprint of a legal card is not. An event in the window
   * where any list plays one ran under the next format, so the whole event is
   * left out. From an event in `events`, only that list is.
   */
  laterSets?: readonly string[];
  /**
   * Decks from events off Limitless Play that join the Play events, such as a
   * closed era's Regionals. They carry no pairings, so they add no matchups.
   */
  supplement?: (cardTypesDb: CardTypesDatabase | null) => Promise<DeckPopulation>;
  /** Name a deck by hand-maintained rules; null keeps the archetype Limitless gave it. */
  classify?: (deck: GatheredDeck) => string | null;
  /** The format's own print choice; Standard leaves this unset and keeps the global canonical. */
  canon?: FormatCanon;
  /** Which archetypes get a page; absent means those with 0.5% of the decks. */
  archetypePages?: ArchetypePages;
}

/** A report's events and the decks they contributed. */
export interface DeckPopulation {
  tournaments: OnlineTournamentSummary[];
  decks: GatheredDeck[];
}

/** What a non-Play source gathered, and the days it covered (ISO, end exclusive). */
export interface GatheredSource extends DeckPopulation {
  windowStart: string;
  windowEnd: string;
  /** Sprite icons by archetype name, for names the source gave its decks. */
  archetypeIcons?: Record<string, string[]>;
}

/** The Standard online meta. */
export const STANDARD_SCOPE: ReportScope = {
  folder: ONLINE_META_FOLDER,
  name: ONLINE_META_FOLDER,
  windowDays: WINDOW_DAYS,
  fetch: {},
  minFieldPlayers: DEFAULT_MIN_FIELD_PLAYERS,
  minMatchupFieldPlayers: MIN_MATCHUP_FIELD_PLAYERS,
  archetypePages: TOP_ARCHETYPE_PAGES
};

/** Where the run reads its inputs and publishes the report. */
export interface OnlineMetaStore {
  /** The value, or null when verifiably absent; a failed read must throw. */
  read<T>(key: string): Promise<T | null>;
  write(key: string, value: unknown): Promise<void>;
  list(prefix: string): Promise<string[]>;
  /** Delete exact keys; must throw rather than report a refused key as deleted. */
  remove(keys: string[]): Promise<number>;
}

export interface OnlineMetaOptions {
  store: OnlineMetaStore;
  fetchJson: typeof fetchLimitlessJson;
  limitlessApiKey: string;
  now: Date;
  /** Key prefix the report folder sits under, e.g. `reports`. */
  reportsPrefix: string;
  exclusions: Parameters<typeof compileExclusions>[0];
  thumbnails: Record<string, string[]>;
  /** The report to build. Default {@link STANDARD_SCOPE}. */
  scope?: ReportScope;
  generateMaster?: boolean;
  generateArchetypes?: boolean;
  /**
   * Refetch a wider window and delete the published folder before rewriting
   * it. The delete happens only once a complete report is in hand (P-03).
   */
  cleanRefresh?: boolean;
  log?: (message: string) => void;
  warn?: (message: string) => void;
}

/** The options with defaults applied, plus what this run has published so far. */
interface Run extends Required<Omit<OnlineMetaOptions, 'scope'>> {
  scope: ReportScope;
  limitlessEnv: { LIMITLESS_API_KEY: string };
  basePath: string;
  published: Set<string>;
  /** `tournamentId\0playerId` of each off-format list, whose games don't count either. */
  leftOut: Set<string>;
}

function startRun(options: OnlineMetaOptions): Run {
  const scope = options.scope ?? STANDARD_SCOPE;
  return {
    ...options,
    scope,
    generateMaster: options.generateMaster ?? true,
    generateArchetypes: options.generateArchetypes ?? true,
    cleanRefresh: options.cleanRefresh ?? false,
    log: options.log ?? (message => console.log(message)),
    warn: options.warn ?? (message => console.warn(message)),
    limitlessEnv: { LIMITLESS_API_KEY: options.limitlessApiKey },
    basePath: `${options.reportsPrefix}/${scope.folder}`,
    published: new Set(),
    leftOut: new Set()
  };
}

type PairingData = import('../../../shared/data/analysis/archetypeTrends.js').PairingData;
type PairingsFailure = { tournamentId: string; name: string; message: string };

/**
 * Fetches pairings and standings for the tournaments whose fields are large
 * enough for a matchup record to mean anything.
 */
async function gatherPairingsData(
  run: Run,
  tournaments: OnlineTournamentSummary[]
): Promise<{ pairingsData: PairingData[]; failures: PairingsFailure[] }> {
  const pairingsData: PairingData[] = [];
  const failures: PairingsFailure[] = [];

  run.log(`[online-meta] Fetching pairings data for ${tournaments.length} tournaments...`);

  for (const tournament of tournaments) {
    const counts = (player: unknown) => !run.leftOut.has(`${tournament.id}\u0000${player}`);
    try {
      const [pairings, standings] = await Promise.all([
        run.fetchJson(`/tournaments/${tournament.id}/pairings`, { env: run.limitlessEnv }),
        run.fetchJson(`/tournaments/${tournament.id}/standings`, { env: run.limitlessEnv })
      ]);

      if (!Array.isArray(pairings) || !Array.isArray(standings)) {
        throw new Error('pairings or standings are not a list');
      }
      pairingsData.push({
        tournamentId: tournament.id,
        pairings: (pairings as NonNullable<PairingData['pairings']>).filter(
          match => counts(match.player1) && counts(match.player2)
        ),
        standings: standings as PairingData['standings']
      });
    } catch (error) {
      run.warn(`[online-meta] Failed to fetch pairings for ${tournament.name}: ${(error as Error).message}`);
      failures.push({ tournamentId: tournament.id, name: tournament.name, message: (error as Error).message });
    }
  }

  run.log(`[online-meta] Gathered pairings data for ${pairingsData.length} tournaments`);
  return { pairingsData, failures };
}

/** Publish one object of the report, remembering it so the sweep below spares it. */
async function publish(run: Run, relativeKey: string, data: unknown): Promise<void> {
  const key = `${run.basePath}/${relativeKey}`;
  await run.store.write(key, data);
  run.published.add(key);
}

/**
 * Delete what this run superseded: anything in the folder that is no longer
 * part of the report's shape, and any archetype, deck shard, list index or
 * cardSuccess object the run was responsible for rewriting but did not write.
 */
async function removeSupersededOnlineObjects(run: Run): Promise<number> {
  const { basePath, published } = run;
  const existing = await run.store.list(`${basePath}/`);
  const archetypePrefix = `${basePath}/archetypes/`;
  const listIndexPrefix = `${basePath}/decks/`;
  const kept = new Set(run.scope.keep ?? []);
  const stale = existing.filter(key => {
    const relative = key.slice(`${basePath}/`.length);
    if (kept.has(relative)) {
      return false;
    }
    if (!isOnlineReportRelativeKey(relative)) {
      return true;
    }
    if (key.startsWith(listIndexPrefix) || key.startsWith(archetypePrefix)) {
      return !published.has(key);
    }
    if (run.generateArchetypes && key === `${basePath}/lists.json`) {
      return !published.has(key);
    }
    return run.generateMaster && key === `${basePath}/cardSuccess.json` && !published.has(key);
  });
  return run.store.remove(stale);
}

async function loadCardTypesDatabase(run: Run): Promise<CardTypesDatabase | null> {
  const key = 'assets/data/card-types.json';
  const data = await run.store.read<CardTypesDatabase>(key);
  if (data) {
    run.log(`[online-meta] Loaded card types database (${Object.keys(data).length} entries) from ${key}`);
    return data;
  }
  run.warn('[online-meta] Card types database not found; continuing without enrichment');
  return null;
}

async function loadCardSynonyms(run: Run): Promise<SynonymDatabase> {
  const key = 'assets/card-synonyms.json';
  const data = requireSynonymDatabase(await run.store.read<SynonymDatabase>(key), key);
  run.log(`[online-meta] Loaded card synonyms (${Object.keys(data.synonyms).length} entries) from ${key}`);
  return data;
}

/** One 2021 event numbers Sun & Moon promos `SM30`, where every other source says `30`. */
function plainPromoNumber(card: CardEntry): CardEntry {
  return card.set === 'SMP' ? { ...card, number: String(card.number).replace(/^SM/, '') } : card;
}

/** The deck under the scope's own archetype rules, when one of them names it. */
function reclassify(deck: GatheredDeck, scope: ReportScope): GatheredDeck {
  const name = scope.classify?.(deck);
  if (!name) {
    return deck;
  }
  const archetypeId = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return { ...deck, archetype: name, archetypeId, archetypeSource: 'format-rules' };
}

interface GatheredWindow {
  tournaments: OnlineTournamentSummary[];
  decks: GatheredDeck[];
  diagnostics: DiagnosticsCollector;
  /** The days a non-Play source covered, when it set its own window. */
  span?: { start: string; end: string };
}

/** Gather from the scope's own source instead of Limitless Play. */
async function gatherFromSource(
  run: Run,
  gather: NonNullable<ReportScope['gather']>,
  cardTypesDb: CardTypesDatabase | null
): Promise<GatheredWindow & { fetchWindowDays: number }> {
  const source = await gather(cardTypesDb);
  if (!source.decks.length) {
    throw new Error('No decklists gathered from the source');
  }
  return {
    tournaments: source.tournaments,
    decks: source.decks.map(deck => reclassify({ ...deck, id: deck.id.slice(0, DECK_ID_LENGTH) }, run.scope)),
    diagnostics: { archetypeIcons: source.archetypeIcons ?? {} },
    span: { start: source.windowStart, end: source.windowEnd },
    fetchWindowDays: run.scope.windowDays
  };
}

/**
 * Fetch and gather the report window. In clean-refresh mode a wider window is
 * fetched so the Limitless cache is repopulated, but the published report is
 * always the WINDOW_DAYS window — never silently widened while labelled
 * "Last 14 Days" (P-30). Tournaments that contributed no decks (below the
 * field floor, failed standings) are dropped so the report's tournament list
 * is exactly its deck population.
 */
async function gatherWindow(
  run: Run,
  cardTypesDb: CardTypesDatabase | null,
  resolveUid?: (uid: string) => string
): Promise<GatheredWindow & { fetchWindowDays: number }> {
  const { now, fetchJson, limitlessEnv, scope } = run;
  if (scope.gather) {
    return gatherFromSource(run, scope.gather, cardTypesDb);
  }
  const end = scope.windowEnd ?? now;
  const reportWindow = utcDayWindow(end, scope.windowDays);
  const fetchWindowDays = run.cleanRefresh ? Math.max(scope.windowDays, CACHE_REFRESH_LOOKBACK_DAYS) : scope.windowDays;
  const fetchWindow = utcDayWindow(end, fetchWindowDays);
  const diagnostics: DiagnosticsCollector = {};

  run.log(`[online-meta] Gathering tournaments ${fetchWindow.start.toISOString()} .. ${fetchWindow.end.toISOString()}`);
  const listed = await fetchRecentOnlineTournaments(limitlessEnv, fetchWindow.start, {
    windowEnd: fetchWindow.lastInstant,
    maxPages: MAX_PAGES,
    diagnostics,
    exclusions: compileExclusions(run.exclusions),
    fetchJson,
    ...scope.fetch
  });
  const named = await fetchNamedEvents(run);
  const fetched = [...named, ...listed.filter(({ id }) => !scope.events?.includes(id))];
  run.log(
    `[online-meta] Found ${fetched.length} eligible tournaments (${diagnostics.excludedTournaments?.length || 0} excluded by config)`
  );

  const gathered = await gatherDecks(limitlessEnv, fetched, diagnostics, {
    cardTypesDb,
    fetchJson,
    minFieldPlayers: scope.minFieldPlayers
  });
  if (!gathered.length) {
    throw new Error('No decklists gathered from online tournaments');
  }

  const reportStartMs = reportWindow.start.getTime();
  const inWindow = fetched.filter(tournament => {
    const dateMs = Date.parse(tournament.date);
    return Number.isFinite(dateMs) && dateMs >= reportStartMs;
  });
  if (!inWindow.length) {
    throw new Error(
      `No tournaments fall within the ${scope.windowDays}-day report window ` +
        `(fetched ${fetched.length} over ${fetchWindowDays} days); ` +
        'refusing to publish a mislabelled report'
    );
  }

  const deckCounts = new Map<string, number>();
  for (const deck of gathered) {
    deckCounts.set(deck.tournamentId, (deckCounts.get(deck.tournamentId) || 0) + 1);
  }
  const tournaments = inWindow.filter(tournament => (deckCounts.get(tournament.id) || 0) > 0);
  const tournamentIds = new Set(tournaments.map(tournament => tournament.id));
  const decks = gathered
    .filter(deck => tournamentIds.has(deck.tournamentId))
    .map(deck =>
      reclassify({ ...deck, id: deck.id.slice(0, DECK_ID_LENGTH), cards: deck.cards.map(plainPromoNumber) }, scope)
    );
  if (!decks.length) {
    throw new Error('No decklists remained after report-window filtering');
  }

  const population = await withSupplement(run, withoutOffFormat(run, { tournaments, decks }, resolveUid), cardTypesDb);
  return { ...population, diagnostics, fetchWindowDays };
}

/** The scope's hand-picked events. One that can't be read fails the run, as a missing major does. */
async function fetchNamedEvents(run: Run): Promise<OnlineTournamentSummary[]> {
  return Promise.all(
    (run.scope.events ?? []).map(async (id): Promise<OnlineTournamentSummary> => {
      const raw = await run.fetchJson(`/tournaments/${id}/details`, { env: run.limitlessEnv });
      const [summary] = decodeTournamentList([raw]).rows;
      if (!summary) {
        throw new Error(`Limitless event ${id} has no readable details`);
      }
      const { platform, organizer } = decodeTournamentDetails(raw);
      return {
        id,
        name: summary.name,
        date: summary.date,
        format: summary.format ?? null,
        platform: platform ?? null,
        game: summary.game ?? 'PTCG',
        players: summary.players ?? null,
        organizer: organizer?.name ?? null,
        organizerId: organizer?.id ?? null
      };
    })
  );
}

/** Leave out what plays a card the format never had: whole events, or single lists of a hand-picked one. */
function withoutOffFormat(
  run: Run,
  population: DeckPopulation,
  resolveUid: (uid: string) => string = uid => uid
): DeckPopulation {
  const later = new Set(run.scope.laterSets);
  if (!later.size) {
    return population;
  }
  const isLater = ({ name, set, number }: CardEntry) =>
    later.has(parseCardUid(resolveUid(cardUidOrName(name, set, number)))?.set ?? '');
  const offFormat = new Set(population.decks.filter(deck => deck.cards.some(isLater)));
  offFormat.forEach(deck => run.leftOut.add(`${deck.tournamentId}\u0000${deck.playerId}`));
  const dropped = new Set([...offFormat].map(deck => deck.tournamentId));
  run.scope.events?.forEach(id => dropped.delete(id));
  run.log(`[online-meta] ${offFormat.size} list(s) play off-format cards; left out ${dropped.size} whole event(s)`);
  return {
    tournaments: population.tournaments.filter(tournament => !dropped.has(tournament.id)),
    decks: population.decks.filter(deck => !offFormat.has(deck) && !dropped.has(deck.tournamentId))
  };
}

/** Add the scope's events from off Limitless Play, in date order with the rest. */
async function withSupplement(
  run: Run,
  population: DeckPopulation,
  cardTypesDb: CardTypesDatabase | null
): Promise<DeckPopulation> {
  if (!run.scope.supplement) {
    return population;
  }
  const extra = await run.scope.supplement(cardTypesDb);
  return {
    tournaments: [...population.tournaments, ...extra.tournaments].sort(
      (first, second) => Date.parse(second.date) - Date.parse(first.date)
    ),
    decks: [
      ...population.decks,
      ...extra.decks.map(deck => reclassify({ ...deck, id: deck.id.slice(0, DECK_ID_LENGTH) }, run.scope))
    ]
  };
}

function buildMeta(
  run: Run,
  window: GatheredWindow & { fetchWindowDays: number },
  archetypes: { minDecks: number; pairingsFailures: PairingsFailure[]; unordered: string[] }
): Record<string, unknown> {
  const { now, scope } = run;
  const reportWindow = utcDayWindow(scope.windowEnd ?? now, scope.windowDays);
  const { diagnostics } = window;
  const fields = diagnostics.tournamentFields || {};
  const span = window.span ?? { start: reportWindow.start.toISOString(), end: reportWindow.end.toISOString() };
  return {
    name: scope.name,
    source: scope.gather ? 'limitless-jp' : 'limitless-online',
    generatedAt: now.toISOString(),
    windowStart: span.start,
    windowEnd: span.end,
    deckTotal: window.decks.length,
    tournamentCount: window.tournaments.length,
    ...(scope.archetypePages ? { archetypeMax: scope.archetypePages.max } : { archetypeMinPercent: 0.5 }),
    archetypeMinDecks: archetypes.minDecks,
    refreshMode: run.cleanRefresh,
    refreshLookbackDays: window.fetchWindowDays,
    // What the numbers were computed against, so a reader never has to guess.
    fieldPolicy: {
      population: 'players with a placing',
      minFieldPlayers: scope.minFieldPlayers,
      minMatchupFieldPlayers: scope.minMatchupFieldPlayers,
      minMatchupGames: MIN_MATCHUP_GAMES
    },
    unplacedEntries: diagnostics.entriesWithoutPlacing?.length || 0,
    excluded: diagnostics.excludedTournaments || [],
    skipped: {
      belowMinimum: diagnostics.tournamentsBelowMinimum || [],
      standingsFailures: diagnostics.standingsFetchFailures || [],
      detailsFailures: diagnostics.detailsFetchFailures || [],
      pairingsFailures: archetypes.pairingsFailures,
      unorderedArchetypes: archetypes.unordered
    },
    tournaments: window.tournaments.map(t => ({
      id: t.id,
      name: t.name,
      date: t.date,
      // `players` is the field the report was computed against; `registered`
      // is what Limitless lists, late registrations and no-shows included.
      players: fields[t.id]?.fieldSize ?? t.players,
      registered: fields[t.id]?.registered ?? t.players,
      format: t.format,
      platform: t.platform,
      organizer: t.organizer
    }))
  };
}

interface TrendBuildInput {
  archetypes: ArchetypeBuildResult;
  tournaments: OnlineTournamentSummary[];
  synonymDb: SynonymDatabase;
  pairingsData: PairingData[];
  /** The report's exclusive window end, from its meta.json. */
  windowEnd: string;
  /** The scope's own print choice, as the card reports use it. */
  resolveUid?: (uid: string) => string;
}

function buildArchetypeTrends(
  run: Run,
  input: TrendBuildInput
): Map<string, ReturnType<typeof generateArchetypeTrends>> {
  const trendsByBase = new Map<string, ReturnType<typeof generateArchetypeTrends>>();
  if (!run.generateArchetypes) {
    return trendsByBase;
  }
  const failures: string[] = [];
  for (const file of input.archetypes.files) {
    const decks = input.archetypes.decksByBase.get(file.base);
    if (!decks) {
      continue;
    }
    try {
      const archetypeName = file.displayName || file.base.replace(/_/g, ' ');
      trendsByBase.set(
        file.base,
        generateArchetypeTrends(
          decks as unknown as Parameters<typeof generateArchetypeTrends>[0],
          input.tournaments,
          input.synonymDb,
          { pairingsData: input.pairingsData, archetypeName, windowEnd: input.windowEnd, resolveUid: input.resolveUid }
        )
      );
    } catch (error) {
      failures.push(`${file.base}: ${(error as Error)?.message || error}`);
    }
  }
  if (failures.length) {
    throw new Error(`Trend generation failed for ${failures.length} archetype(s): ${failures.join('; ')}`);
  }
  return trendsByBase;
}

/**
 * A scope's own print choice: the resolver the builders key cards by, and the
 * `canonicalizedAt` marker that tells the browser to leave those prints alone
 * rather than remap them to the global canonical.
 */
interface ScopeCanonicalization {
  resolveUid: (uid: string) => string;
  canonicalizedAt: string;
}

function scopeCanonicalization(run: Run, synonymDb: SynonymDatabase): ScopeCanonicalization | null {
  if (!run.scope.canon) {
    return null;
  }
  return {
    resolveUid: makeFormatResolver(synonymDb, run.scope.canon),
    canonicalizedAt: synonymsDate(synonymDb) ?? run.now.toISOString().slice(0, 10)
  };
}

/**
 * The day the synonym database the prints were chosen with was generated. It changes only when the
 * mappings do, where the run date changed every day and so rewrote every unchanged format file.
 */
export function synonymsDate(synonymDb: SynonymDatabase): string | null {
  const generated = (synonymDb as { metadata?: { generated?: unknown } }).metadata?.generated;
  return typeof generated === 'string' && /^\d{4}-\d{2}-\d{2}/.test(generated) ? generated.slice(0, 10) : null;
}

/** The marker a payload built with a scope's own prints carries; empty for Standard. */
function canonicalMarker(canonicalization: ScopeCanonicalization | null): { canonicalizedAt?: string } {
  return canonicalization ? { canonicalizedAt: canonicalization.canonicalizedAt } : {};
}

interface PublishInput {
  reportDecks: GatheredDeck[];
  masterReport: unknown;
  cardSuccess: ReturnType<typeof buildCardSuccessIndex>;
  archetypes: ArchetypeBuildResult;
  trendsByBase: Map<string, ReturnType<typeof generateArchetypeTrends>>;
  pairingsData: PairingData[];
  meta: unknown;
  /** Set when the scope keys cards by its own prints. */
  canonicalizedAt?: string;
}

async function publishMaster(run: Run, input: PublishInput): Promise<void> {
  if (!run.generateMaster) {
    run.log('[online-meta] Skipping master.json (GENERATE_MASTER=false)');
    return;
  }
  run.log('[online-meta] Uploading master.json...');
  await publish(run, 'master.json', input.masterReport);
  if (!input.cardSuccess) {
    run.log('[online-meta] Skipping cardSuccess.json (no deck met the field-size floor)');
    return;
  }
  run.log(
    `[online-meta] Uploading cardSuccess.json (${input.cardSuccess.successTotal}/${input.cardSuccess.deckTotal} decks ${input.cardSuccess.tag})...`
  );
  await publish(run, 'cardSuccess.json', input.cardSuccess);
}

/** Each archetype's rounds, keyed to the rows of the `lists.json` built from the same decks. */
function onlineRoundsBuilder(
  decks: readonly GatheredDeck[],
  pairingsData: readonly PairingData[]
): (archetypeDecks: readonly GatheredDeck[]) => ArchetypeRoundsPayload | null {
  const listIds = listRowIds(decks);
  const listOf = new Map(decks.map((deck, i) => [deck, listIds[i]]));
  const archetypeOf = new Map(
    decks.flatMap(deck => (deck.playerId ? [[`${deck.tournamentId}\u0000${deck.playerId}`, deck.archetype]] : []))
  );
  const rounds = pairingRounds(pairingsData, archetypeOf);
  return archetypeDecks =>
    encodeRounds(
      archetypeDecks.map(deck => ({
        list: listOf.get(deck) ?? -1,
        rounds: (deck.playerId && rounds.get(`${deck.tournamentId}\u0000${deck.playerId}`)) || []
      }))
    );
}

async function publishArchetypes(run: Run, input: PublishInput): Promise<void> {
  if (!run.generateArchetypes) {
    run.log('[online-meta] Skipping archetype reports (GENERATE_ARCHETYPES=false)');
    return;
  }
  const { files, index, decksByBase } = input.archetypes;
  run.log('[online-meta] Uploading archetype reports...');
  await publish(
    run,
    'archetypes/index.json',
    index.map(entry => ({
      ...entry,
      winRateAggregate: aggregateOnlineWinRate(input.trendsByBase.get(entry.name)?.matchups ?? {}, entry.label)
    }))
  );
  const usage = buildCardUsageIndex(files);
  await publish(
    run,
    'cardUsage.json',
    input.canonicalizedAt ? { ...usage, canonicalizedAt: input.canonicalizedAt } : usage
  );
  const listIndex = buildListIndex(input.reportDecks);
  const roundsOf = onlineRoundsBuilder(input.reportDecks, input.pairingsData);
  if (listIndex) {
    await publish(run, 'lists.json', listIndex);
  }
  // Each write is a HEAD and maybe a PUT, all latency: run them wide, as release capture does.
  await runR2Batch(
    files,
    async file => {
      await publish(run, `archetypes/${file.base}/cards.json`, file.data);
      const trends = input.trendsByBase.get(file.base);
      if (trends) {
        await publish(run, `archetypes/${file.base}/trends.json`, trends);
      }
      const rounds = roundsOf((decksByBase.get(file.base) ?? []) as GatheredDeck[]);
      if (rounds) {
        await publish(run, `archetypes/${file.base}/rounds.json`, rounds);
      }
    },
    R2_WRITE_CONCURRENCY
  );
  const deckShards = partitionDecks(
    input.reportDecks,
    files.map(file => ({ base: file.base, decks: (decksByBase.get(file.base) ?? []) as GatheredDeck[] }))
  );
  await runR2Batch(deckShards, shard => publish(run, shard.path, shard.decks), R2_WRITE_CONCURRENCY);
  await publish(run, 'decks/index.json', deckShards.map(shard => shard.path).sort());
  const removed = await removeSupersededOnlineObjects(run);
  run.log(`[online-meta] Removed ${removed} superseded or duplicate object(s)`);
}

async function publishReport(run: Run, input: PublishInput): Promise<void> {
  if (run.cleanRefresh) {
    run.log(`[online-meta] Clean refresh: deleting existing ${run.basePath} artifacts before rebuild...`);
    const keys = await run.store.list(`${run.basePath}/`);
    const deleted = await run.store.remove(keys);
    run.log(`[online-meta] Deleted ${deleted}/${keys.length} objects from ${run.basePath}/`);
  }
  await publishMaster(run, input);
  await publishArchetypes(run, input);
  run.log('[online-meta] Uploading meta.json (pointer, written last)...');
  await publish(run, 'meta.json', input.meta);
  const components = [
    run.generateMaster ? 'master' : null,
    run.generateArchetypes ? `${input.archetypes.files.length} archetypes` : null
  ];
  run.log(`[online-meta] Uploaded ${components.filter(Boolean).join(' + ')} to ${run.basePath}`);
}

/** The icon map a scope emits on its archetype index, or nothing for Standard. */
function scopeIconConfig(
  scope: ReportScope,
  diagnostics: DiagnosticsCollector
): { iconConfig?: Record<string, string[]> } {
  return scope.icons ? { iconConfig: { ...diagnostics.archetypeIcons, ...scope.icons } } : {};
}

/** Build the report and publish it; resolves with the meta pointer it wrote. */
export async function runOnlineMeta(options: OnlineMetaOptions): Promise<Record<string, unknown>> {
  const run = startRun(options);

  // NOTE: In clean-refresh mode the existing artifacts are deleted only
  // AFTER a complete, validated report is in hand (see below), so a fetch outage
  // or an empty report window can no longer wipe production (P-03).

  const cardTypesDb = await loadCardTypesDatabase(run);
  const synonymDb = await loadCardSynonyms(run);
  const canonicalization = scopeCanonicalization(run, synonymDb);
  const resolveUid = canonicalization?.resolveUid;
  const window = await gatherWindow(run, cardTypesDb, resolveUid);
  const { tournaments: reportTournaments, decks: reportDecks, diagnostics } = window;
  run.log(`[online-meta] Archetype classification summary: ${JSON.stringify(diagnostics.archetypeClassification)}`);

  // Gather pairings data for matchup analysis, from fields large enough to
  // carry a matchup record.
  const fields = diagnostics.tournamentFields || {};
  // A non-Play source has no pairings to read.
  const matchupTournaments = run.scope.gather
    ? []
    : reportTournaments.filter(
        tournament => (fields[tournament.id]?.fieldSize || 0) >= run.scope.minMatchupFieldPlayers
      );
  const { pairingsData, failures: pairingsFailures } = await gatherPairingsData(run, matchupTournaments);

  run.log(`[online-meta] Aggregating ${reportDecks.length} decks`);
  // Decklist-less standings entries stay in the deck list — they're real decks
  // in the meta and carry an archetype — but they can't contribute a card, so
  // card inclusion divides by the listed decks only (D13).
  const marker = canonicalMarker(canonicalization);
  const masterReport = {
    ...generateReportFromDecks(
      reportDecks as unknown as Parameters<typeof generateReportFromDecks>[0],
      listedDeckCount(reportDecks as unknown as Parameters<typeof listedDeckCount>[0]),
      synonymDb,
      { resolveUid }
    ),
    ...marker
  };
  // The 'preserve' online profile: case-preserving group keys (D3
  // quirk), the scope's page floor (0.5% unless it names one), fraction percent, deckCount-desc ordering,
  // thumbnails on index entries. The "Other" bucket stays in
  // the denominator but gets no page.
  const archetypes = buildArchetypeReports(
    reportDecks as unknown as Parameters<typeof buildArchetypeReports>[0],
    synonymDb,
    {
      ...onlineArchetypeOptions(run.thumbnails, cardTypesDb, masterReport, run.scope.archetypePages),
      ...scopeIconConfig(run.scope, diagnostics),
      resolveUid
    }
  );
  // Cards ship in deck order so the archetype page never loads card data to sort.
  const facets = producerFacets(cardTypesDb, message => run.warn(`[online-meta] ${message}`));
  for (const file of archetypes.files) {
    Object.assign(
      file.data,
      marker,
      deckOrderedItems(file.data.items, facets, message => run.warn(`[online-meta] ${file.base}: ${message}`))
    );
  }

  const meta = buildMeta(run, window, {
    minDecks: archetypes.minDecks,
    pairingsFailures,
    unordered: archetypes.files.filter(file => !('itemOrder' in file.data)).map(file => file.base)
  });

  run.scope.accept?.(meta.skipped as SkippedInputs);

  // Pre-generate every archetype's trends BEFORE any destructive step. Trend
  // generation is pure/in-memory, so a failure here signals a real bug — surface
  // it now, while the previous report is still intact, rather than publishing
  // new decks alongside stale (or missing) trends (P-31).
  const trendsByBase = buildArchetypeTrends(run, {
    archetypes,
    tournaments: reportTournaments,
    synonymDb,
    pairingsData,
    windowEnd: String(meta.windowEnd),
    resolveUid
  });

  // Per-card finish rates, computed with the trends above and for the same
  // reason (P-31): it is pure, in-memory work, so a bug here must surface while
  // the previous report is still whole rather than between two uploads.
  const cardSuccess = buildCardSuccessIndex(
    reportDecks as unknown as Parameters<typeof buildCardSuccessIndex>[0],
    synonymDb,
    { resolveUid }
  );

  await publishReport(run, {
    reportDecks,
    masterReport,
    cardSuccess,
    archetypes,
    trendsByBase,
    pairingsData,
    meta,
    ...marker
  });
  return meta;
}
