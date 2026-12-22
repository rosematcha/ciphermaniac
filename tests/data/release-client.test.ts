/**
 * tests/data/release-client.test.ts
 * Release-aware path resolution: pass-through in production (no manifest).
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { isReleaseAware, resolveDataPath } from '../../src/lib/releaseClient.ts';

test('production default (no embedded manifest) resolves paths unchanged', () => {
  // The committed generated module exports null, so this is the production state.
  assert.strictEqual(isReleaseAware, false);
  for (const path of [
    '/reports/Online - Last 14 Days/master.json',
    '/reports/Trends - Last 30 Days/trends.json',
    '/reports/2026-01-16, Regional Championship Toronto/decks.json',
    '/players/1272/profile.json',
    '/reports/tournaments.json',
    '/reports/prices.json'
  ]) {
    assert.strictEqual(resolveDataPath(path), path, `path must be unchanged: ${path}`);
  }
});

test('with an embedded manifest, scope paths resolve to immutable release roots', async () => {
  const { createReleaseResolver } = await import('../../shared/releaseManifest.ts');
  const { resolvePathWith } = await import('../../src/lib/releaseClient.ts');
  const resolver = createReleaseResolver({
    contractVersion: 2,
    releaseId: '20260713T000000Z-abc',
    publishedAt: '2026-07-13T00:00:00Z',
    roots: {
      online: '/releases/v1/online/aaa',
      trends: '/releases/v1/trends/bbb',
      players: '/releases/v1/players/ccc',
      prices: '/releases/v1/prices/ddd',
      catalogs: '/releases/v1/catalogs/eee',
      snapshots: '/releases/v1/snapshots/fff',
      assets: '/releases/v1/assets/ggg'
    },
    events: { '2026-01-16, Regional X': '/releases/v1/events/2026-01-16, Regional X/999' },
    dependencies: {}
  });
  assert.strictEqual(resolvePathWith(resolver, '/upcoming.json'), '/upcoming.json');
  // Served keys rewrite to their immutable roots.
  assert.strictEqual(
    resolvePathWith(resolver, '/reports/Online - Last 14 Days/master.json'),
    '/releases/v1/online/aaa/master.json'
  );
  assert.strictEqual(
    resolvePathWith(resolver, '/reports/Trends - Last 30 Days/trends.json'),
    '/releases/v1/trends/bbb/trends.json'
  );
  assert.strictEqual(resolvePathWith(resolver, '/players/index-slim.json'), '/releases/v1/players/ccc/index-slim.json');
  assert.strictEqual(
    resolvePathWith(resolver, '/reports/tournaments.json'),
    '/releases/v1/catalogs/eee/tournaments.json'
  );
  assert.strictEqual(resolvePathWith(resolver, '/reports/prices.json'), '/releases/v1/prices/ddd/prices.json');
  assert.strictEqual(
    resolvePathWith(resolver, '/assets/card-synonyms.json'),
    '/releases/v1/assets/ggg/card-synonyms.json'
  );
  assert.strictEqual(
    resolvePathWith(resolver, '/reports/price-movers.json'),
    '/releases/v1/prices/ddd/price-movers.json'
  );
  assert.strictEqual(
    resolvePathWith(resolver, '/reports/majors-trends.json'),
    '/releases/v1/trends/bbb/majors-trends.json'
  );
  assert.strictEqual(
    resolvePathWith(resolver, '/reports/standard-lists.json'),
    '/releases/v1/trends/bbb/standard-lists.json'
  );
  assert.equal(resolvePathWith(resolver, '/reports/archive.json'), '/releases/v1/trends/bbb/archive.json');
  assert.equal(resolvePathWith(resolver, '/reports/history/SVI.json'), '/releases/v1/trends/bbb/history/SVI.json');
  assert.strictEqual(
    resolvePathWith(resolver, '/players/1272/profile.json'),
    '/releases/v1/players/ccc/1272/profile.json'
  );
  assert.strictEqual(resolvePathWith(resolver, '/players/1272/decks.json'), '/releases/v1/players/ccc/1272/decks.json');
  assert.strictEqual(
    resolvePathWith(resolver, '/reports/Online - Last 14 Days/conversion.json'),
    '/releases/v1/online/aaa/conversion.json'
  );
  assert.strictEqual(
    resolvePathWith(resolver, '/reports/Snapshots/2025-05-01/master.json'),
    '/releases/v1/snapshots/fff/2025-05-01/master.json'
  );
  // Event-folder paths resolve when the event is in the embedded map.
  assert.strictEqual(
    resolvePathWith(resolver, '/reports/2026-01-16, Regional X/master.json'),
    '/releases/v1/events/2026-01-16, Regional X/999/master.json'
  );
  assert.throws(() => resolvePathWith(resolver, '/reports/2026-02-01, Other/master.json'), /not present in release/);
  // The real data layer encodes folder names before passing them to the resolver.
  const { tournamentPath } = await import('../../src/lib/data/paths.ts');
  for (const folder of ['Online - Last 14 Days', 'Trends - Last 30 Days', '2026-01-16, Regional X']) {
    assert.strictEqual(
      resolvePathWith(resolver, `${tournamentPath(folder)}/master.json`),
      resolvePathWith(resolver, `/reports/${folder}/master.json`)
    );
  }
  assert.strictEqual(
    resolvePathWith(resolver, `${tournamentPath('Online - Last 14 Days')}/archetypes/Mega%20Gardevoir.json`),
    '/releases/v1/online/aaa/archetypes/Mega%20Gardevoir.json'
  );
});

test('missing-release-body recovery: reload once for a release path, never for legacy or twice', async () => {
  const { planMissingBodyRecovery, isReleasePath } = await import('../../src/lib/releaseClient.ts');
  // Release-aware + immutable release path + not yet reloaded -> one reload.
  assert.strictEqual(planMissingBodyRecovery('/releases/v1/online/aaa/master.json', true, false), 'reload');
  // Already reloaded once -> passthrough (no loop; must not combine roots).
  assert.strictEqual(planMissingBodyRecovery('/releases/v1/online/aaa/master.json', true, true), 'passthrough');
  // A legacy path 404 is a normal miss, never a recovery reload.
  assert.strictEqual(planMissingBodyRecovery('/reports/Online - Last 14 Days/master.json', true, false), 'passthrough');
  // Not release-aware (production default) -> never reloads.
  assert.strictEqual(planMissingBodyRecovery('/releases/v1/online/aaa/master.json', false, false), 'passthrough');
  assert.strictEqual(isReleasePath('/releases/v1/x/y.json'), true);
  assert.strictEqual(isReleasePath('/reports/x/y.json'), false);
});

test('format reports resolve under the formats root, and a release without one refuses them', async () => {
  const { createReleaseResolver } = await import('../../shared/releaseManifest.ts');
  const { resolvePathWith } = await import('../../src/lib/releaseClient.ts');
  const roots = {
    online: '/releases/v1/online/aaa',
    trends: '/releases/v1/trends/bbb',
    players: '/releases/v1/players/ccc',
    prices: '/releases/v1/prices/ddd',
    catalogs: '/releases/v1/catalogs/eee',
    snapshots: '/releases/v1/snapshots/fff',
    assets: '/releases/v1/assets/ggg'
  };
  const release = (extra: Record<string, string>) =>
    createReleaseResolver({
      contractVersion: 2,
      releaseId: 'release-formats',
      publishedAt: '2026-10-27T00:00:00Z',
      roots: { ...roots, ...extra },
      events: {},
      dependencies: {}
    });
  const withFormats = release({ formats: '/releases/v1/formats/hhh' });
  assert.strictEqual(
    resolvePathWith(withFormats, '/reports/Formats/index.json'),
    '/releases/v1/formats/hhh/index.json'
  );
  assert.strictEqual(
    resolvePathWith(withFormats, '/reports/Formats/rspk/archetypes/index.json'),
    '/releases/v1/formats/hhh/rspk/archetypes/index.json'
  );
  assert.throws(() => resolvePathWith(release({}), '/reports/Formats/index.json'), /no root for scope "formats"/);
});

test('the embedded release is read from the document, and a bad tag fails loudly', async () => {
  const { readEmbeddedRelease } = await import('../../src/lib/releaseClient.ts');
  const manifest = {
    contractVersion: 2,
    releaseId: '20261118T000000Z-abc',
    publishedAt: '2026-11-18T00:00:00Z',
    roots: Object.fromEntries(
      ['online', 'trends', 'players', 'prices', 'catalogs', 'snapshots', 'assets'].map(scope => [
        scope,
        `/releases/v1/${scope}/aaa`
      ])
    ),
    events: { '2026-01-16, A </script> B': '/releases/v1/events/2026-01-16, A </script> B/999' },
    dependencies: {}
  };
  const doc = (text: string | null) => ({
    getElementById: (id: string) => (id === 'release' && text !== null ? ({ textContent: text } as HTMLElement) : null)
  });
  const escaped = JSON.stringify(manifest).replaceAll('<', '\\u003c');
  assert.deepStrictEqual(readEmbeddedRelease(doc(escaped)), manifest);
  assert.strictEqual(readEmbeddedRelease(doc(null)), null);
  assert.strictEqual(readEmbeddedRelease(undefined), null);
  assert.throws(() => readEmbeddedRelease(doc('{"contractVersion":1}')), /Invalid embedded release manifest/);
  assert.throws(() => readEmbeddedRelease(doc('not json')), SyntaxError);
});
