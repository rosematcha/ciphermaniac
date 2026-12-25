/**
 * The Trends page's opening window.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { defaultOnlineWindow } from '../../src/pages/trendsPage/model.ts';

/** Stand in for the browser's matchMedia with a fixed answer. */
function withViewport<T>(narrow: boolean, run: () => T): T {
  const g = globalThis as { window?: unknown };
  const prev = g.window;
  g.window = { matchMedia: () => ({ matches: narrow }) };
  try {
    return run();
  } finally {
    g.window = prev;
  }
}

test('the online view opens on two weeks, or one on a phone', () => {
  assert.equal(withViewport(false, defaultOnlineWindow), '14d');
  assert.equal(withViewport(true, defaultOnlineWindow), '7d');
});
