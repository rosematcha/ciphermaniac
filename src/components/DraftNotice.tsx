import { A, useLocation } from '@solidjs/router';
import { Show } from 'solid-js';
import { draftNoticeEvent } from '../../shared/live/draftDay';
import { useLiveSchedule } from '../lib/liveSchedule';
import { useMinuteClock } from './LiveBanner';
import '../styles/draft-notice.css';

/** One line to Draft on the day before an event's round 1, everywhere but Draft. */
export function DraftNotice() {
  const schedule = useLiveSchedule();
  const now = useMinuteClock();
  const location = useLocation();
  return (
    <Show when={!location.pathname.startsWith('/tools/draft') && draftNoticeEvent(schedule()?.events ?? [], now())}>
      {event => (
        <A class='live-banner draft-notice' href='/tools/draft'>
          <span>
            Draft is open for <b>{event().name}</b>
          </span>
          {/* The design package's 16 px chevron-right, copied: importing its Icon would load every path on every page. */}
          <svg
            class='icon'
            viewBox='0 0 24 24'
            width='16'
            height='16'
            fill='none'
            stroke='currentColor'
            stroke-width='1.5'
            stroke-linecap='round'
            stroke-linejoin='round'
            aria-hidden='true'
          >
            <path d='M9 6l6 6-6 6' />
          </svg>
        </A>
      )}
    </Show>
  );
}
