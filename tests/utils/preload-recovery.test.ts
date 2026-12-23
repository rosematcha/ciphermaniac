/**
 * Recovery from a lazy chunk that a deploy removed.
 *
 * The DOM side is a listener and a reload; the part worth pinning is the
 * guard, since getting it wrong means either a blank route (never reload) or a
 * reload loop (always reload).
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  claimReload,
  hasMissingFiles,
  installPreloadRecovery,
  RELOAD_GUARD_MS,
  shouldReloadAfterPreloadError
} from '../../src/lib/preloadRecovery.ts';

const NOW = 1_800_000_000_000;

test('a preload failure reloads unless the last reload was within the guard window', () => {
  const cases = [
    ['the first preload failure reloads', null, true],
    ['a second failure straight after the reload does not loop', NOW - 1_000, false],
    ['a failure just inside the guard does not loop', NOW - (RELOAD_GUARD_MS - 1), false],
    // A failure long after the last reload is a new deploy.
    ['a failure at the guard edge reloads again', NOW - RELOAD_GUARD_MS, true],
    ['a failure an hour later reloads again', NOW - 60 * 60_000, true],
    ['unreadable guard state reloads rather than giving up', Number.NaN, true]
  ] as const;
  for (const [name, lastReload, expected] of cases) {
    assert.equal(shouldReloadAfterPreloadError(lastReload, NOW), expected, name);
  }
});

test('a page reloads once for a missing chunk, and never for an error of its own', t => {
  const stored = new Map<string, string>();
  const window = Object.assign(new EventTarget(), {
    sessionStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value)
    }
  });
  Object.defineProperty(globalThis, 'window', { value: window, configurable: true });
  t.after(() => Reflect.deleteProperty(globalThis, 'window'));
  installPreloadRecovery();
  assert.equal(hasMissingFiles(), false);

  const failToLoad = (payload: Error) => {
    const event = Object.assign(new Event('vite:preloadError', { cancelable: true }), { payload });
    window.dispatchEvent(event);
    return event;
  };
  const gone = new Error('Unable to preload CSS for /assets/Page.css');
  assert.equal(failToLoad(gone).defaultPrevented, false, 'the import still rejects, so its caller can answer');
  assert.equal(hasMissingFiles(), true);

  assert.equal(claimReload(new Error('a bug in the page')), false);
  assert.equal(stored.size, 0, 'noting a failure does not spend the reload');
  assert.equal(claimReload(gone), true);
  assert.equal(claimReload(gone), false);

  assert.equal(failToLoad(gone).defaultPrevented, true, 'after the reload, the page opens without its stylesheet');
  const chunk = new Error('Failed to fetch dynamically imported module');
  assert.equal(failToLoad(chunk).defaultPrevented, false, 'missing code still rejects');
});
