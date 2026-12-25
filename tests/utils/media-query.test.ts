import assert from 'node:assert/strict';
import test from 'node:test';
import { createRoot } from 'solid-js';
import { createMediaQuery } from '../../src/lib/mediaQuery.ts';

test('a media query follows the screen until its component is gone', () => {
  const media = Object.assign(new EventTarget(), { matches: false });
  Object.assign(globalThis, { matchMedia: () => media });
  const resize = (matches: boolean) => {
    media.matches = matches;
    media.dispatchEvent(new Event('change'));
  };
  createRoot(dispose => {
    const narrow = createMediaQuery('(max-width: 720px)');
    assert.equal(narrow(), false);
    resize(true);
    assert.equal(narrow(), true);
    dispose();
    resize(false);
    assert.equal(narrow(), true, 'no longer listening');
  });
});
