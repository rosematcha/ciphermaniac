/**
 * Username and password sign-in through Clerk on the main site
 * (functions/lib/auth/clerk.ts, functions/api/auth/clerk.ts), following the
 * events site's suite: only a token Clerk signed, still current, from this
 * instance and made for this site's origin stands for anyone, so a token
 * made on the events site signs no one in here; only a user with a proven
 * email signs in; a token is good once, from a session still live at Clerk
 * and begun since the password last changed; and it ends as a provider's
 * callback does.
 */

import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';

import * as ageCheck from '../../functions/api/auth/age.ts';
import * as clerkSignIn from '../../functions/api/auth/clerk.ts';
import * as me from '../../functions/api/me.ts';
import { primaryEmail, verifiedSession } from '../../functions/lib/auth/clerk.ts';
import type { TournamentEnv } from '../../functions/lib/auth/env.ts';
import { frontendApi } from '../../shared/accounts/clerk.ts';
import { accountsDb, calls, cookieOf, ORIGIN } from '../__utils__/accounts.ts';

const EVENTS_ORIGIN = 'https://events.ciphermaniac.com';
const ISSUER = 'https://clerk.cm.test';
const PUBLISHABLE = `pk_test_${btoa('clerk.cm.test$')}`;
const NOW = Math.floor(Date.now() / 1000);
const ADULT = new Date().getUTCFullYear() - 30;

const base64Url = (bytes: ArrayBuffer | Uint8Array) =>
  Buffer.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)).toString('base64url');
const part = (value: unknown) => base64Url(new TextEncoder().encode(JSON.stringify(value)));

const pair = (await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
  true,
  ['sign', 'verify']
)) as CryptoKeyPair;
const spki = new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey));
const PEM = `-----BEGIN PUBLIC KEY-----\n${Buffer.from(spki).toString('base64')}\n-----END PUBLIC KEY-----\n`;

let sessions = 0;
/** A session token's claims for `sub`, from a Clerk session of its own, made for `azp`. */
const claimsFor = (sub: string, azp = ORIGIN) => ({
  sub,
  sid: `${sub.replace(/^user_/u, 'sess_')}X${(sessions += 1)}`,
  iss: ISSUER,
  azp,
  exp: NOW + 60,
  nbf: NOW - 5,
  iat: NOW
});

async function sign(claims: Record<string, unknown>, header: Record<string, unknown> = { alg: 'RS256', typ: 'JWT' }) {
  const signed = `${part(header)}.${part(claims)}`;
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, new TextEncoder().encode(signed));
  return `${signed}.${base64Url(signature)}`;
}

const check = { publicKeyPem: PEM, issuer: ISSUER, origin: ORIGIN, now: NOW };
const verifiedSubject = async (token: string, against = check) =>
  (await verifiedSession(token, against))?.subject ?? null;

let env: TournamentEnv;
const call = calls(() => env);

beforeEach(() => {
  env = {
    TOURNAMENT_DB: accountsDb(),
    DEV_LOGIN: 'true',
    CLERK_PUBLISHABLE_KEY: PUBLISHABLE,
    CLERK_SECRET_KEY: 'sk_test_secret',
    CLERK_JWT_KEY: PEM
  };
});

const raw = () => (env.TOURNAMENT_DB as ReturnType<typeof accountsDb>).raw;
const count = (table: string) => (raw().prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;

interface ClerkUser {
  email?: string;
  verified?: boolean;
  status?: number;
  banned?: boolean;
  /** The token's session at Clerk: active unless set. */
  session?: string;
  /** What Clerk answers when asked to end the session: 200 unless set. */
  revokeStatus?: number;
  /** When the token's Clerk session began (ms): a second ago unless set. */
  sessionBegan?: number;
  /** When the password last changed, in milliseconds, or seconds when small. */
  passwordChangedAt?: number;
  username?: string;
}

/* eslint-disable camelcase -- Clerk's field names */
function userAnswer(user: ClerkUser) {
  const addresses = user.email
    ? [
        {
          id: 'idn_1',
          email_address: user.email,
          verification: { status: user.verified ? 'verified' : 'unverified', strategy: 'email_code' }
        }
      ]
    : [];
  return Response.json(
    {
      username: user.username ?? null,
      email_addresses: addresses,
      primary_email_address_id: user.email ? 'idn_1' : null,
      banned: user.banned ?? false,
      locked: false,
      password_last_updated_at: user.passwordChangedAt ?? null
    },
    { status: user.status ?? 200 }
  );
}

/** Clerk's answer for a session read: the session ID names its user, as `claimsFor` makes it. */
function sessionAnswer(user: ClerkUser, path: string) {
  const id = path.split('/')[3] ?? '';
  const owner = id.replace(/^sess_/u, 'user_').replace(/X\d+$/u, '');
  return Response.json({
    id,
    user_id: owner,
    status: user.session ?? 'active',
    created_at: user.sessionBegan ?? Date.now() - 1000
  });
}
/* eslint-enable camelcase */

/** Clerk's Backend API answering for every user as `user` says, while `body` runs; what it was asked. */
async function asClerk<T>(user: ClerkUser, body: () => Promise<T>): Promise<{ result: T; asked: string[] }> {
  const asked: string[] = [];
  const fetch = mock.method(globalThis, 'fetch', (url: string | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(url));
    asked.push(`${init?.method ?? 'GET'} ${pathname}`);
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer sk_test_secret');
    if (pathname.endsWith('/revoke')) {
      return Promise.resolve(Response.json({}, { status: user.revokeStatus ?? 200 }));
    }
    return Promise.resolve(pathname.startsWith('/v1/sessions/') ? sessionAnswer(user, pathname) : userAnswer(user));
  });
  try {
    return { result: await body(), asked };
  } finally {
    fetch.mock.restore();
  }
}

interface Post {
  token: string;
  next?: string;
  origin?: string | null;
  /** Where the form is posted: this site unless set. */
  site?: string;
}

function post({ token, next = '/tools/draft', origin, site = ORIGIN }: Post): Promise<Response> {
  const headers = new Headers({ 'content-type': 'application/x-www-form-urlencoded' });
  const sentFrom = origin === undefined ? site : origin;
  if (sentFrom !== null) {
    headers.set('origin', sentFrom);
  }
  return clerkSignIn.onRequestPost({
    request: new Request(`${site}/api/auth/clerk`, {
      method: 'POST',
      headers,
      body: new URLSearchParams({ token, next })
    }),
    env,
    params: {}
  } as never);
}

const proven = (sub: string): ClerkUser => ({ email: `${sub}@example.com`, verified: true });

function checkAge(cookie: string) {
  return call(ageCheck.onRequestPost, '/api/auth/age', {
    method: 'POST',
    cookie,
    body: { birthDate: `${ADULT}-03-01` }
  });
}

/** A new Clerk account through its age check: the session cookie it ends with. */
async function signUp(sub: string, user: ClerkUser = proven(sub)): Promise<string> {
  const { result: waiting } = await asClerk(user, async () => post({ token: await sign(claimsFor(sub)) }));
  assert.equal(waiting.headers.get('location'), '/welcome');
  const passed = await checkAge(cookieOf(waiting, 'cm_signup'));
  assert.equal(passed.status, 200);
  return cookieOf(passed, 'cm_session');
}

/** Whether a session cookie still signs anyone in. */
const signedIn = async (cookie: string) =>
  Boolean(((await (await call(me.onRequestGet, '/api/me', { cookie })).json()) as { user: unknown }).user);

test('a publishable key names its Frontend API; anything else names none', () => {
  assert.equal(frontendApi(PUBLISHABLE), ISSUER);
  assert.equal(frontendApi(`pk_live_${btoa('clerk.ciphermaniac.com$')}`), 'https://clerk.ciphermaniac.com');
  assert.equal(frontendApi(`pk_test_${btoa('clerk.cm.test')}`), null, 'no closing $');
  assert.equal(frontendApi('pk_test_!!!'), null);
  assert.equal(frontendApi(''), null);
});

test('a token Clerk signed, current, from this instance and made for this origin stands for its user', async () => {
  assert.equal(await verifiedSubject(await sign(claimsFor('user_abc'))), 'user_abc');
  const literalNewlines = PEM.replace(/\n/gu, '\\n');
  assert.equal(
    await verifiedSubject(await sign(claimsFor('user_abc')), { ...check, publicKeyPem: literalNewlines }),
    'user_abc'
  );
});

test('a token out of its window, from elsewhere, or made for another origin stands for no one', async () => {
  const refused = {
    expired: { ...claimsFor('user_abc'), exp: NOW - 30 },
    'not yet valid': { ...claimsFor('user_abc'), nbf: NOW + 30 },
    'another instance': { ...claimsFor('user_abc'), iss: 'https://clerk.other.test' },
    'the events site': claimsFor('user_abc', EVENTS_ORIGIN),
    'no origin': { ...claimsFor('user_abc'), azp: undefined },
    'a session not yet complete': { ...claimsFor('user_abc'), sts: 'pending' },
    'not a user': claimsFor('org_abc')
  };
  for (const [why, claims] of Object.entries(refused)) {
    assert.equal(await verifiedSubject(await sign(claims)), null, why);
  }
  assert.equal(
    await verifiedSubject(await sign(claimsFor('user_abc', EVENTS_ORIGIN)), { ...check, origin: EVENTS_ORIGIN }),
    'user_abc',
    'the same token holds on the site it was made for'
  );
});

test('a token not signed by the instance’s key stands for no one', async () => {
  const good = await sign(claimsFor('user_abc'));
  const [header, , signature] = good.split('.');
  for (const [why, token] of Object.entries({
    forged: `${header}.${part(claimsFor('user_other'))}.${signature}`,
    unsigned: `${part({ alg: 'none' })}.${part(claimsFor('user_abc'))}.`,
    'four parts': `${good}.x`,
    garbage: 'not a token'
  })) {
    assert.equal(await verifiedSubject(token), null, why);
  }
  assert.equal(await verifiedSubject(good, { ...check, publicKeyPem: 'not a key' }), null, 'a bad key fails closed');
});

test('only the primary email proven by an emailed code is the account’s', () => {
  /* eslint-disable camelcase -- Clerk's field names */
  const address = (status: string, strategy = 'email_code') => ({
    id: 'a',
    email_address: 'a@example.com',
    verification: { status, strategy }
  });
  const of = (entry: ReturnType<typeof address>) =>
    primaryEmail({ primary_email_address_id: 'a', email_addresses: [entry] });
  /* eslint-enable camelcase */
  assert.deepEqual(of(address('verified')), { email: 'a@example.com', verified: true, recoverable: true });
  assert.deepEqual(of(address('verified', 'admin')), { email: 'a@example.com', verified: false, recoverable: true });
  assert.deepEqual(of(address('unverified')), { email: 'a@example.com', verified: false, recoverable: false });
  assert.deepEqual(primaryEmail({}), { email: null, verified: false, recoverable: false });
});

test('a token made on the events site, posted here, signs no one in and is not spent', async () => {
  const token = await sign(claimsFor('user_both', EVENTS_ORIGIN));
  const { result, asked } = await asClerk(proven('user_both'), () => post({ token }));
  assert.equal(result.headers.get('location'), '/tools/draft?signin=failed');
  assert.deepEqual(asked, [], 'Clerk was never asked');
  assert.equal(count('clerk_sessions_used') + count('pending_signups'), 0);
});

test('a sign-in posted from another site, or with no Origin, fails before anything is read', async () => {
  const token = await sign(claimsFor('user_abc'));
  for (const origin of [EVENTS_ORIGIN, 'https://evil.test', null]) {
    const { result, asked } = await asClerk({}, () => post({ token, origin }));
    assert.equal(result.headers.get('location'), '/tools/draft?signin=failed', String(origin));
    assert.deepEqual(asked, [], String(origin));
  }
});

test('without all three Clerk keys there is no username sign-in', async () => {
  const offered = (await (await call(me.onRequestGet, '/api/me')).json()) as { providers: string[]; clerkKey: string };
  assert.deepEqual(offered.providers, ['clerk', 'dev']);
  assert.equal(offered.clerkKey, PUBLISHABLE);
  env = { ...env, CLERK_JWT_KEY: undefined };
  assert.equal((await post({ token: await sign(claimsFor('user_abc')) })).status, 503);
});

test('a token that does not hold up, Clerk failing to answer, or a banned user signs no one in', async () => {
  const { result: bad, asked } = await asClerk({}, () => post({ token: 'nope' }));
  assert.equal(bad.headers.get('location'), '/tools/draft?signin=failed');
  assert.deepEqual(asked, []);
  for (const user of [{ status: 500 }, { ...proven('user_x'), banned: true }]) {
    const { result } = await asClerk(user, async () => post({ token: await sign(claimsFor('user_x')) }));
    assert.equal(result.headers.get('location'), '/tools/draft?signin=failed');
  }
  assert.equal(count('users') + count('pending_signups'), 0);
});

test('a new username sign-up waits for the age check, then is an account with the username typed', async () => {
  const { result: waiting, asked } = await asClerk({ ...proven('user_new'), username: 'Keysmash_Q' }, async () =>
    post({ token: await sign(claimsFor('user_new')) })
  );
  assert.deepEqual(asked.map(entry => entry.replace(/X\d+/u, '')).sort(), [
    'GET /v1/sessions/sess_new',
    'GET /v1/users/user_new',
    'POST /v1/sessions/sess_new/revoke'
  ]);
  assert.equal(waiting.headers.get('location'), '/welcome');
  assert.equal(cookieOf(waiting, 'cm_session'), '');
  const passed = await checkAge(cookieOf(waiting, 'cm_signup'));
  assert.deepEqual(await passed.json(), { next: '/tools/draft' });
  const { handle } = raw().prepare('SELECT handle FROM users').get() as { handle: string };
  assert.equal(handle, 'keysmash_q');
});

test('a known username account signs straight in, and without a verified email no one does', async () => {
  await signUp('user_back');
  const { result } = await asClerk(proven('user_back'), async () =>
    post({ token: await sign(claimsFor('user_back')), next: '/cards' })
  );
  assert.equal(result.headers.get('location'), '/cards');
  assert.ok(cookieOf(result, 'cm_session'));
  const { result: unproven } = await asClerk({ email: 'x@example.com', verified: false }, async () =>
    post({ token: await sign(claimsFor('user_nomail')) })
  );
  assert.equal(unproven.headers.get('location'), '/tools/draft?signin=email');
  assert.equal(count('users'), 1);
});

test('a password changed since our sessions were made ends them at the next sign-in, which stays', async () => {
  const before = await signUp('user_reset');
  const changedAt = Date.now() + 1;
  const changed = { ...proven('user_reset'), passwordChangedAt: changedAt, sessionBegan: changedAt + 5 };
  const { result } = await asClerk(changed, async () => post({ token: await sign(claimsFor('user_reset')) }));
  assert.equal(await signedIn(before), false);
  assert.equal(await signedIn(cookieOf(result, 'cm_session')), true);
});

test('a token from a Clerk session begun before the password changed is refused', async () => {
  const old = await signUp('user_stolen');
  const changedAt = Math.floor(Date.now() / 1000) + 30;
  const { result } = await asClerk({ ...proven('user_stolen'), passwordChangedAt: changedAt }, async () =>
    post({ token: await sign(claimsFor('user_stolen')) })
  );
  assert.equal(result.headers.get('location'), '/tools/draft?signin=failed');
  assert.equal(await signedIn(old), false, 'a change Clerk reports in seconds still ends the old sessions');
});

test('a token is good once, from a session still live, which Clerk must end', async () => {
  await signUp('user_once');
  const before = count('sessions');
  const token = await sign(claimsFor('user_once'));
  const { result } = await asClerk(proven('user_once'), async () => Promise.all([post({ token }), post({ token })]));
  assert.equal(result.filter(response => cookieOf(response, 'cm_session')).length, 1);
  const { asked } = await asClerk(proven('user_once'), () => post({ token }));
  assert.deepEqual(asked, [], 'a spent token never reaches Clerk');
  for (const user of [
    { ...proven('user_once'), session: 'revoked' },
    { ...proven('user_once'), revokeStatus: 500 }
  ]) {
    const { result: refused } = await asClerk(user, async () => post({ token: await sign(claimsFor('user_once')) }));
    assert.equal(refused.headers.get('location'), '/tools/draft?signin=failed');
  }
  assert.equal(count('sessions'), before + 1);
});
