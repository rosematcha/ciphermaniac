import test from 'node:test';
import assert from 'node:assert/strict';

import { readJsonBody } from '../../functions/lib/api/body.ts';
import { chunked } from '../__utils__/chunkedRequest.ts';

const URL = 'https://example.test/api';

const post = (body: BodyInit, headers: Record<string, string> = {}) =>
  new Request(URL, { method: 'POST', body, headers });

test('parses a body under or exactly at the cap', async () => {
  assert.deepEqual(await readJsonBody(post('{"a":[1,2]}'), 64), { ok: true, value: { a: [1, 2] } });
  const body = '"aaaa"';
  assert.deepEqual(await readJsonBody(post(body), body.length), { ok: true, value: 'aaaa' });
});

test('refuses on the declared length without reading the body', async () => {
  const request = post('{}', { 'content-length': '9999' });
  assert.deepEqual(await readJsonBody(request, 64), { ok: false, reason: 'too-large' });
  assert.equal(request.bodyUsed, false);
});

test('counts bytes, not characters', async () => {
  // Ten characters, thirty bytes: under a twenty-"character" cap, over a twenty-byte one.
  const body = JSON.stringify('あ'.repeat(8));
  assert.ok(body.length < 20);
  assert.deepEqual(await readJsonBody(chunked('POST', [new TextEncoder().encode(body)]).request, 20), {
    ok: false,
    reason: 'too-large'
  });
});

test('stops reading a chunked body once it passes the cap', async () => {
  const chunk = new Uint8Array(10).fill(0x20);
  const { request, pulled } = chunked(
    'POST',
    Array.from({ length: 100 }, () => chunk)
  );
  assert.deepEqual(await readJsonBody(request, 25), { ok: false, reason: 'too-large' });
  assert.ok(pulled() < 10, `read ${pulled()} chunks of 100`);
});

test('a multi-byte character split across chunks survives', async () => {
  const bytes = new TextEncoder().encode('"あ"');
  const { request } = chunked('POST', [bytes.slice(0, 2), bytes.slice(2)]);
  assert.deepEqual(await readJsonBody(request, 64), { ok: true, value: 'あ' });
});

test('malformed JSON, an empty body and a stream that fails are unparseable', async () => {
  assert.deepEqual(await readJsonBody(post('{nope'), 64), { ok: false, reason: 'unparseable' });
  assert.deepEqual(await readJsonBody(new Request(URL, { method: 'POST' }), 64), { ok: false, reason: 'unparseable' });
  const failing = new ReadableStream<Uint8Array>({
    pull(controller) {
      controller.error(new Error('connection reset'));
    }
  });
  const request = new Request(URL, { method: 'POST', body: failing, duplex: 'half' } as RequestInit);
  assert.deepEqual(await readJsonBody(request, 64), { ok: false, reason: 'unparseable' });
});
