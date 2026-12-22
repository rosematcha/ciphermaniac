/**
 * The Sentry middleware the Functions folders mount. What must hold: with no
 * DSN it is a plain pass-through, and with one the route's own response, or its
 * error, still comes back unchanged.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { onRequest as api } from '../../functions/api/_middleware.ts';
import { onRequest as archetype } from '../../functions/archetype/_middleware.ts';
import { onRequest as archetypes } from '../../functions/archetypes/_middleware.ts';
import { onRequest as cards } from '../../functions/cards/_middleware.ts';
import { onRequest as players } from '../../functions/players/_middleware.ts';

const DSN = 'https://public@127.0.0.1:9/1';

function context(env: { SENTRY_DSN?: string; ENVIRONMENT?: string }, next: () => Promise<Response>) {
  return { request: new Request('https://ciphermaniac.com/api/me'), env, next, waitUntil: () => undefined };
}

test('every folder passes requests through when no DSN is set', async () => {
  const response = new Response('route');
  for (const onRequest of [api, archetype, archetypes, cards, players]) {
    assert.equal(await onRequest(context({}, () => Promise.resolve(response))), response);
  }
});

test('with a DSN the route still answers', async () => {
  const response = await api(
    context({ SENTRY_DSN: DSN, ENVIRONMENT: 'production' }, () => Promise.resolve(new Response('route')))
  );
  assert.equal(await response.text(), 'route');
});

test('with a DSN a route error still reaches the runtime', async () => {
  const failure = new Error('route broke');
  await assert.rejects(
    api(context({ SENTRY_DSN: DSN, ENVIRONMENT: 'production' }, () => Promise.reject(failure))),
    failure
  );
});

test('what leaves for Sentry names the failure, not the visitor', async t => {
  // Low enough to be sampled, so the trace is checked too.
  t.mock.method(Math, 'random', () => 0.01);
  const sent: string[] = [];
  const pending: Promise<unknown>[] = [];
  t.mock.method(globalThis, 'fetch', (_url: string, init: RequestInit) => {
    sent.push(typeof init.body === 'string' ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    return Promise.resolve(new Response('{}'));
  });
  const ctx = {
    ...context({ SENTRY_DSN: DSN }, () => {
      console.error('logged failure for ash@example.com');
      return Promise.reject(new Error('thrown failure'));
    }),
    request: Object.assign(
      new Request('https://ciphermaniac.com/api/auth/callback/google?code=oauth-code&state=oauth-state', {
        headers: { cookie: 'session=cookie-value', 'cf-connecting-ip': '203.0.113.9', 'user-agent': 'VisitorBrowser' }
      }),
      { cf: { timezone: 'America/Chicago', httpProtocol: 'HTTP/2' } }
    ),
    waitUntil: (promise: Promise<unknown>) => pending.push(promise)
  };
  await assert.rejects(api(ctx));
  await Promise.all(pending);
  const payload = sent.join('\n');
  assert.match(payload, /thrown failure/);
  assert.match(payload, /logged failure for \[Filtered\]/);
  assert.doesNotMatch(payload, /ash@example|oauth-code|oauth-state|cookie-value|203\.0\.113\.9|VisitorBrowser|Chicago/);
});

test('a caller cannot raise the trace rate with its own trace headers', async t => {
  const sent: unknown[] = [];
  const pending: Promise<unknown>[] = [];
  t.mock.method(globalThis, 'fetch', (_url: string, init: RequestInit) => {
    sent.push(init.body);
    return Promise.resolve(new Response('{}'));
  });
  const roll = t.mock.method(Math, 'random', () => 0.9);
  const traceId = 'a'.repeat(32);
  const call = async () => {
    const ctx = {
      ...context({ SENTRY_DSN: DSN, ENVIRONMENT: 'production' }, () => Promise.resolve(new Response('route'))),
      request: new Request('https://ciphermaniac.com/api/me', {
        headers: {
          'sentry-trace': `${traceId}-${'b'.repeat(16)}-1`,
          baggage: `sentry-trace_id=${traceId},sentry-sampled=true,sentry-sample_rand=0.000001,sentry-sample_rate=1`
        }
      }),
      waitUntil: (promise: Promise<unknown>) => pending.push(promise)
    };
    await (await api(ctx)).text();
    await Promise.all(pending);
  };
  await call();
  assert.equal(sent.length, 0);
  roll.mock.mockImplementation(() => 0.01);
  await call();
  assert.equal(sent.length, 1);
  assert.match(String(sent[0]), /"sample_rate":"?0\.05/);
});
