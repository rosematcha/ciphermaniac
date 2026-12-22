import {
  changeFrom,
  deltaToneClass,
  formatDeltaPp,
  formatDeltaRange,
  formatRange,
  formatShare,
  formatWinRate,
  rateToneClass,
  type SortKey,
  sortRows,
  type SortState
} from './matchupsPanel/model';
import { A } from '@solidjs/router';
import { createEffect, createMemo, createResource, createSignal, For, Match, on, Show, Switch } from 'solid-js';
import {
  fetchArchetypeMatchupsOnline,
  fetchArchetypeRounds,
  fetchArchetypes,
  fetchMatchupProfiles,
  type MatchupProfilesPayload,
  normalizeArchetypeKey,
  type OnlineMatchupRecord
} from '../lib/data';
import {
  gaugeWidth,
  type MatchupRowCore,
  type MatchupSummary,
  pooledShares,
  type RoundsSource,
  type RoundTally,
  rowsFromMajorsProfile,
  rowsFromOnlineMatchups,
  rowsFromRounds,
  shownMatchups,
  type SourceFilter,
  summarizeMatchups,
  tallySources
} from '../lib/matchups';
import { latestValue, resolved } from '../lib/resource';
import { followRowLink } from '../lib/rowLink';
import { type DifferenceRange, matchPointWilson } from '../lib/confidence';
import type { ArchetypeIndexEntry } from '../types';
import type { Venue } from '../pages/archetypePage/listsModel';
import type { MajorMatchups } from '../pages/archetypePage/majorMatchups';
import type { MatchupTotals } from '../pages/archetypePage/deckFiles';
import { SortTh } from '@ciphermaniac/design/components/SortTh';
import { EmptyState } from './EmptyState';
import { VenueMissing } from './VenueMissing';
import { Skeleton } from '@ciphermaniac/design/components/Skeleton';
import { buildArchetypeIndexByKey, OpponentCell, resolveOpponentMeta } from './OpponentCell';
import '../styles/pages/archetype.css';

interface MatchupsPanelProps {
  slug: string;
  label: string;
  tournament: string;
  /** Forwarded from ArchetypePage so the panel reuses the already-loaded index. */
  indexEntries?: ArchetypeIndexEntry[];
  /** Whether a pilot's list (its row in its event's `lists.json`) passes the page's filters; null when nothing filters. */
  lists: SourceFilter | null;
  /** A filter is set but the lists it reads haven't landed. */
  waiting: boolean;
  /** Whose rounds count, when the scope counts its majors beside its own; else 'online', its own alone. */
  venue: Venue | 'all';
  /** The online scope's lists per archetype key, which count the decks its index leaves out; null until they land. */
  listed: ReadonlyMap<string, number> | null;
  /** Loads the archetype's records already summed; null where there are none and its rounds must be counted. */
  loadTotals: (tournament: string, slug: string) => Promise<MatchupTotals | null>;
  /** Loads the archetype's rounds at every in-person major. */
  loadMajors: (slug: string, totals: MatchupTotals | null) => Promise<MajorMatchups[]>;
  /** Venues whose lists didn't load, which a filter can't count. */
  missingLists: readonly Venue[];
  onVenue: (venue: Venue) => void;
  /** Load the missing lists again. */
  onRetry: () => void;
}

interface FieldRow extends MatchupRowCore {
  opponentSlug: string | null;
  iconSlugs: string[];
  /** The share the row is placed by. */
  prevalence: number | null;
  /** The share it shows, which can land after its place is set. */
  share: () => number | null;
  /** Whether this row renders a win rate (meets the floor, or fills the top-N guarantee). */
  shown: boolean;
  /** A mirror held at even; a filtered mirror counts its pilots' rounds and is toned like any row. */
  evenMirror: boolean;
  /** Change from every round, when a filter is on. */
  change: { delta: number; interval: DifferenceRange | null } | null;
}

interface Tallies {
  all: Map<string, RoundTally>;
  kept: Map<string, RoundTally>;
  filtered: boolean;
}

/**
 * The panel's fetched data, read without suspending (see lib/resource.ts). The
 * archetype's summed record comes first, and its rounds only once a filter
 * must recount them or there is no sum. Scopes without them (events built before the
 * file, snapshots) read the precomputed matchup tables instead.
 */
function useMatchupsData(props: MatchupsPanelProps) {
  const [totals] = createResource(
    () => ({ t: props.tournament, slug: props.slug }),
    ({ t, slug }) => props.loadTotals(t, slug).catch(() => null)
  );
  const recount = createMemo(
    () => resolved(totals) === null || (!totals.loading && (props.waiting || Boolean(props.lists)))
  );
  const [rounds, { refetch: refetchRounds }] = createResource(
    () => recount() && { t: props.tournament, slug: props.slug },
    ({ t, slug }) => fetchArchetypeRounds(t, slug).catch(() => null)
  );
  const fallback = () =>
    rounds.state === 'ready' && rounds() === null ? { t: props.tournament, slug: props.slug } : false;
  const [profiles] = createResource(fallback, ({ t }) => fetchMatchupProfiles(t));
  const [online] = createResource(fallback, ({ t, slug }) => fetchArchetypeMatchupsOnline(t, slug));
  const [indexFallback] = createResource(() => (props.indexEntries ? false : props.tournament), fetchArchetypes);
  // Kept once wanted, so a trip through Online doesn't load the majors again.
  const wantMajors = createMemo<boolean>(wanted => wanted || props.venue !== 'online', false);
  const [majors, { refetch: refetchMajors }] = createResource(
    () => recount() && wantMajors() && { slug: props.slug, sums: resolved(totals) ?? null },
    ({ slug, sums }) => props.loadMajors(slug, sums)
  );
  /** The venue on screen: a deck nobody played at the majors has only its online rounds. */
  const onlineOnly = () =>
    resolved(totals)?.majors.every(([, , folder]) => !folder) ?? resolved(majors)?.every(m => !m.rounds);
  const venue = createMemo(() => (props.venue === 'all' && onlineOnly() ? 'online' : props.venue));
  const ownLoading = () => rounds.loading || profiles.loading || online.loading;
  const counting = () => (venue() !== 'live' && ownLoading()) || (venue() !== 'online' && majors.loading);
  return {
    totals: () => resolved(totals) ?? null,
    /** The rounds a filter recounts are on their way; the summed record stays up until they land. */
    counting: () => Boolean(resolved(totals)) && counting(),
    venue,
    rounds: () => resolved(rounds) ?? null,
    majors: () => resolved(majors) ?? null,
    profiles: () => resolved(profiles) ?? null,
    online: () => resolved(online) ?? null,
    loading: () => totals.loading || (!resolved(totals) && counting()),
    indexEntries: (): ArchetypeIndexEntry[] => props.indexEntries ?? latestValue(indexFallback) ?? [],
    retry: () => {
      if (!resolved(rounds)) {
        void refetchRounds();
      }
      if (majors.error) {
        void refetchMajors();
      }
    }
  };
}
type MatchupsData = ReturnType<typeof useMatchupsData>;

/** The rounds the venue counts, or null when any of them didn't load. */
function countedRounds(data: MatchupsData, tournament: string): RoundsSource[] | null {
  const rounds = data.rounds();
  const own = data.venue() === 'live' ? [] : rounds && [{ tournament, rounds }];
  const majors = data.venue() === 'online' ? [] : data.majors();
  if (!own || !majors) {
    return null;
  }
  return [...own, ...majors.flatMap(major => (major.rounds ? [{ ...major, rounds: major.rounds }] : []))];
}

/** The venues the panel should count but can't: their rounds didn't load, or a filter needs lists that didn't. */
function missingVenues(data: MatchupsData, filterLost: readonly Venue[]): Venue[] {
  const venue = data.venue();
  const lost = {
    // Online alone falls back to its precomputed totals.
    online: venue === 'all' && !data.rounds(),
    live: venue !== 'online' && !data.majors()
  };
  return (['online', 'live'] as const).filter(
    v => lost[v] || ((venue === 'all' || venue === v) && filterLost.includes(v))
  );
}

/** Rows from the precomputed tables: the majors profile, else the online map. */
function tableRows(
  payload: MatchupProfilesPayload | null,
  online: Record<string, OnlineMatchupRecord> | null,
  label: string
): MatchupRowCore[] {
  const profile = payload?.profiles.qualityWeighted ?? payload?.profiles.all;
  if (profile) {
    return rowsFromMajorsProfile(profile, label);
  }
  return online ? rowsFromOnlineMatchups(online, label) : [];
}

/** A filtered row's change from every round. */
function changeOf(core: MatchupRowCore, tallies: Tallies | null): FieldRow['change'] {
  const all = tallies?.filtered ? tallies.all.get(normalizeArchetypeKey(core.opponentLabel)) : undefined;
  return all ? changeFrom(core, all) : null;
}

export function MatchupsPanel(props: MatchupsPanelProps) {
  const [sort, setSort] = createSignal<SortState>({ key: 'share', descending: true });
  const [showThin, setShowThin] = createSignal(false);

  const data = useMatchupsData(props);
  const indexByKey = createMemo(() => buildArchetypeIndexByKey(data.indexEntries()));

  // Reset when the archetype, tournament or venue changes without unmounting.
  createEffect(on([() => props.slug, () => props.tournament, data.venue], () => setShowThin(false), { defer: true }));

  const sources = createMemo(() => countedRounds(data, props.tournament));
  const allTallies = createMemo(() => {
    const totals = data.totals();
    const counted = totals ? null : sources();
    return totals?.tallies(data.venue()) ?? (counted && tallySources(counted, null));
  });
  const tallies = createMemo<Tallies | null>(() => {
    const all = allTallies();
    const { lists } = props;
    if (!all || !lists || data.counting()) {
      return all && { all, kept: all, filtered: false };
    }
    const counted = sources();
    return counted && { all, kept: tallySources(counted, lists), filtered: true };
  });
  /** Shares over every deck the venue counts; null when the scope's own index already has them. */
  const shares = createMemo(() =>
    data.venue() === 'online'
      ? null
      : (data.totals()?.shares(data.venue()) ??
        pooledShares([
          ...(data.venue() === 'all' ? [{ index: data.indexEntries(), listed: props.listed }] : []),
          ...(data.majors() ?? [])
        ]))
  );
  /** The shares that place rows: ones landing late move nothing until the reader sorts, filters or opens the rest. */
  const placing = createMemo(on([tallies, indexByKey, sort, showThin], () => shares()));
  const missing = createMemo(() => {
    const summed = data.totals() && (!props.lists || data.counting());
    return summed ? [] : missingVenues(data, props.lists ? props.missingLists : []);
  });
  const retry = () => {
    data.retry();
    if (props.missingLists.length > 0) {
      props.onRetry();
    }
  };

  const rows = createMemo<FieldRow[]>(() => {
    const t = tallies();
    const split = Boolean(t?.filtered);
    const pooled = placing();
    const cores = t
      ? rowsFromRounds(t.kept, props.label, split)
      : tableRows(data.profiles(), data.online(), props.label);
    const base = cores.map(core => {
      const meta = resolveOpponentMeta(core.opponentLabel, indexByKey());
      const prevalence = pooled ? pooled(core.opponentLabel) : meta.percent;
      // The mirror would link to this page without its scope, which drops the page to the online meta.
      return {
        ...core,
        opponentLabel: meta.label,
        opponentSlug: core.isMirror ? null : meta.slug,
        iconSlugs: meta.iconSlugs,
        prevalence,
        share: () => prevalence ?? shares()?.(core.opponentLabel) ?? null
      };
    });
    const shown = shownMatchups(base);
    // A thin row hides its change with its win rate; an unsplit mirror reads even either way.
    const changed = (core: MatchupRowCore) => shown.has(core.opponentLabel) && (split || !core.isMirror);
    return base.map(row => ({
      ...row,
      shown: shown.has(row.opponentLabel),
      evenMirror: row.isMirror && !split,
      change: changed(row) ? changeOf(row, t) : null
    }));
  });

  const summary = createMemo(() =>
    summarizeMatchups(
      rows()
        .filter(r => r.shown)
        .map(r => ({ ...r, fieldShare: r.prevalence })),
      0
    )
  );
  const visible = createMemo(() =>
    sortRows(
      rows().filter(r => r.shown),
      sort()
    )
  );
  const thin = createMemo(() =>
    sortRows(
      rows().filter(r => !r.shown),
      sort()
    )
  );
  const onSort = (key: SortKey) => setSort(prev => ({ key, descending: prev.key === key ? !prev.descending : true }));
  const waiting = () => props.waiting || data.counting();
  const hasData = () => Boolean(tallies() || data.profiles() || data.online());
  // Only rounds can be recounted; the precomputed tables would show every list as if filtered.
  const unfilterable = () => Boolean(props.lists) && !tallies();

  return (
    <div class='matchups' classList={{ 'is-waiting': waiting() }} aria-busy={waiting()}>
      <Show when={!data.loading()} fallback={<Skeleton height='320px' />}>
        <Show
          when={hasData() && !unfilterable() && missing().length === 0}
          fallback={
            <Switch
              fallback={
                <EmptyState
                  title='No matchups for this scope.'
                  description='Head-to-head win rates are generated per major event and for the online meta. Pick one from the tournament selector.'
                />
              }
            >
              <Match when={missing().length > 0}>
                <VenueMissing missing={missing()} onShow={props.onVenue} onRetry={retry} />
              </Match>
              <Match when={unfilterable()}>
                <EmptyState title="This scope's matchups can't be filtered." />
              </Match>
            </Switch>
          }
        >
          <Show when={summary().tracked > 0}>
            <Overview summary={summary()} />
          </Show>
          <Show
            when={rows().length > 0}
            fallback={
              <EmptyState
                title={
                  tallies()?.filtered
                    ? 'No rounds match these filters.'
                    : `No recorded matchups for ${props.label} here.`
                }
              />
            }
          >
            <MatchupTable
              rows={showThin() ? [...visible(), ...thin()] : visible()}
              sort={sort()}
              onSort={onSort}
              change={Boolean(tallies()?.filtered)}
            />
            <Show when={thin().length > 0 && !showThin()}>
              <button type='button' class='btn btn-ghost mx-more' onClick={() => setShowThin(true)}>
                Show {thin().length} more
              </button>
            </Show>
          </Show>
        </Show>
      </Show>
    </div>
  );
}

/** The favored / even / unfavored strip, each part as wide as its opponents' share of the field. */
function Overview(props: { summary: MatchupSummary }) {
  const s = () => props.summary;
  const shareTotal = () => s().favoredShare + s().evenShare + s().unfavoredShare;
  const countTotal = () => Math.max(1, s().favored + s().even + s().unfavored);
  const width = (share: number, count: number) =>
    `${(shareTotal() > 0 ? share / shareTotal() : count / countTotal()) * 100}%`;
  return (
    <div class='mx-overview'>
      <div
        class='r2-strip'
        role='img'
        aria-label={`${s().favored} favored, ${s().even} even, ${s().unfavored} unfavored of ${s().tracked} matchups`}
      >
        <span class='r2-strip-seg fav' style={{ width: width(s().favoredShare, s().favored) }} />
        <span class='r2-strip-seg even' style={{ width: width(s().evenShare, s().even) }} />
        <span class='r2-strip-seg unf' style={{ width: width(s().unfavoredShare, s().unfavored) }} />
      </div>
      <p class='mx-legend'>
        <span>
          <b>{s().favored}</b> favored
        </span>
        <span>
          <b>{s().even}</b> even
        </span>
        <span>
          <b>{s().unfavored}</b> unfavored
        </span>
      </p>
    </div>
  );
}

function MatchupTable(props: { rows: FieldRow[]; sort: SortState; onSort: (key: SortKey) => void; change: boolean }) {
  const aria = (key: SortKey) => {
    if (props.sort.key !== key) {
      return 'none';
    }
    return props.sort.descending ? 'descending' : 'ascending';
  };
  return (
    <div class='table-wrap'>
      <table class='data mx-table'>
        <thead>
          <tr>
            <th>Deck</th>
            <SortTh class='num' sort={aria('share')} onSort={() => props.onSort('share')}>
              Share
            </SortTh>
            <SortTh class='num' sort={aria('winRate')} onSort={() => props.onSort('winRate')}>
              Win rate
            </SortTh>
            <th class='col-secondary mx-bar-col' />
            <Show when={props.change}>
              <th class='num'>vs all</th>
            </Show>
          </tr>
        </thead>
        <tbody>
          <For each={props.rows}>{row => <MatchupRow row={row} change={props.change} />}</For>
        </tbody>
      </table>
    </div>
  );
}

function MatchupRow(props: { row: FieldRow; change: boolean }) {
  const row = () => props.row;
  const winRate = () => (row().shown ? row().winRate : null);
  const range = () =>
    row().shown && !row().evenMirror ? matchPointWilson(row().wins, row().ties, row().matches) : null;
  const tone = () => rateToneClass(winRate(), range());
  const record = () => {
    const { wins, losses, doubleLosses, ties } = row();
    return `${wins}-${losses + doubleLosses}-${ties}${range() ? `, 95% interval ${formatRange(range())}` : ''}`;
  };
  const name = () => <OpponentCell label={row().opponentLabel} iconSlugs={row().iconSlugs} mirror={row().isMirror} />;
  return (
    <tr classList={{ 'is-link': Boolean(row().opponentSlug), 'mx-thin': !row().shown }} onClick={followRowLink}>
      <th scope='row' class='col-name'>
        <Show when={row().opponentSlug} fallback={name()}>
          {slug => (
            <A href={`/archetypes/${slug()}?tab=matchups`} class='mx-opp'>
              {name()}
            </A>
          )}
        </Show>
      </th>
      <td class='num mx-share'>{formatShare(row().share())}</td>
      <td class={`num mx-wr ${tone()}`} title={record()}>
        {formatWinRate(winRate())}
        <span class='sr-only mx-rec'> {record()}</span>
      </td>
      <td class='col-secondary mx-bar-col' title={record()}>
        <Bar winRate={row().evenMirror ? null : winRate()} tone={tone()} />
      </td>
      <Show when={props.change}>
        <td class={`num mx-change ${changeTone(row())}`} title={changeTitle(row())}>
          {formatDeltaPp(row().change?.delta ?? null)}
        </td>
      </Show>
    </tr>
  );
}

const changeTone = (row: FieldRow): string =>
  row.change ? deltaToneClass(row.change.delta, row.change.interval) : 'mu-flat';

const changeTitle = (row: FieldRow): string | undefined =>
  row.change?.interval ? `95% interval ${formatDeltaRange(row.change.interval)}` : undefined;

/** A bar from the 50% line: to the right when favored, to the left when not, in the rate's tone. */
function Bar(props: { winRate: number | null; tone: string }) {
  const width = () => (props.winRate === null ? 0 : gaugeWidth(props.winRate) / 2);
  return (
    <span class='mx-bar'>
      <Show when={width() > 0}>
        <span
          class={`mx-fill ${props.tone}`}
          style={{ width: `${width()}%`, [(props.winRate ?? 0) > 50 ? 'left' : 'right']: '50%' }}
        />
      </Show>
    </span>
  );
}
