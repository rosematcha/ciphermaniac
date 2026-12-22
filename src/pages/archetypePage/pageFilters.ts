/**
 * The archetype page's filters: the lists behind them, which venue each tab
 * shows, and what each tab counts.
 */
import { createMemo, createResource, createSignal } from 'solid-js';
import { ONLINE_META_NAME } from '../../lib/constants';
import type { SourceFilter } from '../../lib/matchups';
import { latestValue } from '../../lib/resource';
import { buildPool, type FilterSpec, isFiltered, type PageTab, subset, tabView } from './filterModel';
import { createListsState, type VenueMenu } from './listsControls';
import type { ArchetypeLists } from './loadLists';
import type { Venue } from './listsModel';
import type { MatchupTotals } from './deckFiles';
import { fetchMajorsMatchups, fetchMajorsRounds } from './majorMatchups';
import { fetchArchetypeRounds } from '../../lib/data/matchups';

interface PageFiltersProps {
  slug: string;
  label: string;
  tournament: string;
  tab: PageTab;
}

/** What the page has when the lists' own code doesn't load: the online scope is then missing both venues. */
const noLists = (tournament: string): ArchetypeLists => ({
  lists: [],
  majors: [],
  missing: tournament === ONLINE_META_NAME ? ['online', 'live'] : [],
  listed: null
});

const loader = () => import('./loadLists');

/** The rounds of the lists the filters leave, by event, as list numbers repeat between events. */
function sourceFilter(...[pool, spec]: Parameters<typeof subset>): SourceFilter {
  const kept = new Map<string, Set<number>>();
  for (const { list } of subset(pool, spec)) {
    kept.set(list.source, (kept.get(list.source) ?? new Set()).add(list.record.id));
  }
  return tournament => list => kept.get(tournament)?.has(list) ?? false;
}

export function createPageFilters(props: PageFiltersProps) {
  // Lists back the filters on every tab (the online index is ~1.4 MB raw), and
  // stay loaded, so switching tabs never refetches.
  const state = createListsState();
  const [loaded, { refetch }] = createResource(
    () => ({ t: props.tournament, names: [props.slug, props.label] }),
    ({ t, names }) =>
      loader()
        .then(m => m.fetchArchetypeLists(t, names))
        .catch(() => noLists(t))
  );
  const data = () => latestValue(loaded);
  const lists = () => data()?.lists;
  const lost = () => data()?.missing ?? [];
  const pool = createMemo(() => {
    const all = lists();
    return all ? buildPool(all) : undefined;
  });
  // A scope without a list index (an event built before lists.json)
  // has nothing to filter: it keeps the report, and the controls stay in place
  // but inert, so the page doesn't shift when that becomes known.
  const filterable = () => (lists()?.length ?? 1) > 0 || lost().length > 0;

  // The online scope counts its majors beside its own lists, under one venue
  // menu shared by every tab. Until a venue is picked All cards opens on Online,
  // which is what its report counts, and the other tabs on Both.
  // Matchups can know of its majors before the lists do, so its menu comes with its table.
  const [summed, setSummed] = createSignal<readonly string[]>([]);
  const pooled = createMemo(
    () => lost().length > 0 || summed().length > 0 || new Set(lists()?.map(list => Boolean(list.secondary))).size > 1
  );
  const bothVenues = createMemo(() => new Set(lists()?.map(list => list.venue)).size > 1);
  const home = (): FilterSpec['venue'] => (pooled() && props.tab === 'cards' ? 'online' : 'all');
  const venue = () => state.venue() ?? home();
  const menu = (): VenueMenu | null =>
    pooled() || (props.tab !== 'matchups' && bothVenues())
      ? { value: venue(), home: home(), majors: pooled() ? (data()?.majors ?? summed()) : null }
      : null;
  const view = createMemo(() => tabView(props.tab, pool(), { ...state.spec(), venue: venue() }, pooled()));

  // Matchups counts rounds, so its panel answers for what didn't load there.
  const missing = (): Venue[] =>
    props.tab !== 'matchups' && view().recount ? lost().filter(v => venue() === 'all' || venue() === v) : [];
  const retry = () => void refetch();

  const matchupFiltered = () => filterable() && isFiltered(view().spec);
  const matchupLists = createMemo(() => {
    const { pool: counted, spec } = view();
    return props.tab === 'matchups' && matchupFiltered() && counted ? sourceFilter(counted, spec) : null;
  });
  /** Start the rounds a filter on Matchups recounts, while its menu is open. */
  const warmRounds = async () => {
    const { tournament, slug, tab } = props;
    if (tab === 'matchups') {
      const totals = await matchups.loadTotals(tournament, slug);
      if (totals) {
        await Promise.all([fetchArchetypeRounds(tournament, slug), fetchMajorsRounds(totals.majors)]);
      }
    }
  };
  const onMenu = () => void warmRounds().catch(() => {});
  /** The Matchups panel's share of the filters. */
  const matchups = {
    get lists() {
      return matchupLists();
    },
    get waiting() {
      return matchupFiltered() && !pool();
    },
    // Both until the lists say the deck was only played online.
    get venue() {
      return props.tournament === ONLINE_META_NAME && (pooled() || !pool()) ? venue() : 'online';
    },
    get missingLists() {
      return lost();
    },
    get listed() {
      return data()?.listed ?? null;
    },
    loadTotals: async (tournament: string, slug: string): Promise<MatchupTotals | null> => {
      const totals = tournament === ONLINE_META_NAME ? await (await loader()).fetchMatchupTotals(slug) : null;
      const majors = totals?.majors ?? [];
      // A deck left behind can answer after the one now showing.
      if (slug === props.slug) {
        setSummed(majors.some(([, , folder]) => folder) ? majors.map(([key]) => key) : []);
      }
      return totals;
    },
    loadMajors: (slug: string, totals: MatchupTotals | null) =>
      totals
        ? fetchMajorsRounds(totals.majors)
        : loader()
            .then(m => m.fetchInPersonMajors())
            .then(majors => fetchMajorsMatchups(majors, slug)),
    onVenue: state.setVenue,
    onRetry: retry
  };

  return { state, lists, pool, filterable, menu, onMenu, view, missing, retry, matchups };
}
