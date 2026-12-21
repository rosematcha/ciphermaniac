/**
 * Browser error reporting to Sentry (project ciphermaniac-frontend).
 *
 * main.tsx imports this after the page loads, so the SDK never weighs on first
 * paint, and hands over the errors it queued before then. Errors only: no
 * tracing or replay, to fit the free plan's quotas and keep the chunk small.
 * Noise from extensions, other origins, and aborted or offline requests is dropped
 * before it counts against the monthly quota.
 * @module src/lib/sentry
 */

import { captureException, init } from '@sentry/browser';
import { scrubEvent } from '../../shared/sentryScrub';

/**
 * Starts the SDK and reports what happened before it arrived.
 * @param early Error and rejection events from before the SDK loaded.
 * @param queue The listener that collected them, removed now that the SDK listens.
 */
export function startSentry(early: Event[], queue: (event: Event) => void): void {
  removeEventListener('error', queue);
  removeEventListener('unhandledrejection', queue);
  init({
    dsn: import.meta.env?.VITE_SENTRY_DSN,
    environment: import.meta.env?.MODE,
    release: import.meta.env?.VITE_SENTRY_RELEASE,
    allowUrls: [location.origin],
    dataCollection: { userInfo: false, cookies: false, httpHeaders: false, httpBodies: [], urlQueryParams: false },
    // Anchored, so "Failed to fetch dynamically imported module" (a stale deploy) still reports.
    ignoreErrors: [
      /AbortError/,
      /^(TypeError: )?(Failed to fetch|Load failed)$/,
      /NetworkError/,
      /ResizeObserver loop/
    ],
    // Session tracking would cost every visit a request; culture is the visitor's locale and time zone.
    integrations: defaults => defaults.filter(({ name }) => name !== 'BrowserSession' && name !== 'CultureContext'),
    // The extras hold what a failed handler was given, down to the clicked button's label.
    beforeSend: event => scrubEvent({ ...event, extra: undefined }),
    // Console lines and clicked elements' labels can hold player names too.
    beforeBreadcrumb: crumb => (/^(console|ui\.)/.test(crumb.category ?? '') ? null : crumb)
  });
  queuedErrors(early).forEach(error => captureException(error));
}

/**
 * The errors inside queued events. A cross-origin "Script error." carries none and
 * would only spend quota, so it is left out.
 * @param early Error and rejection events from before the SDK loaded.
 * @returns What each event threw.
 */
export function queuedErrors(early: Event[]): unknown[] {
  return early
    .map(event => (event instanceof ErrorEvent ? event.error : (event as PromiseRejectionEvent).reason))
    .filter(error => error !== null && error !== undefined);
}
