import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { onRequest } from '../../functions/sitemap.xml.ts';

// Minimal in-memory stand-in for the Cloudflare Cache API so we can observe the
// keys the sitemap function reads/writes.
function installMockCaches(): { keys: string[]; restore: () => void } {
  const keys: string[] = [];
  const store = new Map<string, Response>();
  const original = (globalThis as { caches?: unknown }).caches;
  (globalThis as { caches?: unknown }).caches = {
    default: {
      async match(key: string) {
        keys.push(`match:${key}`);
        const hit = store.get(key);
        return hit ? hit.clone() : undefined;
      },
      async put(key: string, res: Response) {
        keys.push(`put:${key}`);
        store.set(key, res.clone());
      }
    }
  };
  return {
    keys,
    restore: () => {
      (globalThis as { caches?: unknown }).caches = original;
    }
  };
}

const ONLINE = 'reports/Online - Last 14 Days';
const FILES: Record<string, unknown> = {
  [`${ONLINE}/archetypes/index.json`]: [{ name: 'Dragapult' }, { name: "N's_Zoroark" }],
  [`${ONLINE}/master.json`]: { items: [{ set: 'BLK', number: '083' }] },
  // Every card the site knows: the old card here opens on an error, so it must not be listed.
  'assets/data/card-types.json': { 'BLK::083': {}, 'SVI::166': {} }
};
const REPORTS = {
  get: async (key: string) => (key in FILES ? { text: async () => JSON.stringify(FILES[key]) } : null)
};

// --- P-39: cache key must be normalized to origin + '/sitemap.xml' ---

test('sitemap cache key ignores query string (nonce cannot bypass cache)', async () => {
  const { keys, restore } = installMockCaches();
  try {
    const env = { REPORTS };
    const first = await onRequest({
      request: new Request('https://ciphermaniac.com/sitemap.xml?nonce=abc123'),
      env
    });
    assert.strictEqual(first.status, 200);

    const second = await onRequest({
      request: new Request('https://ciphermaniac.com/sitemap.xml?nonce=different'),
      env
    });
    assert.strictEqual(second.status, 200);

    // Every cache key used must be the normalized URL, regardless of the query.
    const normalized = 'https://ciphermaniac.com/sitemap.xml?release=local';
    for (const k of keys) {
      const url = k.split(':').slice(1).join(':');
      assert.strictEqual(url, normalized, `cache key should be normalized, got ${url}`);
    }

    // The second request must have been served from cache (a match hit), proving
    // the differing nonce did not bypass it.
    assert.ok(keys.includes(`match:${normalized}`));
    assert.ok(keys.includes(`put:${normalized}`));
  } finally {
    restore();
  }
});

test('a sitemap missing a file, or a row of one, lists the rest but is not cached', async () => {
  const card = { set: 'BLK', number: '083' };
  for (const [items, listed] of [
    [null, []],
    [[], []],
    [[card, { set: 'BLK', number: {} }], ['/cards/BLK/083']],
    [[{ number: '1' }, null, card], ['/cards/BLK/083']]
  ] as const) {
    const { keys, restore } = installMockCaches();
    try {
      const master = items && { text: async () => JSON.stringify({ items }) };
      const response = await onRequest({
        request: new Request('https://ciphermaniac.com/sitemap.xml'),
        env: { REPORTS: { get: async (key: string) => (key.endsWith('master.json') ? master : REPORTS.get(key)) } }
      });
      assert.strictEqual(response.status, 200);
      const xml = await response.text();
      assert.match(xml, /archetypes\/Dragapult/);
      const cards = [...xml.matchAll(/ciphermaniac\.com(\/cards\/[^<]+)/g)].map(match => match[1]);
      assert.deepStrictEqual(cards, listed);
      assert.strictEqual(response.headers.get('Cache-Control'), 'no-store');
      assert.ok(!keys.some(key => key.startsWith('put:')));
    } finally {
      restore();
    }
  }
});

// --- Every advertised URL must resolve to a real route ---
//
// The sitemap once listed /suggested, /feedback, /toys/meta-binder and
// /toys/player-connections, none of which were ever routes — so Google was
// handed four 404s. Nothing tied the two lists together, so nothing caught it.
// This test does: it parses the router's own <Route path='...'> declarations
// and requires each <loc> in the sitemap to match one of them.

/** Route patterns declared in the SPA router, minus the `*` 404 catch-all. */
function declaredRoutes(): string[] {
  const source = readFileSync(new URL('../../src/main.tsx', import.meta.url), 'utf-8');
  // A route's path is one string, or an array of them for a component serving several paths.
  return [...source.matchAll(/<Route\s+path=(?:'([^']+)'|\{\[([^\]]+)\]\})/g)]
    .flatMap(m => (m[1] ? [m[1]] : [...(m[2] ?? '').matchAll(/'([^']+)'/g)].map(p => p[1])))
    .filter(path => path !== '*');
}

/** `/cards/:set/:number` matches `/cards/TEF/123`; param segments match anything. */
function routeMatches(pattern: string, path: string): boolean {
  const patternParts = pattern.split('/');
  const pathParts = path.split('/');
  if (patternParts.length !== pathParts.length) {
    return false;
  }
  return patternParts.every((part, i) => part.startsWith(':') || part === pathParts[i]);
}

test('the sitemap lists real routes on the live host, with only the decks and cards that open', async () => {
  const { restore } = installMockCaches();
  try {
    const response = await onRequest({
      request: new Request('https://ciphermaniac.pages.dev/sitemap.xml'),
      env: { REPORTS }
    });
    assert.strictEqual(response.status, 200);

    const xml = await response.text();
    const urls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => new URL(m[1].replaceAll('&apos;', "'")));
    assert.ok(urls.every(url => url.origin === 'https://ciphermaniac.com'));
    const locs = urls.map(url => url.pathname);

    const routes = declaredRoutes();
    assert.ok(routes.length > 0, 'failed to parse routes out of src/main.tsx');

    const orphans = locs.filter(path => !routes.some(pattern => routeMatches(pattern, path)));
    assert.deepStrictEqual(orphans, [], `sitemap advertises paths with no matching route: ${orphans.join(', ')}`);

    const fromData = locs.filter(path => /^\/(cards|archetypes)\/./.test(path));
    assert.deepStrictEqual(fromData, ['/archetypes/Dragapult', "/archetypes/N's_Zoroark", '/cards/BLK/083']);
    for (const path of ['/tools/tier-list', '/tools/pack-ev']) {
      assert.ok(locs.includes(path), path);
    }
    assert.ok(!locs.includes('/tools/social-graphics'));
  } finally {
    restore();
  }
});
