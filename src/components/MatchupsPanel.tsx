import {
  changeFrom,
  deltaToneClass,
  formatDeltaPp,
  formatDeltaRange,
  formatRange,
  formatShare,
  formatWinRate,
  type SortKey,
  sortRows,
  type SortState,
  toneClass
} from './matchupsPanel/model';
import { A } from '@solidjs/router';
import { createEffect, createMemo, createResource, createSignal, For, on, Show } from 'solid-js';
import {
  fetchArchetypeMatchupsOnline,
  fetchArchetypeRounds,
  fetchArchetypes,
  fetchMatchupProfiles,
  type MatchupProfilesPayload,
  type OnlineMatchupRecord
} from '../lib/data';
import {
  gaugeWidth,
  type MatchupRowCore,
  type MatchupSummary,
  type RoundTally,
  rowsFromMajorsProfile,
  rowsFromOnlineMatchups,
  rowsFromRounds,
  shownMatchups,
  summarizeMatchups,
  tallyRounds
} from '../lib/matchups';
import { latestValue, resolved } from '../lib/resource';
import { followRowLink } from '../lib/rowLink';
import { type DifferenceRange, matchPointWilson } from '../lib/confidence';
import type { ArchetypeIndexEntry } from '../types';
import { SortTh } from '@ciphermaniac/design/components/SortTh';
import { EmptyState } from './EmptyState';
import { Skeleton } from '@ciphermaniac/design/components/Skeleton';
import { buildArchetypeIndexByKey, OpponentCell, resolveOpponentMeta } from './OpponentCell';
import '../styles/pages/archetype.css';

interface MatchupsPanelProps {
  slug: string;
  label: string;
  tournament: string;
  /** Forwarded from ArchetypePage so the panel reuses the already-loaded index. */
  indexEntries?: ArchetypeIndexEntry[];
  /** Whether a pilot's list (its row in `lists.json`) passes the page's filters; null when nothing filters. */
  lists: ((list: number) => boolean) | null;
  /** A filter is set but the lists it reads haven't landed. */
  waiting: boolean;
}

interface FieldRow extends MatchupRowCore {
  opponentSlug: string | null;
  iconSlugs: string[];
  prevalence: number | null;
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
 * archetype's rounds come first; scopes without them (events built before the
 * file, snapshots) read the precomputed matchup tables instead.
 */
function useMatchupsData(props: MatchupsPanelProps) {
  const [rounds] = createResource(
    () => ({ t: props.tournament, slug: props.slug }),
    ({ t, slug }) => fetchArchetypeRounds(t, slug).catch(() => null)
  );
  const fallback = () =>
    rounds.state === 'ready' && rounds() === null ? { t: props.tournament, slug: props.slug } : false;
  const [profiles] = createResource(fallback, ({ t }) => fetchMatchupProfiles(t));
  const [online] = createResource(fallback, ({ t, slug }) => fetchArchetypeMatchupsOnline(t, slug));
  const [indexFallback] = createResource(() => (props.indexEntries ? false : props.tournament), fetchArchetypes);
  return {
    rounds: () => resolved(rounds) ?? null,
    profiles: () => resolved(profiles) ?? null,
    online: () => resolved(online) ?? null,
    loading: () => rounds.loading || profiles.loading || online.loading,
    indexEntries: (): ArchetypeIndexEntry[] => props.indexEntries ?? latestValue(indexFallback) ?? []
  };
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
  const all = tallies?.filtered ? tallies.all.get(core.opponentLabel) : undefined;
  return all ? changeFrom(core, all) : null;
}

export function MatchupsPanel(props: MatchupsPanelProps) {
  const [sort, setSort] = createSignal<SortState>({ key: 'share', descending: true });
  const [showThin, setShowThin] = createSignal(false);

  const data = useMatchupsData(props);
  const indexByKey = createMemo(() => buildArchetypeIndexByKey(data.indexEntries()));

  // Reset when the archetype/tournament changes without unmounting.
  createEffect(on([() => props.slug, () => props.tournament], () => setShowThin(false), { defer: true }));

  const allTallies = createMemo(() => {
    const payload = data.rounds();
    return payload ? tallyRounds(payload, () => true) : null;
  });
  const tallies = createMemo<Tallies | null>(() => {
    const payload = data.rounds();
    const all = allTallies();
    if (!payload || !all) {
      return null;
    }
    const { lists } = props;
    return { all, kept: lists ? tallyRounds(payload, lists) : all, filtered: Boolean(lists) };
  });

  const rows = createMemo<FieldRow[]>(() => {
    const t = tallies();
    const split = Boolean(props.lists);
    const cores = t
      ? rowsFromRounds(t.kept, props.label, split)
      : tableRows(data.profiles(), data.online(), props.label);
    const base = cores.map(core => {
      const meta = resolveOpponentMeta(core.opponentLabel, indexByKey());
      // The mirror would link to this page without its scope, which drops the page to the online meta.
      return {
        ...core,
        opponentSlug: core.isMirror ? null : meta.slug,
        iconSlugs: meta.iconSlugs,
        prevalence: meta.percent
      };
    });
    const shown = shownMatchups(base);
    // A thin row hides its change with its win rate; an unsplit mirror reads even either way.
    const changed = (core: MatchupRowCore) => shown.has(core.opponentLabel) && (split || !core.isMirror);
    return base.map(row => ({
      ...row,
      shown: shown.has(row.opponentLabel),
      evenMirror: row.isMirror && !(split && t),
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
  const hasData = () => Boolean(data.rounds() || data.profiles() || data.online());
  // Only rounds can be recounted; the precomputed tables would show every list as if filtered.
  const unfilterable = () => Boolean(props.lists) && !data.rounds();

  return (
    <div class='matchups' classList={{ 'is-waiting': props.waiting }} aria-busy={props.waiting}>
      <Show when={!data.loading()} fallback={<Skeleton height='320px' />}>
        <Show
          when={hasData() && !unfilterable()}
          fallback={
            <Show
              when={unfilterable()}
              fallback={
                <EmptyState
                  title='No matchups for this scope.'
                  description='Head-to-head win rates are generated per major event and for the online meta. Pick one from the tournament selector.'
                />
              }
            >
              <EmptyState title="This scope's matchups can't be filtered." />
            </Show>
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
            <th>Opponent</th>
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
            <th class='num col-secondary'>Record</th>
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
  const range = () => (row().shown ? matchPointWilson(row().wins, row().ties, row().matches) : null);
  const label = () => (row().isMirror ? `${row().opponentLabel} (mirror)` : row().opponentLabel);
  return (
    <tr classList={{ 'is-link': Boolean(row().opponentSlug), 'mx-thin': !row().shown }} onClick={followRowLink}>
      <th scope='row' class='col-name'>
        <Show when={row().opponentSlug} fallback={<OpponentCell label={label()} iconSlugs={row().iconSlugs} />}>
          {slug => (
            <A href={`/archetypes/${slug()}?tab=matchups`} class='mx-opp'>
              <OpponentCell label={label()} iconSlugs={row().iconSlugs} />
            </A>
          )}
        </Show>
      </th>
      <td class='num mx-share'>{formatShare(row().prevalence)}</td>
      <td class={`num mx-wr ${toneClass(row().evenMirror ? null : winRate())}`}>{formatWinRate(winRate())}</td>
      <td class='col-secondary mx-bar-col'>
        <Bar
          winRate={row().evenMirror ? null : winRate()}
          title={range() ? `95% interval ${formatRange(range())}` : undefined}
        />
      </td>
      <Show when={props.change}>
        <td class={`num mx-change ${changeTone(row())}`} title={changeTitle(row())}>
          {formatDeltaPp(row().change?.delta ?? null)}
        </td>
      </Show>
      <td class='num col-secondary mx-rec'>
        {row().wins}-{row().losses + row().doubleLosses}-{row().ties}
      </td>
    </tr>
  );
}

const changeTone = (row: FieldRow): string =>
  row.change ? deltaToneClass(row.change.delta, row.change.interval) : 'mu-flat';

const changeTitle = (row: FieldRow): string | undefined =>
  row.change?.interval ? `95% interval ${formatDeltaRange(row.change.interval)}` : undefined;

/** A bar from the 50% line: green to the right when favored, red to the left when not. */
function Bar(props: { winRate: number | null; title: string | undefined }) {
  const width = () => (props.winRate === null ? 0 : gaugeWidth(props.winRate) / 2);
  return (
    <span class='mx-bar' title={props.title}>
      <Show when={width() > 0}>
        <span class={`mx-fill ${toneClass(props.winRate)}`} style={{ width: `${width()}%` }} />
      </Show>
    </span>
  );
}
