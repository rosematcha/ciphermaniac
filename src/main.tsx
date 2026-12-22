/* @refresh reload */
import { type Component, lazy, onMount } from 'solid-js';
import { render } from 'solid-js/web';
import { Navigate, Route, type RoutePreloadFuncArgs, Router, useLocation, useParams } from '@solidjs/router';

import './styles/fonts.css';
import '@ciphermaniac/design/tokens.css';
import '@ciphermaniac/design/base.css';
import './styles/global.css';
import '@ciphermaniac/design/primitives.css';
import './styles/components.css';

import { App } from './app';
// HomePage stays eager: it's the most common landing route, and keeping it in
// the entry chunk saves a round trip for first-time visitors. Everything else
// is code-split so e.g. SocialGraphics (modern-screenshot) and the players
// pages never tax a visitor who only reads card stats (P1.3).
import { HomePage } from './pages/HomePage';
import { installPreloadRecovery } from './lib/preloadRecovery';
import { probeR2Ready } from './components/CardImage';
import { initTheme } from './lib/theme';
import { EVENTS_SITE_URL } from './lib/flags';
import { configurePrefetch } from './lib/prefetch';
import { loadArchetypeIconMap } from './lib/data/archetypes';
import { preloadRoute } from './lib/bootPreload';

// A deploy replaces every content-hashed chunk, so a tab that predates it will
// fail the next lazy route's preload. Listen before any route can hit it.
installPreloadRecovery();

// Error reporting loads after the page does; errors before then wait for it.
if (import.meta.env.VITE_SENTRY_DSN) {
  const early: Event[] = [];
  const queue = (event: Event) => early.push(event);
  addEventListener('error', queue);
  addEventListener('unhandledrejection', queue);
  // A second argument, not a catch: Vite keeps `.then` inside its preload wrapper, so a blocked
  // or dropped download never counts as a missing chunk, which makes the next page a full load.
  addEventListener(
    'load',
    () =>
      void import('./lib/sentry').then(
        module => module.startSentry(early, queue),
        () => undefined
      )
  );
}

// Warm the image origin marker at startup. The synonym database is intentionally
// demand-loaded by card-facing data fetches; most routes never need its payload.
probeR2Ready();
loadArchetypeIconMap().catch((error: unknown) => console.warn(error));
preloadRoute(location.pathname, location.search);

const routeLoaders: Record<string, () => Promise<unknown>> = {
  '/cards': () => import('./pages/CardsIndexPage'),
  '/cards/:set/:number': () => import('./pages/CardPage'),
  '/archetypes': () => import('./pages/ArchetypesIndexPage'),
  '/archetypes/:slug': () => import('./pages/ArchetypePage'),
  '/trends': () => import('./pages/TrendsPage'),
  '/players': () => import('./pages/PlayersPage'),
  '/players/:id': () => import('./pages/PlayerProfilePage'),
  '/tools/event-locator': () => import('./pages/EventLocatorPage'),
  '/about': () => import('./pages/AboutPage'),
  '/feedback': () => import('./pages/FeedbackPage')
};

configurePrefetch(routeLoaders);

// Each page module exports its component by name; lazy() wants a default.
function page<K extends string>(load: () => Promise<Record<K, Component>>, name: K): Component {
  return lazy(() => load().then(m => ({ default: m[name] })));
}

const CardsIndexPage = page(() => import('./pages/CardsIndexPage'), 'CardsIndexPage');
const CardPage = page(() => import('./pages/CardPage'), 'CardPage');
const ArchetypesIndexPage = page(() => import('./pages/ArchetypesIndexPage'), 'ArchetypesIndexPage');
const ArchetypePage = page(() => import('./pages/ArchetypePage'), 'ArchetypePage');
const TrendsPage = page(() => import('./pages/TrendsPage'), 'TrendsPage');
const PlayersPage = page(() => import('./pages/PlayersPage'), 'PlayersPage');
const PlayerProfilePage = page(() => import('./pages/PlayerProfilePage'), 'PlayerProfilePage');
const PlayerComparePage = page(() => import('./pages/PlayerComparePage'), 'PlayerComparePage');
const EventLocatorPage = page(() => import('./pages/EventLocatorPage'), 'EventLocatorPage');
const ToolsPage = page(() => import('./pages/ToolsPage'), 'ToolsPage');
const SocialGraphicsPage = page(() => import('./pages/SocialGraphicsPage'), 'SocialGraphicsPage');
const InLovingMemoryPage = page(() => import('./pages/InLovingMemoryPage'), 'InLovingMemoryPage');
const LabelMakerPage = page(() => import('./pages/LabelMakerPage'), 'LabelMakerPage');
const MetaBinderPage = page(() => import('./pages/MetaBinderPage'), 'MetaBinderPage');
const TierListPage = page(() => import('./pages/TierListPage'), 'TierListPage');
const CardWallPage = page(() => import('./pages/CardWallPage'), 'CardWallPage');
const EarningsPage = page(() => import('./pages/EarningsPage'), 'EarningsPage');
const PackEvPage = page(() => import('./pages/PackEvPage'), 'PackEvPage');
const SetImpactPage = page(() => import('./pages/SetImpactPage'), 'SetImpactPage');
const DraftPage = page(() => import('./pages/DraftPage'), 'DraftPage');
const WelcomePage = page(() => import('./pages/WelcomePage'), 'WelcomePage');
const LivePage = page(() => import('./pages/LivePage'), 'LivePage');
const LiveSeatPage = page(() => import('./pages/live/LiveSeatPage'), 'LiveSeatPage');
const AboutPage = page(() => import('./pages/AboutPage'), 'AboutPage');
const NotFoundPage = page(() => import('./pages/NotFoundPage'), 'NotFoundPage');
const FeedbackPage = page(() => import('./pages/FeedbackPage'), 'FeedbackPage');

// The router calls this when a link is hovered and on the navigation itself, so the page's data is
// usually in flight before its chunk arrives. Boot preloads the first page.
function warmRoute({ location, intent }: RoutePreloadFuncArgs): void {
  if (intent !== 'initial') {
    preloadRoute(location.pathname, location.search, intent);
  }
}

function EventsRedirect() {
  const location = useLocation();
  onMount(() => {
    const path = location.pathname === '/host' ? '/' : location.pathname;
    window.location.replace(`${EVENTS_SITE_URL}${path}${location.search}${location.hash}`);
  });
  return null;
}

// Moved routes keep their query: /events?near=… and /tournaments?scope=… links
// are out in the wild.
function redirectKeepingQuery(to: string) {
  return () => <Navigate href={({ location }) => `${to}${location.search}`} />;
}

// Legacy /standings/:id links redirect to the equivalent /players/:id profile.
function StandingsPlayerRedirect() {
  const params = useParams();
  return <Navigate href={({ location }) => `/players/${params.id}${location.search}`} />;
}

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Missing #root element in index.html');
}

// Service worker (P3.3): stale-while-revalidate for report JSON, cache-first
// for hashed assets/fonts, offline shell fallback. Production only — in dev it
// would mask HMR and serve stale modules.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      /* SW is a progressive enhancement; the site works fine without it */
    });
  });
}

// Before render: an attribute swap after first paint is a visible flash.
initTheme();

render(
  () => (
    <Router root={App}>
      <Route path='/' component={HomePage} />
      <Route path='/cards' component={CardsIndexPage} preload={warmRoute} />
      <Route path='/cards/:set/:number' component={CardPage} preload={warmRoute} />
      <Route path='/archetypes' component={ArchetypesIndexPage} preload={warmRoute} />
      <Route path='/archetypes/:slug' component={ArchetypePage} preload={warmRoute} />
      {/* The majors list is gone; home lists the recent ones, under the same scope. */}
      <Route path='/tournaments' component={redirectKeepingQuery('/')} />
      <Route path='/trends' component={TrendsPage} preload={warmRoute} />
      <Route path='/players' component={PlayersPage} preload={warmRoute} />
      <Route path='/players/compare' component={PlayerComparePage} />
      <Route path='/players/:id' component={PlayerProfilePage} preload={warmRoute} />
      <Route path='/standings' component={redirectKeepingQuery('/players')} />
      <Route path='/standings/:id' component={StandingsPlayerRedirect} />
      <Route path='/live/:slug' component={LivePage} />
      <Route path='/live/:slug/player/:seat' component={LiveSeatPage} />
      <Route path='/events/majors' component={redirectKeepingQuery('/')} />
      {/* The locator moved under Tools; its old addresses carry their search along. */}
      <Route path='/events' component={redirectKeepingQuery('/tools/event-locator')} />
      <Route path='/events/locator' component={redirectKeepingQuery('/tools/event-locator')} />
      {/* /bot is the Tools route too: a route of its own adds to the app shell, which has no room for one. */}
      <Route path='/tools' component={ToolsPage} />
      <Route path='/tools/event-locator' component={EventLocatorPage} />
      <Route path='/tools/social-graphics' component={SocialGraphicsPage} />
      <Route path='/tools/in-loving-memory' component={InLovingMemoryPage} />
      <Route path='/tools/deck-box-labels' component={LabelMakerPage} />
      <Route path='/tools/meta-binder' component={MetaBinderPage} />
      <Route path='/tools/card-wall' component={CardWallPage} />
      <Route path='/tools/tier-list' component={TierListPage} />
      <Route path='/tools/earnings' component={EarningsPage} />
      <Route path='/tools/pack-ev' component={PackEvPage} />
      <Route path='/tools/set-impact' component={SetImpactPage} />
      <Route path='/tools/draft' component={DraftPage} />
      <Route path='/welcome' component={WelcomePage} />
      {/* The section shipped as /toys before it was made public — keep the old
          paths working for anyone who bookmarked or shared one. */}
      <Route path='/toys' component={redirectKeepingQuery('/tools')} />
      <Route path='/toys/social-graphics' component={redirectKeepingQuery('/tools/social-graphics')} />
      <Route path='/toys/in-loving-memory' component={redirectKeepingQuery('/tools/in-loving-memory')} />
      {/* Keep links to the extracted event site working. */}
      <Route
        path={[
          '/host',
          '/host/:code',
          '/t/:code',
          '/settings',
          '/account',
          '/history',
          '/u/:handle',
          '/apply',
          '/privacy',
          '/terms',
          '/admin',
          '/stores/:id',
          '/stores/:id/settings'
        ]}
        component={EventsRedirect}
      />
      <Route path='/about' component={AboutPage} />
      <Route path='/feedback' component={FeedbackPage} />
      <Route path='*' component={NotFoundPage} />
    </Router>
  ),
  rootEl
);
