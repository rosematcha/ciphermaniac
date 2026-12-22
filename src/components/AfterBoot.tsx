import { createEffect } from 'solid-js';
import { useLocation, usePreloadRoute } from '@solidjs/router';
import { homeTitle, SCOPED_LISTS, SITE_ORIGIN } from '../../shared/pageMeta';
import { prettyTournamentName } from '../../shared/data/tournamentKeys';
import { ONLINE_META_NAME } from '../lib/constants';
import { useTournament } from '../lib/tournamentContext';

/** The same-origin link a touch would follow (a linked row follows its name link), or null. */
function routerLink(target: EventTarget | null): string | null {
  const hit = target instanceof Element ? target.closest('a[href], .is-link') : null;
  const a = hit?.matches('a') ? hit : hit?.querySelector('.col-name a[href]');
  const follows =
    a instanceof HTMLAnchorElement && !a.target && !a.hasAttribute('download') && !a.relList.contains('external');
  // An anchor's origin is empty when its href can't be parsed, so a broken link never reaches here.
  return follows && a.origin === location.origin ? a.href : null;
}

/**
 * Starts a touched link's page and data as the finger lands, as a hover does with a mouse. The
 * router's own touchstart preload never fires: it requires a mouse button. A scroll that starts on
 * a link warms it too; waiting to rule one out can't work, since Chrome holds timers while a touch
 * is down.
 */
function useTouchPreload(): void {
  const preload = usePreloadRoute();
  // It mounts once, in the root layout, so the listener is never removed.
  document.addEventListener('pointerdown', event => {
    // A mouse has hover for this, and a second finger is a pinch.
    const url = event.pointerType === 'mouse' || !event.isPrimary ? null : routerLink(event.target);
    if (url) {
      preload(url, { preloadData: true });
    }
  });
}

/** The tags a page's HTML carries beside its title (shared/pageMeta.ts). */
const SERVED = `meta[name=description], meta[name=robots], meta[name="twitter:card"], meta[property^="og:"],
  link[rel=canonical], script[type="application/ld+json"]`;

/**
 * Keeps the tags in the HTML true as the app moves on. They describe the page that was loaded, so
 * they are in the document only while it shows: on that path, or on the one their canonical names
 * after a redirect. The lists get their canonical here, scope included, since the server can't see it.
 */
function useHead(landed: () => string): void {
  const location = useLocation();
  const served = [...document.head.querySelectorAll(SERVED)];
  const canonical = served.find(tag => tag instanceof HTMLLinkElement);
  const redirected = canonical && new URL(canonical.href).pathname;
  const own = document.createElement('link');
  own.rel = 'canonical';
  createEffect(() => {
    const { pathname, search } = location;
    own.remove();
    if (pathname === landed() || pathname === redirected) {
      document.head.append(...served);
    } else {
      served.forEach(tag => tag.remove());
    }
    if (SCOPED_LISTS.includes(pathname)) {
      const scope = new URLSearchParams(search).get('scope');
      own.href = `${SITE_ORIGIN}${pathname}${scope ? `?scope=${encodeURIComponent(scope)}` : ''}`;
      document.head.append(own);
    }
  });
}

/** The home page's title follows its scope. It is set here because HomePage is in the entry bundle. */
function useHomeTitle(): void {
  const location = useLocation();
  const { tournament } = useTournament();
  createEffect(() => {
    if (location.pathname === '/') {
      const key = tournament();
      document.title = homeTitle(key !== ONLINE_META_NAME && prettyTournamentName(key));
    }
  });
}

/** What the app does beside its pages; mounted once, in the root layout. */
export function AfterBoot(props: { landed: string }): null {
  useTouchPreload();
  useHead(() => props.landed);
  useHomeTitle();
  return null;
}
