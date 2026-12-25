/**
 * Characterization tests for the browser data transport.
 *
 * These pin the behavior `src/lib/data.ts` has always had — dedupe, TTL,
 * eviction on failure, optional-vs-required 404 handling, release-path
 * resolution, and missing-release-body recovery — so the decomposition of that
 * module cannot change it by accident. Written against the injected seams, not
 * against the app's globals.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { createDataClient, type DataClientOptions, FETCH_TTL_MS } from '../../src/lib/data/client.ts';
import { R2_ORIGIN as R2_BASE } from '../../src/lib/constants.ts';

/** A controllable clock, so TTL behavior is asserted rather than slept through. */
function makeClock(start = 1_000_000) {
  let value = start;
  return {
    now: () => value,
    advance: (ms: number) => {
      value += ms;
    }
  };
}

interface StubCall {
  url: string;
  init?: RequestInit;
}

/** A fetch stub that records calls and answers from a path → response table. */
function makeFetch(table: Record<string, () => Response | Promise<Response>>, fallback?: () => Response) {
  const calls: StubCall[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    for (const [needle, respond] of Object.entries(table)) {
      if (url.includes(needle)) {
        return respond();
      }
    }
    return fallback ? fallback() : new Response('not found', { status: 404 });
  }) as typeof globalThis.fetch;
  return { impl, calls };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** A client with every seam stubbed to an inert default. */
function client(options: DataClientOptions = {}) {
  return createDataClient({
    retryMs: [0, 0],
    resolvePath: p => p,
    isReleaseBodyPath: () => false,
    recoverFromMissingBody: () => false,
    ...options
  });
}

// ---------------------------------------------------------------------------
// Success and URL construction
// ---------------------------------------------------------------------------

test('a successful fetch returns the parsed body from the R2 origin', async () => {
  const { impl, calls } = makeFetch({ '/reports/x.json': () => json({ ok: 1 }) });
  const c = client({ fetch: impl });
  assert.deepEqual(await c.fetchJson('/reports/x.json'), { ok: 1 });
  assert.equal(calls[0].url, `${R2_BASE}/reports/x.json`);
  assert.equal((calls[0].init as RequestInit).mode, 'cors', 'CORS mode is required for cross-origin R2 reads');
});

// ---------------------------------------------------------------------------
// Error responses
// ---------------------------------------------------------------------------

test('a required fetch rejects on 404 with the URL and status in the message', async () => {
  const { impl } = makeFetch({}, () => new Response('gone', { status: 404, statusText: 'Not Found' }));
  await assert.rejects(client({ fetch: impl }).fetchJson('/reports/missing.json'), /missing\.json: 404/);
});

test('an optional fetch still rejects on a non-404 error', async () => {
  const { impl } = makeFetch({}, () => new Response('boom', { status: 500, statusText: 'Server Error' }));
  await assert.rejects(client({ fetch: impl }).fetchJsonOptional('/reports/x.json'), /500/);
});

test('a transport failure propagates rather than resolving to null', async () => {
  const impl = (async () => {
    throw new TypeError('network down');
  }) as typeof globalThis.fetch;
  await assert.rejects(client({ fetch: impl }).fetchJsonOptional('/reports/x.json'), /network down/);
});

// ---------------------------------------------------------------------------
// Dedupe and TTL
// ---------------------------------------------------------------------------

test('concurrent requests for one URL share a single fetch', async () => {
  let resolveBody: (v: Response) => void = () => {};
  const gate = new Promise<Response>(resolve => {
    resolveBody = resolve;
  });
  const { impl, calls } = makeFetch({ '/reports/x.json': () => gate });
  const c = client({ fetch: impl });

  const all = Promise.all([
    c.fetchJson('/reports/x.json'),
    c.fetchJson('/reports/x.json'),
    c.fetchJson('/reports/x.json')
  ]);
  resolveBody(json({ ok: 1 }));
  const results = await all;

  assert.equal(calls.length, 1, 'three callers, one download');
  assert.deepEqual(results, [{ ok: 1 }, { ok: 1 }, { ok: 1 }]);
});

test('a resolved response is reused within the TTL and refetched after it expires', async () => {
  const clock = makeClock();
  const { impl, calls } = makeFetch({ '/reports/x.json': () => json({ ok: 1 }) });
  const c = client({ fetch: impl, now: clock.now });

  await c.fetchJson('/reports/x.json');
  clock.advance(FETCH_TTL_MS - 1);
  await c.fetchJson('/reports/x.json');
  assert.equal(calls.length, 1, 'reused within the TTL');

  clock.advance(2);
  await c.fetchJson('/reports/x.json');
  assert.equal(calls.length, 2, 'a tab left open across the daily update must see fresh data');
});

test('an error response is released rather than left unread', async () => {
  // An unread body holds its request open in the browser, so the page never
  // reaches network idle; Lighthouse then waits out its whole load timeout.
  const responses: Response[] = [];
  const answer = (status: number) => () => {
    const response = new Response('gone', { status });
    responses.push(response);
    return response;
  };
  const { impl } = makeFetch({ optional: answer(404), required: answer(500) });
  const c = client({ fetch: impl });
  assert.equal(await c.fetchJsonOptional('/reports/optional.json'), null);
  await assert.rejects(c.fetchJson('/reports/required.json'), /500/);
  assert.deepEqual(
    responses.map(response => response.bodyUsed),
    [true, true]
  );
});

test('an optional miss is cached like any other resolved response', async () => {
  const { impl, calls } = makeFetch({}, () => new Response('gone', { status: 404 }));
  const c = client({ fetch: impl });
  assert.equal(await c.fetchJsonOptional('/reports/x.json'), null);
  assert.equal(await c.fetchJsonOptional('/reports/x.json'), null);
  assert.equal(calls.length, 1, 'a known-absent optional artifact is not re-requested every render');
});

// ---------------------------------------------------------------------------
// Failure eviction — a retry must actually retry
// ---------------------------------------------------------------------------

test('a rejected request is evicted so a retry hits the network', async () => {
  let attempt = 0;
  const impl = (async () => {
    attempt += 1;
    return attempt === 1 ? new Response('boom', { status: 500 }) : json({ ok: 1 });
  }) as typeof globalThis.fetch;
  const c = client({ fetch: impl });

  await assert.rejects(c.fetchJson('/reports/x.json'));
  assert.deepEqual(await c.fetchJson('/reports/x.json'), { ok: 1 });
  assert.equal(attempt, 2);
});

test('eviction on failure does not remove a newer entry for the same URL', async () => {
  // A slow failing request must not evict the one that replaced it once the cache was cleared.
  let releaseFirst: (v: Response) => void = () => {};
  const first = new Promise<Response>(resolve => {
    releaseFirst = resolve;
  });
  let call = 0;
  const impl = (async () => {
    call += 1;
    return call === 1 ? first : json({ ok: 2 });
  }) as typeof globalThis.fetch;

  const c = client({ fetch: impl });

  const failing = c.fetchJson('/reports/x.json');
  c.clearCache();
  assert.deepEqual(await c.fetchJson('/reports/x.json'), { ok: 2 });
  releaseFirst(new Response('boom', { status: 500 }));
  await assert.rejects(failing);

  assert.deepEqual(await c.fetchJson('/reports/x.json'), { ok: 2 });
  assert.equal(call, 2, 'the newer entry is still cached');
});

test('expired entries are swept on insert rather than accumulating', async () => {
  const clock = makeClock();
  const { impl } = makeFetch({}, () => json({ ok: 1 }));
  const c = client({ fetch: impl, now: clock.now });

  await c.fetchJson('/reports/a.json');
  await c.fetchJson('/reports/b.json');
  assert.equal(c.cacheSize, 2);

  clock.advance(FETCH_TTL_MS + 1);
  await c.fetchJson('/reports/c.json');
  assert.equal(c.cacheSize, 1, 'multi-MB payloads must not be held for the session');
});

// ---------------------------------------------------------------------------
// Release-path resolution
// ---------------------------------------------------------------------------

test('paths go through the release resolver before being fetched', async () => {
  const { impl, calls } = makeFetch({}, () => json({ ok: 1 }));
  const c = client({
    fetch: impl,
    resolvePath: p => (p === '/reports/Online - Last 14 Days/master.json' ? '/releases/v1/abc/online/master.json' : p)
  });
  await c.fetchJson('/reports/Online - Last 14 Days/master.json');
  assert.equal(calls[0].url, `${R2_BASE}/releases/v1/abc/online/master.json`);
});

test('the cache is keyed by the RESOLVED url, so two legacy paths sharing a release body share a fetch', async () => {
  const { impl, calls } = makeFetch({}, () => json({ ok: 1 }));
  const c = client({ fetch: impl, resolvePath: () => '/releases/v1/abc/shared.json' });
  await c.fetchJson('/reports/a.json');
  await c.fetchJson('/reports/b.json');
  assert.equal(calls.length, 1);
});

test('resolveUrl reports the url a fetch would use', () => {
  const c = client({ resolvePath: () => '/releases/v1/abc/x.json' });
  assert.equal(c.resolveUrl('/reports/x.json'), `${R2_BASE}/releases/v1/abc/x.json`);
});

// ---------------------------------------------------------------------------
// Missing immutable release body
// ---------------------------------------------------------------------------

test('a 404 on an immutable release body starts recovery and never resolves', async () => {
  const { impl } = makeFetch({}, () => new Response('gone', { status: 404 }));
  let recovered = 0;
  const c = client({
    fetch: impl,
    resolvePath: () => '/releases/v1/abc/master.json',
    isReleaseBodyPath: p => p.startsWith('/releases/v1/'),
    recoverFromMissingBody: () => {
      recovered += 1;
      return true;
    }
  });

  const pending = c.fetchJson('/reports/master.json');
  const later = new Promise(resolve => {
    setImmediate(() => resolve('pending'));
  });
  const settled = await Promise.race([pending.then(() => 'settled'), later]);
  assert.equal(settled, 'pending', 'a navigation is underway; the caller must not see a value or an error');
  assert.equal(recovered, 1);
});

test('a release-body 404 that cannot recover falls back to normal 404 handling', async () => {
  const { impl } = makeFetch({}, () => new Response('gone', { status: 404, statusText: 'Not Found' }));
  const c = client({
    fetch: impl,
    resolvePath: () => '/releases/v1/abc/master.json',
    isReleaseBodyPath: () => true,
    recoverFromMissingBody: () => false
  });
  await assert.rejects(c.fetchJson('/reports/master.json'), /404/);
  assert.equal(await c.fetchJsonOptional('/reports/optional.json'), null);
});

test('a 404 on a legacy path never triggers release recovery', async () => {
  const { impl } = makeFetch({}, () => new Response('gone', { status: 404 }));
  let recovered = 0;
  const c = client({
    fetch: impl,
    isReleaseBodyPath: () => false,
    recoverFromMissingBody: () => {
      recovered += 1;
      return true;
    }
  });
  assert.equal(await c.fetchJsonOptional('/players/1/profile.json'), null);
  assert.equal(recovered, 0, 'optional misses do not trigger a release reload');
});

test('a non-404 error on a release body is an error, not a recovery', async () => {
  const { impl } = makeFetch({}, () => new Response('boom', { status: 500, statusText: 'Server Error' }));
  let recovered = 0;
  const c = client({
    fetch: impl,
    isReleaseBodyPath: () => true,
    recoverFromMissingBody: () => {
      recovered += 1;
      return true;
    }
  });
  await assert.rejects(c.fetchJson('/reports/x.json'), /500/);
  assert.equal(recovered, 0);
});

// ---------------------------------------------------------------------------
// Isolation
// ---------------------------------------------------------------------------

test('two clients do not share a cache', async () => {
  const { impl, calls } = makeFetch({}, () => json({ ok: 1 }));
  await client({ fetch: impl }).fetchJson('/reports/x.json');
  await client({ fetch: impl }).fetchJson('/reports/x.json');
  assert.equal(calls.length, 2);
});

test('clearCache forces the next request back to the network', async () => {
  const { impl, calls } = makeFetch({}, () => json({ ok: 1 }));
  const c = client({ fetch: impl });
  await c.fetchJson('/reports/x.json');
  c.clearCache();
  await c.fetchJson('/reports/x.json');
  assert.equal(calls.length, 2);
});

test('a request whose connection drops is asked again, and an answer never is', async () => {
  const answers = [() => Promise.reject(new TypeError('Failed to fetch')), () => json({ ok: true })];
  const dropped = makeFetch({ '/a.json': () => answers.shift()!() });
  assert.deepEqual(await client({ fetch: dropped.impl }).fetchJson('/a.json'), { ok: true });
  assert.equal(dropped.calls.length, 2);

  for (const answer of [() => json({}, 500), () => new Response('{"cut')]) {
    const { impl, calls } = makeFetch({ '/a.json': answer });
    await assert.rejects(client({ fetch: impl }).fetchJson('/a.json'));
    assert.equal(calls.length, 1);
  }
});

test('a connection that stays down fails, so the page can say so', async () => {
  const { impl, calls } = makeFetch({ '/a.json': () => Promise.reject(new TypeError('Failed to fetch')) });
  await assert.rejects(client({ fetch: impl }).fetchJson('/a.json'), TypeError);
  assert.equal(calls.length, 3);
});

test('a request that goes silent is given up and asked again; a slow one is left alone', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const settle = () =>
    new Promise(resolve => {
      setImmediate(resolve);
    });
  let send: ReadableStreamDefaultController<Uint8Array> | undefined;
  let attempts = 0;
  const impl = ((_url: string, init: RequestInit) => {
    attempts += 1;
    if (attempts > 1) {
      return Promise.resolve(json({ ok: true }));
    }
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        send = controller;
        init.signal?.addEventListener('abort', () => controller.error(init.signal?.reason));
      }
    });
    return Promise.resolve(new Response(body));
  }) as typeof globalThis.fetch;
  const loaded = client({ fetch: impl }).fetchJson('/a.json');
  for (let check = 0; check < 20; check += 1) {
    await settle();
    send?.enqueue(new TextEncoder().encode(' '));
    await settle();
    t.mock.timers.tick(8_000);
  }
  await settle();
  assert.equal(attempts, 1, 'bytes were still arriving');
  t.mock.timers.tick(8_000);
  assert.deepEqual(await loaded, { ok: true });
  assert.equal(attempts, 2);
});

test('a dead request is asked again even while other downloads keep arriving', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let attempts = 0;
  const { impl } = makeFetch({ '/other': () => json({}) });
  const fetch = ((url: string, init: RequestInit) => {
    attempts += url.includes('/dead') ? 1 : 0;
    return !url.includes('/dead') || attempts > 1
      ? impl(url)
      : new Promise((_, reject) => {
          init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        });
  }) as typeof globalThis.fetch;
  const data = client({ fetch, retryMs: [0] });
  const dead = data.fetchJsonOptional('/dead.json');
  for (let check = 0; check < 8; check += 1) {
    assert.equal(attempts, 1);
    await data.fetchJson(`/other/${check}.json`);
    t.mock.timers.tick(8_000);
  }
  assert.equal(await dead, null);
  assert.equal(attempts, 2);
});
