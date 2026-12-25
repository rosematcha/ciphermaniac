import { createResource, For, type Resource, Show } from 'solid-js';
import { A } from '@solidjs/router';
import {
  fetchMajorWinners,
  getArchetypeIconMap,
  majorTournaments,
  resolveArchetypeIcons,
  tournamentDate
} from '../../lib/data';
import { resolved } from '../../lib/resource';
import { nameFromTournamentKey, parseISODate, shortDateParts } from '../../lib/format';
import { scopeHref } from '../../lib/scopeUrl';
import { ArchetypeIcons } from '../../components/ArchetypeIcon';
import { EmptyState } from '../../components/EmptyState';
import { Pending } from '../../components/Pending';
import { Section } from '../../components/Section';
import type { UpcomingEvent, UpcomingPayload } from '../../../shared/upcomingTypes.js';

const ROWS = 5;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAJOR_TYPES: ReadonlySet<UpcomingEvent['type']> = new Set(['regional', 'international', 'special', 'worlds']);

function typeOf(key: string): string {
  const lower = key.toLowerCase();
  if (lower.includes('international')) {
    return 'International';
  }
  if (lower.includes('special event')) {
    return 'Special';
  }
  return lower.includes('world') ? 'Worlds' : 'Regional';
}

const capitalize = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

function shortDate(d: Date | null): string {
  const parts = shortDateParts(d);
  return parts ? `${parts.month} ${parts.day}` : '—';
}

function daysUntil(d: Date | null): string {
  if (!d) {
    return '';
  }
  const days = Math.ceil((d.getTime() - Date.now()) / DAY_MS);
  return days <= 0 ? 'Today' : `in ${days} day${days === 1 ? '' : 's'}`;
}

/** Placeholder rows the height of real ones, so the lists don't push the page when they land. */
function RowsSkeleton() {
  return (
    <ul class='home-majors' aria-hidden='true'>
      <For each={Array.from({ length: ROWS })}>
        {() => (
          <li class='home-major is-skeleton'>
            <span>Dec 4</span>
            <span>Regional Championship</span>
          </li>
        )}
      </For>
    </ul>
  );
}

/** Recent majors beside upcoming ones: one ruled row each, the winner's deck or the countdown at the end. */
export function MajorsSplit(props: {
  tournaments: Resource<string[]>;
  onRetry: () => unknown;
  upcoming: UpcomingPayload | null | undefined;
  upcomingLoading: boolean;
}) {
  const [winners] = createResource(fetchMajorWinners);
  const tournaments = () => resolved(props.tournaments);
  const recent = () => majorTournaments(tournaments() ?? []).slice(0, ROWS);
  const next = () => (props.upcoming?.events ?? []).filter(e => MAJOR_TYPES.has(e.type)).slice(0, ROWS);
  const winner = (key: string) => resolved(winners)?.[key];

  return (
    <div class='home-split'>
      <Section title='Recent majors'>
        <Show
          when={tournaments()}
          fallback={
            <Pending of={props.tournaments} onRetry={props.onRetry}>
              <RowsSkeleton />
            </Pending>
          }
        >
          <Show when={recent().length > 0} fallback={<EmptyState title='No recent majors.' />}>
            <ul class='home-majors'>
              <For each={recent()}>
                {key => (
                  <li>
                    <A class='home-major' href={scopeHref(key)}>
                      <span class='home-major-date'>{shortDate(tournamentDate(key))}</span>
                      <span class='home-major-name'>{nameFromTournamentKey(key)}</span>
                      <span class='home-major-type'>{typeOf(key)}</span>
                      <span class='home-major-end'>
                        <Show when={winner(key)?.deck ? winner(key) : undefined}>
                          {w => (
                            <>
                              <ArchetypeIcons
                                slugs={resolveArchetypeIcons({ label: w().deck! }, getArchetypeIconMap())}
                                size={20}
                              />
                              <span class='sr-only'>
                                Won by {w().player}, {w().deck}
                              </span>
                            </>
                          )}
                        </Show>
                      </span>
                    </A>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </Show>
      </Section>
      <Section title='Upcoming majors'>
        <Show
          when={props.upcoming}
          fallback={
            <Show when={props.upcomingLoading} fallback={<EmptyState title="Couldn't load upcoming tournaments." />}>
              <RowsSkeleton />
            </Show>
          }
        >
          <Show when={next().length > 0} fallback={<EmptyState title='No upcoming majors listed.' />}>
            <ul class='home-majors'>
              <For each={next()}>{e => <UpcomingRow event={e} />}</For>
            </ul>
          </Show>
        </Show>
      </Section>
    </div>
  );
}

/**
 * The organizer's own page (venue, schedule, registration) beats the Limitless
 * stub when both exist; with neither the row is plain, never a `#` link.
 */
function UpcomingRow(props: { event: UpcomingEvent }) {
  const href = () => props.event.externalUrl ?? props.event.limitlessUrl;
  const date = () => parseISODate(props.event.date);
  const cells = () => (
    <>
      <span class='home-major-date'>{shortDate(date())}</span>
      <span class='home-major-name'>{props.event.name}</span>
      <span class='home-major-type'>{capitalize(props.event.type)}</span>
      <span class='home-major-end'>{daysUntil(date())}</span>
    </>
  );
  return (
    <li>
      <Show when={href()} fallback={<div class='home-major'>{cells()}</div>}>
        {url => (
          <a class='home-major' href={url()} target='_blank' rel='noopener'>
            {cells()}
          </a>
        )}
      </Show>
    </li>
  );
}
