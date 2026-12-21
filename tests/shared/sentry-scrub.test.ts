/* eslint-disable camelcase -- Sentry events use snake_case keys. */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { scrubEvent } from '../../shared/sentryScrub.ts';

describe('scrubEvent', () => {
  it('masks emails, bearer tokens, and identity or auth values', () => {
    const event = {
      message: 'No account for ash@example.com',
      request: { url: 'https://ciphermaniac.com/api/auth/callback/google?code=abc123&state=xyz&scope=cards' },
      extra: { authorization: 'Bearer eyJhbGciOi.payload.sig', password: 'hunter2' },
      sdk: { name: 'sentry.javascript.cloudflare' }
    };
    assert.deepEqual(scrubEvent(event), {
      message: 'No account for [Filtered]',
      request: {
        url: 'https://ciphermaniac.com/api/auth/callback/google?code=[Filtered]&state=[Filtered]&scope=cards'
      },
      extra: { authorization: '[Filtered]', password: '[Filtered]' },
      sdk: { name: 'sentry.javascript.cloudflare' }
    });
  });

  it('keeps escaped quotes parseable and covers bare query strings, hyphenated keys, and names', () => {
    const event = {
      message: 'bad ?name="x" for solid-js@1.9.3',
      request: { query_string: 'code=abc&scope=cards', headers: { 'x-auth-token': 't', 'set-cookie': 'c' } },
      extra: { firstName: 'Ash', last_name: 'Ketchum' }
    };
    assert.deepEqual(scrubEvent(event), {
      message: 'bad ?name=[Filtered]"x" for solid-js@1.9.3',
      request: {
        query_string: 'code=[Filtered]&scope=cards',
        headers: { 'x-auth-token': '[Filtered]', 'set-cookie': '[Filtered]' }
      },
      extra: { firstName: '[Filtered]', last_name: '[Filtered]' }
    });
  });

  it('masks Clerk user and session IDs in URLs', () => {
    assert.deepEqual(
      scrubEvent({ url: 'https://api.clerk.com/v1/users/user_2abcDEF345ghiJKL/sessions/sess_2xyzXYZ987abc' }),
      {
        url: 'https://api.clerk.com/v1/users/[Filtered]/sessions/[Filtered]'
      }
    );
  });

  it('masks the text a failed JSON.parse quotes', () => {
    const parseFailure = (text: string) => {
      try {
        return JSON.parse(text) as string;
      } catch (error) {
        return (error as Error).message;
      }
    };
    for (const reply of [
      'Ash Ketchum',
      '{"access_token": ya29.secret, "scope": "openid"}',
      '{"name":"Ash "Ketchum" x"}'
    ]) {
      assert.doesNotMatch(scrubEvent(parseFailure(reply)), /Ash|Ketchum|ya29/);
    }
    const safari = { value: 'JSON Parse error: Unexpected identifier "AshKetchum"', type: 'SyntaxError' };
    assert.deepEqual(scrubEvent(safari), { value: 'JSON Parse error: [Filtered]', type: 'SyntaxError' });
  });

  it('masks the player named in a live seat address', () => {
    assert.equal(
      scrubEvent('https://ciphermaniac.com/live/las-vegas/player/ash-ketchum--us?tab=x and /players/1272'),
      'https://ciphermaniac.com/live/las-vegas/player/[Filtered]?tab=x and /players/1272'
    );
  });

  it('masks where a visitor searched for events', () => {
    assert.equal(
      scrubEvent('GET /events?near=Pallet+Town&lat=35.1&lon=-90.2&format=standard&next=%2Fevents%3Fnear%3DPallet'),
      'GET /events?near=[Filtered]&lat=[Filtered]&lon=[Filtered]&format=standard&next=[Filtered]'
    );
  });
});
