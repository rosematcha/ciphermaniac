import { usePreloadRoute } from '@solidjs/router';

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
export function TouchPreload(): null {
  const preload = usePreloadRoute();
  // It mounts once, in the root layout, so the listener is never removed.
  document.addEventListener('pointerdown', event => {
    // A mouse has hover for this, and a second finger is a pinch.
    const url = event.pointerType === 'mouse' || !event.isPrimary ? null : routerLink(event.target);
    if (url) {
      preload(url, { preloadData: true });
    }
  });
  return null;
}
