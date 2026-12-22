import assert from 'node:assert/strict';
import test from 'node:test';

import { ONLINE_META_NAME, scopeSlug } from '../../shared/data/tournamentKeys.ts';
import {
  isScopeAwarePath,
  pickOpensHome,
  rememberedScope,
  resolveInitialScope,
  scopeParam,
  STORED_SCOPE_TTL_MS,
  writeScopeParam
} from '../../src/lib/scopeUrl.ts';

const EVENT = '2026-05-08, Regional Championship Los Angeles';
const STORED = '2026-06-20, North America International Championship';
const KEYS = [ONLINE_META_NAME, EVENT, STORED];

test('the initial scope is the URL, then storage, then online, dropping an unresolvable URL param', () => {
  const cases = [
    ['a URL scope takes precedence over persisted scope', scopeSlug(EVENT), STORED, EVENT, false],
    ['persisted scope takes precedence over the default', undefined, STORED, STORED, false],
    ['the online scope is the default without URL or stored state', undefined, null, ONLINE_META_NAME, false],
    ['an unresolvable URL scope falls back and is marked for removal', 'not-published', STORED, STORED, true],
    [
      'an unresolvable URL and stale storage fall back to online',
      'not-published',
      'missing event',
      ONLINE_META_NAME,
      true
    ]
  ] as const;
  for (const [name, param, stored, key, removeInvalidParam] of cases) {
    assert.deepEqual(resolveInitialScope(param, stored, KEYS), { key, removeInvalidParam }, name);
  }
});

test('a remembered scope lapses two hours after the last visit', () => {
  const now = Date.UTC(2026, 11, 9, 12);
  assert.equal(rememberedScope(STORED, now - 60_000, now), STORED, 'a minute away keeps it');
  assert.equal(rememberedScope(STORED, now - STORED_SCOPE_TTL_MS, now), STORED, 'exactly two hours keeps it');
  assert.equal(rememberedScope(STORED, now - STORED_SCOPE_TTL_MS - 1, now), null, 'longer drops it');
  assert.equal(rememberedScope(STORED, 0, now), null, 'no recorded visit drops it');
  assert.equal(rememberedScope(STORED, Number.NaN, now), null, 'an unreadable visit time drops it');
});

test('scope-aware routes include their detail pages but exclude independent tools', () => {
  for (const path of ['/', '/cards', '/cards/MEG/114', '/archetypes', '/archetypes/Dragapult']) {
    assert.equal(isScopeAwarePath(path), true, path);
  }
  for (const path of [
    '/trends',
    '/players/1272',
    '/tools/meta-binder',
    '/tools/event-locator',
    '/about',
    '/feedback'
  ]) {
    assert.equal(isScopeAwarePath(path), false, path);
  }
});

test('the default fetch target never becomes a URL scope', () => {
  assert.equal(scopeParam(ONLINE_META_NAME), undefined);
  assert.equal(scopeParam(EVENT), scopeSlug(EVENT));
});

test('writing a scope preserves other params and removes the default', () => {
  const params = new URLSearchParams('tab=advanced');
  writeScopeParam(params, EVENT);
  assert.equal(params.get('scope'), scopeSlug(EVENT));
  assert.equal(params.get('tab'), 'advanced');
  writeScopeParam(params, ONLINE_META_NAME);
  assert.equal(params.has('scope'), false);
  assert.equal(params.get('tab'), 'advanced');
});

test('a menu pick opens home from pages without a scope, but never leaves a tool or a form', () => {
  const open = [
    '/trends',
    '/trends/',
    '/players',
    '/players/',
    '/players/1272',
    '/players/compare',
    '/tools',
    '/tools/'
  ];
  for (const path of open) {
    assert.equal(pickOpensHome(path), true, path);
  }
  for (const path of [
    '/',
    '/cards',
    '/archetypes/Dragapult',
    '/tools/tier-list',
    '/tools/tier-list/',
    '/feedback',
    '/about'
  ]) {
    assert.equal(pickOpensHome(path), false, path);
  }
});
