/**
 * Recovery for lazy-route chunks that a deploy has removed.
 *
 * Every route below the home page is code-split, so a tab left open across a
 * deploy still holds the previous shell — and that shell points at
 * content-hashed chunks the server no longer has. The next navigation then
 * fails inside Vite's preload helper ("Unable to preload CSS for
 * /assets/<Page>-<hash>.css") and the route never renders. `static/assets/404.html`
 * makes a missing asset a plain, uncached 404.
 *
 * One reload picks up the current shell, but it also throws away whatever is on
 * the page, so a failed download never reloads by itself. It rejects like any
 * other: a warm-up drops it, an export says so, and only a page that can't be
 * drawn without it reaches the root ErrorBoundary (src/app.tsx), which asks here.
 * A page can be drawn without its stylesheet, so once the reload is spent it is.
 * @module src/lib/preloadRecovery
 */

/** How long a reload suppresses the next one. */
export const RELOAD_GUARD_MS = 30_000;

const RELOAD_GUARD_KEY = 'cm:preload-reload';

/**
 * Whether a preload failure should reload the page.
 *
 * One reload fixes a stale shell. A second one straight after means the asset
 * is genuinely gone — reloading again would just spin, so let the error throw
 * and surface instead.
 * @param lastReloadAt Epoch ms of the last recovery reload, or null if none.
 * @param now Current epoch ms.
 * @returns True when a reload is worth attempting.
 */
export function shouldReloadAfterPreloadError(lastReloadAt: number | null, now: number): boolean {
  if (lastReloadAt === null || !Number.isFinite(lastReloadAt)) {
    return true;
  }
  return now - lastReloadAt >= RELOAD_GUARD_MS;
}

/** Session storage, or null where it is unavailable (private modes throw). */
function safeSessionStorage(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/** What Vite's preload helper has failed to load since the page opened. */
const missing = new Set<unknown>();

/** Whether the last recovery reload, if any, is long enough ago for another. */
function mayReload(): boolean {
  const raw = safeSessionStorage()?.getItem(RELOAD_GUARD_KEY);
  return shouldReloadAfterPreloadError(raw ? Number(raw) : null, Date.now());
}

/** Take note of failed chunk and stylesheet downloads. Call at startup. */
export function installPreloadRecovery(): void {
  window.addEventListener('vite:preloadError', event => {
    missing.add(event.payload);
    // Handled, Vite goes on to load the page's code.
    if (event.payload.message.startsWith('Unable to preload CSS') && !mayReload()) {
      event.preventDefault();
    }
  });
}

/**
 * Whether a page that failed to draw should reload, claiming the one reload if so.
 * @param error What the page threw.
 * @returns True when a missing chunk is to blame and the last reload is long enough ago.
 */
export function claimReload(error: unknown): boolean {
  if (!missing.has(error) || !mayReload()) {
    return false;
  }
  safeSessionStorage()?.setItem(RELOAD_GUARD_KEY, String(Date.now()));
  return true;
}

/** @returns Whether any chunk or stylesheet has failed to load since the page opened. */
export function hasMissingFiles(): boolean {
  return missing.size > 0;
}
