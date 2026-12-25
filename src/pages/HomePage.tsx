import { formatIdFromKey } from '../../shared/formats/registry';
import { createMemo, createResource, For, lazy, onMount, Show, Suspense } from 'solid-js';
import { A } from '@solidjs/router';
import {
  fetchArchetypes,
  fetchOnlineArchetypes,
  fetchOnlineWeeklyReport,
  fetchTournamentsList,
  fetchUpcomingTournaments,
  type WeeklyArchetype,
  type WeeklyReport
} from '../lib/data';
import type { ArchetypeIndexEntry } from '../types';
import { Skeleton } from '@ciphermaniac/design/components/Skeleton';
import { Section } from '../components/Section';
import { ArchetypeCard, ArchetypeCardSkeleton } from '../components/ArchetypeCard';
import { EmptyState } from '../components/EmptyState';
import { Pending } from '../components/Pending';
import { formatPercent } from '../lib/format';
import { latestValue, resolved } from '../lib/resource';
import { useTournament } from '../lib/tournamentContext';
import { ONLINE_META_NAME } from '../lib/constants';
import { latestMajor, majorsInWindow } from './home/latestMajor';
import { MajorsSplit } from './home/MajorsSplit';

// The event band and the movers sit below the gallery, and HomePage is in the
// entry chunk (see main.tsx), so their code and styles load as their own chunks.
// Both start loading on mount, alongside the data they wait for.
const EventBand = lazy(() => import('./home/EventBand').then(m => ({ default: m.EventBand })));
const CardMovers = lazy(() => import('./home/CardMovers').then(m => ({ default: m.CardMovers })));

const TOP_ARCHETYPES_COUNT = 10;

/**
 * Home page.
 *
 * Follows the global tournament selector. On the default online-meta scope
 * the page is a site-wide overview: Top archetypes reads the rolling online
 * meta with this week's change on each tile, card movers follow, and the
 * event band auto-picks the most recent major. When a specific event is
 * selected, Top archetypes reads that event's field, the movers drop out,
 * and the band shows that event (no recency gate).
 *
 * Sections:
 *   1. Top archetypes gallery (scope's archetype index)
 *   2. Card movers this week (online scope only)
 *   3. Event band (latest major within 14 days, or the selected event)
 *   4. Recent and upcoming majors, side by side
 */
export function HomePage() {
  const { tournament } = useTournament();
  const isOnlineScope = () => tournament() === ONLINE_META_NAME;
  const [onlineArchetypes, { refetch: refetchOnline }] = createResource(fetchOnlineArchetypes);
  const [scopeArchetypes, { refetch: refetchScope }] = createResource(tournament, fetchArchetypes);
  const [tournamentsList, { refetch: refetchList }] = createResource(fetchTournamentsList);
  const [upcoming] = createResource(fetchUpcomingTournaments);

  // Non-suspending reads: keep navigation instant and let the skeleton /
  // error fallbacks below actually render (see lib/resource.ts).
  const onlineArchetypesData = () => resolved(onlineArchetypes);
  // Scope-keyed: stale-while-revalidate so a selector switch updates the grid
  // in place rather than flashing the skeleton.
  const archetypesData = () => latestValue(scopeArchetypes);
  const tournamentsListData = () => resolved(tournamentsList);
  const [weekly] = createResource(isOnlineScope, online => (online ? fetchOnlineWeeklyReport() : null));
  // A resource keeps its last value when its source turns false, so gate on the
  // scope too: an event's tiles must not wear the online week's arrows.
  const weeklyData = () => (isOnlineScope() ? resolved(weekly) : undefined);

  const [headline] = createResource(tournamentsListData, latestMajor);

  onMount(() => {
    void EventBand.preload();
    void CardMovers.preload();
  });

  const latestMajorData = () => resolved(headline);
  /**
   * Event the callout shows: the selected tournament, else the auto-picked
   * latest major. A format is not an event, so it has no callout.
   */
  const calloutKey = () => {
    if (isOnlineScope()) {
      return latestMajorData();
    }
    return formatIdFromKey(tournament()) ? null : tournament();
  };
  /**
   * True once we know a callout is coming but not yet which event it is.
   *
   * Deliberately not "the list is still loading": until the list lands there
   * may be no recent major at all, and holding space for one that never
   * arrives just moves the shift from the appearance to the collapse.
   */
  const calloutPending = () => isOnlineScope() && majorsInWindow(tournamentsListData()).length > 0;

  // The residual "Other" bucket is not a real archetype and must not rank
  // inline among named decks. Pull it out of the grid and surface it as a
  // footnote line below (see the gallery-other paragraph).
  const rankedArchetypes = () => (archetypesData() ?? []).filter(a => !isOtherEntry(a));
  const otherEntry = () => (archetypesData() ?? []).find(isOtherEntry);
  const topArchetypes = () => rankedArchetypes().slice(0, TOP_ARCHETYPES_COUNT);

  // This week's share change per archetype, online scope only. A change that
  // rounds to zero shows nothing rather than a flat arrow.
  const weeklyByName = createMemo(() => {
    const m = new Map<string, WeeklyArchetype>();
    for (const a of weeklyData()?.archetypes ?? []) {
      m.set(normalize(a.base), a);
      m.set(normalize(a.displayName), a);
    }
    return m;
  });
  const trendFor = (a: ArchetypeIndexEntry) => {
    const w = weeklyByName().get(normalize(a.name)) ?? weeklyByName().get(normalize(a.label || a.name));
    const delta = w ? Math.round(w.delta) : 0;
    return delta === 0
      ? undefined
      : { direction: delta > 0 ? ('up' as const) : ('down' as const), delta: `${Math.abs(delta)}%` };
  };

  return (
    <div class='home'>
      <h1 class='sr-only'>Ciphermaniac</h1>
      <Section title='Top archetypes' right={<A href='/archetypes'>View all →</A>}>
        <div class='arche-gallery top-archetypes'>
          <Show
            when={archetypesData()}
            fallback={
              <Pending of={scopeArchetypes} onRetry={() => Promise.all([refetchScope(), refetchOnline()])}>
                <div class='gallery-grid'>
                  <For each={Array.from({ length: TOP_ARCHETYPES_COUNT })}>{() => <ArchetypeCardSkeleton />}</For>
                </div>
              </Pending>
            }
          >
            <Show
              when={topArchetypes().length > 0}
              fallback={
                <EmptyState
                  title='No archetypes yet.'
                  description="The current window hasn't aggregated archetype data yet."
                />
              }
            >
              <div class='gallery-grid'>
                <For each={topArchetypes()}>{a => <ArchetypeCard entry={a} trend={trendFor(a)} />}</For>
              </div>
              <Show when={otherEntry()}>
                <p class='gallery-other'>
                  + Other: {(otherEntry()!.deckCount ?? 0).toLocaleString()} decks,{' '}
                  {formatPercent(otherEntry()!.percent, 0)}
                </p>
              </Show>
            </Show>
          </Show>
        </div>
      </Section>

      <Show when={hasMovers(weeklyData())}>
        {w => (
          <Suspense>
            <CardMovers weekly={w()} />
          </Suspense>
        )}
      </Show>

      {/* Picking the headline event costs two round trips: the tournaments list,
          then a size comparison across the weekend cluster. The shell goes in
          as soon as the list proves an event is coming, so only the second
          wait is unreserved, and the slot is never held for a band that turns
          out not to exist. */}
      <Show
        when={calloutKey()}
        keyed
        fallback={
          <Show when={calloutPending()}>
            <EventSkeleton />
          </Show>
        }
      >
        {key => (
          <Suspense fallback={<EventSkeleton />}>
            <EventBand tournamentKey={key} onlineArchetypes={onlineArchetypesData()} onlineScope={isOnlineScope()} />
          </Suspense>
        )}
      </Show>

      <MajorsSplit
        tournaments={tournamentsList}
        onRetry={refetchList}
        upcoming={resolved(upcoming)}
        upcomingLoading={upcoming.loading}
      />
    </div>
  );
}

/** Reserved shell for the event band: its heading line and the band's height. */
function EventSkeleton() {
  return (
    <section class='home-event' aria-hidden='true'>
      <header class='home-event-head'>
        <Skeleton width='min(420px, 70%)' height='29px' />
      </header>
      <Skeleton height='300px' />
    </section>
  );
}

/** Movers show only with at least one card to show; right after a rotation both lists can be empty. */
function hasMovers(weekly: WeeklyReport | null | undefined): WeeklyReport | undefined {
  return weekly && weekly.movers.rising.length + weekly.movers.falling.length > 0 ? weekly : undefined;
}

function normalize(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/** Normalize-safe match for the residual "Other" bucket. */
function isOtherEntry(a: ArchetypeIndexEntry): boolean {
  return normalize(a.label || a.name) === 'other';
}
