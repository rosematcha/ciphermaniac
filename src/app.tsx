import { ErrorBoundary, lazy, type ParentComponent, Suspense } from 'solid-js';
import { useIsRouting, useLocation } from '@solidjs/router';
import { LiveBanner } from './components/LiveBanner';
import { SiteFooter } from './components/SiteFooter';
import { Skeleton } from '@ciphermaniac/design/components/Skeleton';
import { TopNav } from './components/TopNav';
import { TournamentProvider } from './lib/tournamentContext';
import { useScrollRestoration } from './lib/scrollRestore';
import { watchArrivals } from './lib/arrivals';

/** Its own chunk: the day rule and its strip are kept out of the initial bundle. */
const DraftNotice = lazy(() => import('./components/DraftNotice').then(m => ({ default: m.DraftNotice })));
/** Its own chunk too: touches need it only after boot, and the entry bundle stays inside its budget. */
const TouchPreload = lazy(() => import('./components/TouchPreload').then(m => ({ default: m.TouchPreload })));

/**
 * Fallback while a lazy route chunk downloads on a cold load (page data never
 * suspends — pages read resources via lib/resource.ts and render their own
 * skeletons). Generic on purpose: it only shows for the beat before the
 * page's real skeleton takes over.
 */
function ChunkFallback() {
  return (
    <div class='chunk-fallback' aria-hidden='true'>
      <Skeleton width='220px' height='28px' />
      <div>
        <Skeleton width='320px' height='13px' />
      </div>
    </div>
  );
}

/**
 * Root layout. Every route renders inside this — TopNav always shows,
 * and the tournament context is available everywhere underneath. The
 * ErrorBoundary catches any thrown render error in a page so a single bad
 * page doesn't take down the whole SPA.
 */
export const App: ParentComponent = props => {
  const isRouting = useIsRouting();
  const location = useLocation();
  useScrollRestoration();
  return (
    <TournamentProvider>
      {/* Slim pending bar: instant feedback the moment a nav starts, for the
          cases that still take time (lazy chunk download on slow networks). */}
      <div class='route-progress' classList={{ active: isRouting() }} aria-hidden='true' />
      <TopNav />
      <LiveBanner />
      <DraftNotice />
      <TouchPreload />
      <main class='page' ref={main => watchArrivals(main, () => location.pathname)}>
        <ErrorBoundary
          fallback={(err, reset) => {
            // The boundary swallows the error; this hands it to the error reporter.
            reportError(err);
            return (
              <section class='error-fallback' role='alert'>
                <h1>Something went wrong</h1>
                <p>This page hit an unexpected error. The rest of the site should still work.</p>
                <pre class='muted'>{err instanceof Error ? err.message : String(err)}</pre>
                <button type='button' onClick={reset}>
                  Try again
                </button>
              </section>
            );
          }}
        >
          {/* Routes are code-split (lazy()) — this boundary only covers route
              chunk loading. Page DATA must never suspend (see lib/resource.ts):
              a suspending read during nav freezes the old page for the whole
              fetch, and on cold load would blank the main area. */}
          <Suspense fallback={<ChunkFallback />}>{props.children}</Suspense>
        </ErrorBoundary>
      </main>
      <SiteFooter />
    </TournamentProvider>
  );
};
