/* eslint-disable camelcase -- the table's column names */
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import { _resetRateLimitStore, onRequestPost } from '../../functions/api/format-request.js';
import { sqliteD1 } from '../__utils__/sqliteD1.ts';

function post(body: unknown): Request {
  return new Request('https://ciphermaniac.test/api/format-request', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.9' },
    body: JSON.stringify(body)
  });
}

beforeEach(() => _resetRateLimitStore());

test('a typed format is counted under its folded name and nothing about the sender', async () => {
  const db = sqliteD1('live.sql');
  for (const name of ['  Gym   Neo ', 'gym neo']) {
    const response = await onRequestPost({ request: post({ name }), env: { LIVE_DB: db } });
    assert.equal(response.status, 204);
  }
  const [{ first_seen, last_seen, ...row }, ...others] = db.raw.prepare('SELECT * FROM format_requests').all();
  assert.deepEqual({ ...row }, { name_key: 'gym neo', name: 'Gym Neo', count: 2 });
  assert.ok(typeof first_seen === 'number' && typeof last_seen === 'number');
  assert.equal(others.length, 0);
});

test('anything that is not a short name is answered the same and written nowhere', async () => {
  const db = sqliteD1('live.sql');
  for (const body of [{}, { name: '' }, { name: 'x'.repeat(25) }, { name: 'a\u0007b' }, { name: 42 }]) {
    const response = await onRequestPost({ request: post(body), env: { LIVE_DB: db } });
    assert.equal(response.status, 204);
  }
  assert.deepEqual(db.raw.prepare('SELECT * FROM format_requests').all(), []);
});
