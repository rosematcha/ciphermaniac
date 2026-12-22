import { A, useLocation, useNavigate, useParams, useSearchParams } from '@solidjs/router';
import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  ErrorBoundary,
  type JSX,
  lazy,
  on,
  Show,
  Suspense
} from 'solid-js';
import { Key } from '@solid-primitives/keyed';
import {
  fetchArchetype,
  fetchArchetypes,
  fetchOnlineTrendReport,
  fetchPricesFor,
  getArchetypeIconMap,
  normalizeArchetypeKey,
  resolveArchetypeIcons,
  type TrendTimelinePoint
} from '../lib/data';
import { fetchArchive, findArchivedArchetype } from '../lib/data/archive';
import { fetchDeckHistory } from '../lib/data/history';
import { useTournament } from '../lib/tournamentContext';
import { ONLINE_META_NAME } from '../lib/constants';
import type { ArchetypeIndexEntry, ArchetypeReport, CardItem } from '../types';
import { cardUid } from '../../shared/data/cardIdentity';
import { tabId, TabPanel, Tabs } from '@ciphermaniac/design/components/Tabs';
import { EmptyState } from '../components/EmptyState';
import { FanTranslationCredited } from '../components/FanTranslationCredit';
import { hasJapanOnlyCard } from '../../shared/data/japanOnlyCards';
import { ArchiveBanner } from '../components/ArchiveBanner';
import { Skeleton } from '@ciphermaniac/design/components/Skeleton';
import { ArchetypeIcons } from '../components/ArchetypeIcon';
import { CardList } from '../components/CardList';
import { MatchupsPanel } from '../components/MatchupsPanel';
import { latestValue, resolved } from '../lib/resource';
import { fetchArchetypeWinRate, type WinRateAggregate } from '../lib/archetypeWinRate';
import { matchPointWilson, sampleTier } from '../lib/confidence';
import { formatRange } from '../components/matchupsPanel/model';
import { estimateDeckCost } from '../lib/deckCost';
import { cardSections } from './archetypePage/cardSections';
import { shareTrend } from './archetypePage/shareTrend';
import { createListsState, ListsControls } from './archetypePage/listsControls';
import { buildPool, cardLists, type FilterSpec, isFiltered, poolItems, subset } from './archetypePage/filterModel';
import { FilterStrip } from './archetypePage/FilterStrip';
import { History } from './history/History';
import { createHistoryNavigation } from './history/landing';
import { historyHref, type HistoryView, historyView, type Place } from './history/model';
import '../styles/pages/archetype.css';
import '../styles/pages/archetype-tiers.css';

type ArchTab = 'cards' | 'lists' | 'matchups' | 'history';

const TAB_OPTIONS: { value: ArchTab; label: string }[] = [
  { value: 'cards', label: 'All cards' },
  { value: 'lists', label: 'Lists' },
  { value: 'matchups', label: 'Matchups' }
];
/** Offered only to a deck with something in it. */
const HISTORY_TAB: (typeof TAB_OPTIONS)[number] = { value: 'history', label: 'History' };

/**
 * The tab an address asks for. The tabs it no longer has ('core', 'tech' and 'advanced' became All
 * cards) land on All cards, as does no tab at all.
 */
const tabIn = (param: unknown): ArchTab =>
  [...TAB_OPTIONS, HISTORY_TAB].find(option => option.value === param)?.value ?? 'cards';

/** Cards under this inclusion % wait behind each section's end cell. */
const CUT_PCT = 10;

// The Lists tab's body (table, filmstrip, deck) loads with the tab, not the page.
const ListsTab = lazy(() => import('./archetypePage/ListsTab'));

export function ArchetypePage() {
  const params = useParams<{ slug: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const { tournament } = useTournament();
  const [searchParams, setSearchParams] = useSearchParams();

  const [report] = createResource(
    () => ({ t: tournament(), slug: params.slug }),
    ({ t, slug }) => fetchArchetype(t, slug)
  );
  const [index] = createResource(tournament, fetchArchetypes);

  // Non-suspending reads (see lib/resource.ts): the report is param-keyed
  // (`resolved` — show the skeleton on slug change, not the previous
  // archetype's cards), the index is tournament-scoped (`latestValue`).
  const indexData = () => latestValue(index);

  // Case-insensitive slug redirect: if the URL slug doesn't exist verbatim but
  // matches an index entry under a different casing, hop to the canonical URL.
  createEffect(() => {
    if (!report.error) {
      return;
    }
    const entries = indexData();
    if (!entries) {
      return;
    }
    const lower = params.slug.toLowerCase();
    const match = entries.find(a => a.name.toLowerCase() === lower);
    if (match && match.name !== params.slug) {
      navigate(`/archetypes/${match.name}${location.search}`, { replace: true });
    }
  });
  // Deferred: the archive is only needed for the fallback, so don't fetch it
  // until the live lookup has failed for a slug the scope's index lacks; a
  // failure on a slug the scope does have stays a load error. A falsy source
  // keeps createResource idle; a missing file reads as "not archived".
  const absentFromScope = () => {
    const entries = resolved(index);
    const lower = params.slug.toLowerCase();
    return entries !== undefined && !entries.some(a => a.name.toLowerCase() === lower);
  };
  const [archive] = createResource(() => (report.error && absentFromScope() ? 'fallback' : undefined), fetchArchive);
  // The open tab stays in the address, so Back and a shared link return to it; All cards is the
  // default and stays out. The signal opens a tab before the router has caught up with the address.
  const [tab, setTab] = createSignal(tabIn(searchParams.tab));
  createEffect(on(() => tabIn(searchParams.tab), setTab, { defer: true }));
  const openTab = (next: ArchTab) => {
    setTab(next);
    setSearchParams({ tab: next === 'cards' ? undefined : next }, { replace: true });
  };

  // Archive fallback. Fires when the live archetype lookup has settled with an
  // error (404 from R2) and the archive recorded this slug. The same page
  // renders, sourced from the report the archive names.
  const liveReport = () => resolved(report) ?? null;
  const archived = createMemo(() => {
    const payload = liveReport() || report.loading ? null : resolved(archive);
    return payload ? findArchivedArchetype(payload, params.slug, tournament()) : null;
  });
  const archiveEvent = () => archived()?.event ?? null;
  const [archiveReport] = createResource(archived, ({ event, slug }) => fetchArchetype(event, slug));
  const [archiveIndex] = createResource(archiveEvent, fetchArchetypes);

  // An idle resource keeps its last value; reading the archived report only
  // while one applies keeps a navigation from showing the previous archetype's.
  const effectiveReport = createMemo<ArchetypeReport | null | undefined>(() =>
    archived() ? resolved(archiveReport) : liveReport()
  );
  const effectiveIndex = createMemo<ArchetypeIndexEntry[] | undefined>(() =>
    archived() ? resolved(archiveIndex) : indexData()
  );
  const effectiveTournament = () => archiveEvent() ?? tournament();

  const slug = () => archived()?.slug ?? params.slug;
  const indexEntry = createMemo(() => effectiveIndex()?.find(a => a.name === slug()));
  const label = createMemo(() => indexEntry()?.label || slug());

  const [history] = createResource(() => slug().toLowerCase(), fetchDeckHistory);
  const historyRows = createMemo(() => historyView(resolved(history), effectiveTournament()));
  const navigation = createHistoryNavigation({
    report: effectiveTournament,
    loading: () => report.loading || archiveReport.loading || history.loading,
    spot: () => document.getElementById(tabId('archetype', 'cards'))
  });
  // A row opens the deck's cards in that report; the tab in each address brings Back to History.
  const openPlace = (key: string, href: string) => {
    navigation.go(key, href);
    setTab('cards');
  };

  const showEmpty = createMemo(() => {
    // The fallback waits on the scope's index to know the slug is absent.
    if (effectiveReport() || report.loading || index.loading) {
      return false;
    }
    return !archive.loading && !(archived() && archiveReport.loading);
  });

  createEffect(() => {
    const l = label();
    if (l) {
      document.title = `${l} — Ciphermaniac`;
    }
  });

  return (
    <>
      {/* Keyed, so a body going away with its report never reads the next one's absence. */}
      <Show
        keyed
        when={tab() === 'history' && history.loading ? undefined : effectiveReport()}
        fallback={
          <Show when={showEmpty()} fallback={<ArchetypeSkeleton />}>
            <EmptyState
              title="Couldn't load this archetype."
              description={`The archetype "${params.slug}" doesn't exist in the current scope, or its report failed to load.`}
              actions={
                <A href='/archetypes' class='btn btn-secondary'>
                  Back to all archetypes
                </A>
              }
            />
          </Show>
        }
      >
        {current => (
          <ArchetypeBody
            slug={slug()}
            label={label()}
            tournament={effectiveTournament()}
            report={current}
            indexEntry={indexEntry()}
            indexEntries={effectiveIndex()}
            indexPending={archived() ? archiveIndex.loading : index.loading}
            archivedFrom={archiveEvent()}
            tab={tab() === 'history' && !historyRows() ? 'cards' : tab()}
            onTabChange={openTab}
            history={historyRows()}
            historyHref={place =>
              historyHref(`/archetypes/${encodeURIComponent(place.slug ?? params.slug.toLowerCase())}`, place.key)
            }
            onGo={openPlace}
            left={navigation.left()}
          />
        )}
      </Show>
    </>
  );
}

interface ArchetypeBodyProps {
  slug: string;
  label: string;
  tournament: string;
  report: ArchetypeReport;
  indexEntry: ArchetypeIndexEntry | undefined;
  indexEntries: ArchetypeIndexEntry[] | undefined;
  /** The scope's archetype index is still loading. */
  indexPending: boolean;
  /** Key of the report the archive opened the deck from, when the selected scope lacks it. */
  archivedFrom: string | null;
  tab: ArchTab;
  onTabChange: (t: ArchTab) => void;
  history: HistoryView | null;
  historyHref: (place: Place) => string;
  onGo: (key: string, href: string) => void;
  /** The History row Back has returned to. */
  left: string | null;
}

function ArchetypeBody(props: ArchetypeBodyProps) {
  const sharePct = () => {
    const p = props.indexEntry?.percent;
    if (p === null || p === undefined || !Number.isFinite(p)) {
      return null;
    }
    return p.toFixed(1);
  };

  // Scope total: the denominator behind the archetype's meta share. Derived
  // from the entry's own deckCount/percent pair (exact by construction) rather
  // than summing the index, which under-counts scopes whose index omits
  // below-threshold archetypes and would disagree with the displayed share.
  const metaTotal = createMemo(() => {
    const entry = props.indexEntry;
    const count = entry?.deckCount;
    const pct = entry?.percent;
    if (!count || !pct || !Number.isFinite(pct) || pct <= 0) {
      return null;
    }
    return Math.round((count * 100) / pct);
  });

  // Aggregate event win rate. The online index ships it precomputed from the
  // same matchup rows the Matchups tab reads; other scopes compute it from
  // those rows, once the index has settled without it.
  const indexedWinRate = () => props.indexEntry?.winRateAggregate;
  const [winRate] = createResource(
    () =>
      props.indexPending || indexedWinRate() ? null : { t: props.tournament, slug: props.slug, label: props.label },
    ({ t, slug, label }) => fetchArchetypeWinRate(t, slug, label)
  );
  const wr = () => indexedWinRate() ?? resolved(winRate);

  const iconSlugs = () =>
    resolveArchetypeIcons(
      { name: props.slug, label: props.label, icons: props.indexEntry?.icons },
      getArchetypeIconMap()
    );

  // Typical-list cost from card prices; null (renders nothing) when coverage is thin.
  const [prices] = createResource(
    () => ({ t: props.tournament, items: props.report.items as CardItem[] }),
    ({ t, items }) =>
      fetchPricesFor(
        t,
        items.map(i => cardUid(i.name, i.set, i.number))
      )
  );
  const deckCost = createMemo(() => {
    const p = latestValue(prices);
    return p ? estimateDeckCost(props.report.items as CardItem[], p) : null;
  });

  // 30-day usage sparkline. The online trend file carries a daily share timeline
  // per archetype; match this archetype's slug and hand its points to the
  // sparkline. Only fetched on the online scope (the only one with a trend
  // file); an archived report is never on it.
  const trendEligible = () => props.tournament === ONLINE_META_NAME;
  const [trendReport] = createResource(trendEligible, fetchOnlineTrendReport);
  const trendTimeline = createMemo<TrendTimelinePoint[] | null>(() => {
    const payload = resolved(trendReport);
    if (!payload) {
      return null;
    }
    const key = normalizeArchetypeKey(props.slug);
    const series =
      payload.trendReport.series.find(s => s.base === props.slug) ??
      payload.trendReport.series.find(s => normalizeArchetypeKey(s.base) === key);
    const points = series?.timeline ?? [];
    return points.length >= 2 ? points : null;
  });

  // Lists back the filters on every tab (the online index is ~1.4 MB raw), and
  // stay loaded, so switching tabs never refetches.
  const listsState = createListsState();
  const [archetypeLists] = createResource(
    () => ({ t: props.tournament, names: [props.slug, props.label] }),
    ({ t, names }) => import('./archetypePage/loadLists').then(m => m.fetchArchetypeLists(t, names)).catch(() => [])
  );
  const listsData = () => latestValue(archetypeLists);
  const pool = createMemo(() => {
    const lists = listsData();
    return lists ? buildPool(lists) : undefined;
  });
  // A scope without a list index (an event built before lists.json)
  // has nothing to filter: it keeps the report, and the controls stay in place
  // but inert, so the page doesn't shift when that becomes known.
  const filterable = () => (pool()?.lists.length ?? 1) > 0;
  // Filtered, All cards counts the lists the filters leave (see cardLists);
  // otherwise it shows the report. A filter set before the lists land keeps
  // the report on screen, dimmed, until there is something to count.
  const filtered = () => filterable() && isFiltered(listsState.spec());
  const waiting = () => filtered() && !pool();
  const cardItems = createMemo<CardItem[]>(() => {
    const items = props.report.items as CardItem[];
    const p = pool();
    if (!filtered() || !p) {
      return items;
    }
    return poolItems(p, cardLists(p, listsState.spec()), items);
  });
  const sections = createMemo(() => cardSections(cardItems()));
  // Matchups count the rounds of the scope's own pilots whose lists pass. The
  // venue doesn't apply, as the scope's rounds are all its own venue's, so it
  // is ignored there and kept for the other tabs.
  const matchupSpec = (): FilterSpec => ({ ...listsState.spec(), venue: 'all' });
  const matchupFiltered = () => filterable() && isFiltered(matchupSpec());
  const matchupLists = createMemo(() => {
    const p = pool();
    const spec = matchupSpec();
    if (!matchupFiltered() || !p) {
      return null;
    }
    const ids = new Set(
      subset(p, spec)
        .filter(l => !l.list.secondary)
        .map(l => l.list.record.id)
    );
    return (list: number) => ids.has(list);
  });

  const bothVenues = createMemo(() => {
    const venues = new Set((listsData() ?? []).map(l => l.venue));
    return venues.size > 1;
  });

  return (
    <FanTranslationCredited when={hasJapanOnlyCard(props.report.items as CardItem[])}>
      <Show when={props.archivedFrom}>{event => <ArchiveBanner event={event()} />}</Show>
      <section class='hero arche-hero'>
        <h1 class='arche-title'>
          <ArchetypeIcons slugs={iconSlugs()} size={30} />
          <span>{props.label}</span>
        </h1>
        {/* Every figure renders from first paint and fills in as its request
            lands, so a late win rate or price never reflows the row. */}
        <dl class='arche-figs'>
          <ShareStat
            share={sharePct()}
            total={metaTotal()}
            decks={props.report.deckTotal}
            trend={
              <Show when={trendEligible()}>
                <TrendMark points={trendTimeline()} />
              </Show>
            }
          />
          <WinRateStat loading={!wr() && (props.indexPending || winRate.loading)} agg={wr()} />
          <CostStat loading={prices.loading} cost={deckCost()?.cost ?? null} />
        </dl>
      </section>

      <section>
        <div class='arche-toolbar' classList={{ 'is-history': props.tab === 'history' }}>
          <Tabs
            id='archetype'
            options={props.history ? [...TAB_OPTIONS, HISTORY_TAB] : TAB_OPTIONS}
            selected={props.tab}
            onSelect={props.onTabChange}
          />
          <div
            class='arche-toolbar-controls has-filters'
            classList={{ 'is-inert': !filterable() }}
            inert={!filterable()}
          >
            <ListsControls state={listsState} bothVenues={props.tab !== 'matchups' && bothVenues()} />
          </div>
        </div>
        <Show when={props.tab !== 'history'}>
          <FilterStrip
            pool={pool()}
            state={props.tab === 'matchups' ? { ...listsState, spec: matchupSpec } : listsState}
            label={props.label}
          />
        </Show>

        <TabPanel tabs='archetype' selected={props.tab}>
          <Show when={props.tab === 'cards'}>
            <Show
              when={sections().length > 0}
              fallback={
                <EmptyState
                  title={filtered() ? 'No lists match these filters.' : 'No cards in this report.'}
                  actions={
                    filtered() ? (
                      <button type='button' class='btn btn-secondary' onClick={() => listsState.reset()}>
                        Clear filters
                      </button>
                    ) : undefined
                  }
                />
              }
            >
              <div class='arche-cards' classList={{ 'is-waiting': waiting() }} aria-busy={waiting()}>
                <Key each={sections()} by='title'>
                  {section => (
                    <div class='arche-tier'>
                      <CardList
                        title={section().title}
                        items={section().items}
                        emptyMessage='No cards in this report.'
                        cutPct={CUT_PCT}
                      />
                    </div>
                  )}
                </Key>
              </div>
            </Show>
          </Show>

          <Show when={props.tab === 'lists'}>
            {/* Its own boundaries: loading the chunk shows the tab's skeleton, not
              the app's, and a failed chunk costs the tab, not the page. */}
            <ErrorBoundary fallback={<p class='muted'>Couldn't load the lists. Reload the page.</p>}>
              <Suspense fallback={<Skeleton height='320px' />}>
                <ListsTab
                  label={props.label}
                  lists={listsData()}
                  pool={pool()}
                  state={listsState}
                  credited={trendEligible()}
                />
              </Suspense>
            </ErrorBoundary>
          </Show>

          <Show when={props.tab === 'matchups'}>
            <MatchupsPanel
              slug={props.slug}
              label={props.label}
              tournament={props.tournament}
              indexEntries={props.indexEntries}
              lists={matchupLists()}
              waiting={matchupFiltered() && !pool()}
            />
          </Show>

          <Show when={props.tab === 'history' && props.history}>
            {view => (
              <div class='hx-panel'>
                <History view={view()} href={props.historyHref} onGo={props.onGo} left={props.left} />
              </div>
            )}
          </Show>
        </TabPanel>
      </section>
    </FanTranslationCredited>
  );
}

/** One figure in the hero: a skeleton until its data lands. */
function Stat(props: {
  label: JSX.Element;
  loading?: boolean;
  lead?: boolean;
  muted?: boolean;
  children: JSX.Element;
}) {
  return (
    <div class='fig arche-fig' classList={{ 'is-lead': props.lead, 'is-muted': props.muted }}>
      <dt>{props.label}</dt>
      <dd>
        {/* Inline and inside the line box, so the figure keeps its height when it lands. */}
        <Show
          when={!props.loading}
          fallback={<Skeleton inline width='64px' height='1em' style={{ 'vertical-align': 'top' }} />}
        >
          {props.children}
        </Show>
      </dd>
    </div>
  );
}

/**
 * Meta share, its deck total on hover and its trend arrow beside it; the deck
 * count when the scope has no share.
 */
function ShareStat(props: { share: string | null; total: number | null; decks: number; trend: JSX.Element }) {
  const tip = (share: string) => (props.total ? `${share}% of ${props.total.toLocaleString()} decks` : undefined);
  return (
    <Show when={props.share} fallback={<Stat label='Decks'>{props.decks.toLocaleString()}</Stat>}>
      {share => (
        <Stat lead label='Meta share'>
          <span title={tip(share())}>{share()}%</span>
          {props.trend}
        </Stat>
      )}
    </Show>
  );
}

/** Which way the share moved over the online trend window; the numbers are on hover. */
function TrendMark(props: { points: TrendTimelinePoint[] | null }) {
  const trend = createMemo(() => (props.points ? shareTrend(props.points.map(p => p.share)) : null));
  return (
    <Show when={trend()}>
      {t => (
        <span class={`arche-trend is-${t().dir}`} role='img' aria-label={t().tip} title={t().tip}>
          {t().arrow}
        </span>
      )}
    </Show>
  );
}

/**
 * Match win rate. A thin sample shows a dash, and anything short of solid is
 * muted; the game count and 95% interval are on hover.
 */
function WinRateStat(props: { loading: boolean; agg: WinRateAggregate | undefined }) {
  const games = () => props.agg?.games ?? 0;
  const tip = () => {
    const ci = props.agg ? matchPointWilson(props.agg.wins, props.agg.ties, props.agg.games) : null;
    const count = `${games().toLocaleString()} games`;
    return ci ? `${count}, 95% interval ${formatRange(ci)}` : games() > 0 ? count : undefined;
  };
  const value = () => {
    const rate = props.agg?.winRate;
    return rate === null || rate === undefined || sampleTier(games()) === 'thin' ? '—' : `${rate.toFixed(1)}%`;
  };
  return (
    <Stat loading={props.loading} muted={games() > 0 && sampleTier(games()) !== 'solid'} label='Win rate'>
      <span title={tip()}>{value()}</span>
    </Stat>
  );
}

/** Market price of a typical list; a dash when price coverage is too thin to say. */
function CostStat(props: { loading: boolean; cost: number | null }) {
  return (
    <Stat loading={props.loading} label='Typical list'>
      {props.cost === null ? '—' : `$${Math.round(props.cost).toLocaleString()}`}
    </Stat>
  );
}

function ArchetypeSkeleton() {
  return (
    <>
      {/* The figures' stand-in shares the title row, as they do, so the page
          doesn't shift when the report lands. */}
      <section class='hero arche-hero'>
        <Skeleton width='280px' height='44px' />
        <Skeleton width='300px' height='40px' />
      </section>
      <section>
        <Skeleton height='44px' />
        <div style={{ 'margin-top': '24px' }}>
          <Skeleton height='320px' />
        </div>
      </section>
    </>
  );
}
