import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import { fetchLimitlessJson } from '../../shared/api/limitless.ts';

const originalFetch = globalThis.fetch;
const env = { LIMITLESS_API_KEY: 'test-key' };

interface Sent {
  url: string;
  headers: Headers;
}
let sent: Sent[] = [];

/** Answer every fetch with `response`, recording what was asked for. */
function upstream(status: number, contentType: string, body: string) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    sent.push({ url, headers: new Headers(init?.headers) });
    const response = new Response(body, { status, headers: { 'content-type': contentType } });
    // The error path logs response.url, which a constructed Response leaves empty.
    Object.defineProperty(response, 'url', { value: url });
    return response;
  }) as typeof fetch;
}

beforeEach(() => {
  sent = [];
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

test('fetchLimitlessJson builds the query and sends the key only as a header', async () => {
  upstream(200, 'application/json', '{"tournaments":[]}');
  const searchParams = { game: 'PTCG', limit: 10, empty: null, undef: undefined };
  assert.deepEqual(await fetchLimitlessJson('/tournaments', { env, searchParams }), { tournaments: [] });
  assert.equal(sent[0]?.url, 'https://play.limitlesstcg.com/api/tournaments?game=PTCG&limit=10');
  assert.equal(sent[0]?.headers.get('X-Access-Key'), 'test-key');
});

test('fetchLimitlessJson throws before any fetch when no API key is configured', async () => {
  upstream(200, 'application/json', '{}');
  await assert.rejects(() => fetchLimitlessJson('/tournaments', { env: {} }), { message: /API key not configured/i });
  assert.equal(sent.length, 0);
});

test('fetchLimitlessJson throws with a status for a non-ok or non-JSON response', async () => {
  const cases: Array<[number, string, string, RegExp, number]> = [
    [500, 'text/plain', 'Server Error', /failed with 500/, 500],
    [200, 'text/html', '<html>Not JSON</html>', /unexpected content-type/, 500]
  ];
  for (const [status, contentType, body, message, expected] of cases) {
    upstream(status, contentType, body);
    await assert.rejects(
      () => fetchLimitlessJson('/test', { env }),
      (err: Error & { status?: number; body?: string }) => {
        assert.match(err.message, message);
        assert.equal(err.status, expected);
        assert.equal(err.body, body);
        return true;
      }
    );
  }
});
