/**
 * Sign-in on the main site, against the accounts database it shares with
 * Ciphermaniac Events. What must hold: a callback signs someone in only with
 * the state this browser was given; a first Google or Discord sign-in waits
 * for the age check, which makes the account only for someone 16 or older;
 * the session cookie is this host's alone, HttpOnly and Lax; and signing out
 * ends only this browser's session.
 */

import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

import * as ageCheck from '../../functions/api/auth/age.ts';
import * as callback from '../../functions/api/auth/callback/[provider].ts';
import * as login from '../../functions/api/auth/login/[provider].ts';
import * as logout from '../../functions/api/auth/logout.ts';
import * as me from '../../functions/api/me.ts';
import { sha256 } from '../../functions/lib/api/sha256.ts';
import type { TournamentEnv } from '../../functions/lib/auth/env.ts';
import { createSession } from '../../functions/lib/auth/session.ts';
import { accountsDb, asProvider, calls, cookieOf, ORIGIN, setCookie } from '../__utils__/accounts.ts';

let env: TournamentEnv;
const call = calls(() => env);

beforeEach(() => {
  env = {
    TOURNAMENT_DB: accountsDb(),
    DEV_LOGIN: 'true',
    GOOGLE_CLIENT_ID: 'google-id',
    GOOGLE_CLIENT_SECRET: 'google-secret',
    DISCORD_CLIENT_ID: 'discord-id',
    DISCORD_CLIENT_SECRET: 'discord-secret'
  };
});

const raw = () => (env.TOURNAMENT_DB as ReturnType<typeof accountsDb>).raw;
/** The rows `sql` reads, as plain objects. */
const rows = (sql: string) =>
  raw()
    .prepare(sql)
    .all()
    .map(row => ({ ...row }));
const count = (table: string) => (raw().prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;

const YEAR = new Date().getUTCFullYear();
const ADULT = YEAR - 30;
const today = new Date().toISOString().slice(5, 10);

/* eslint-disable camelcase -- the providers' field names */
const GOOGLE = { sub: 'g-1', email: 'Pat@Example.com', email_verified: true, picture: null };
const DISCORD = { id: 'd-1', username: 'pat', email: 'kid@example.com', verified: true, avatar: 'abc' };
/* eslint-enable camelcase */

/** Starts a sign-in with `provider` and returns the state it sent, with the cookie that holds it. */
async function start(provider: string, next = '/tools/draft', cookie?: string) {
  const query = `next=${encodeURIComponent(next)}${cookie ? '&link=1' : ''}`;
  const response = await call(login.onRequestGet, `/api/auth/login/${provider}?${query}`, { cookie }, { provider });
  const location = new URL(response.headers.get('location') ?? '', ORIGIN);
  return {
    response,
    location,
    state: location.searchParams.get('state') ?? '',
    cookie: cookieOf(response, 'cm_oauth')
  };
}

/** The provider sending the browser back with `state` and the browser's `cookie`. */
function returnFrom(provider: string, state: string, cookie: string, code = 'code') {
  const query = new URLSearchParams({ code, state }).toString();
  return call(callback.onRequestGet, `/api/auth/callback/${provider}?${query}`, { cookie }, { provider });
}

/** A whole provider sign-in, as `profile` answers: the callback's answer. */
async function signInWith(provider: string, profile: Record<string, unknown>, next = '/tools/draft') {
  const started = await start(provider, next);
  return (await asProvider(profile, () => returnFrom(provider, started.state, started.cookie))).result;
}

function checkAge(cookie: string, body: Record<string, unknown>) {
  return call(ageCheck.onRequestPost, '/api/auth/age', { method: 'POST', cookie, body });
}

/** Who /api/me says is signed in under `cookie`. */
async function userOf(cookie: string) {
  return ((await (await call(me.onRequestGet, '/api/me', { cookie })).json()) as { user: { handle: string } | null })
    .user;
}

/** A dev sign-in's session cookie for the account named `name`. */
async function devSignIn(name: string) {
  const response = await call(login.onRequestGet, `/api/auth/login/dev?name=${name}`, {}, { provider: 'dev' });
  assert.equal(response.status, 302);
  return cookieOf(response, 'cm_session');
}

test('a sign-in starts with a fresh state, kept with where to return in a ten-minute cookie', async () => {
  const google = await start('google');
  assert.equal(google.location.origin, 'https://accounts.google.com');
  assert.equal(google.location.searchParams.get('redirect_uri'), `${ORIGIN}/api/auth/callback/google`);
  assert.equal(google.location.searchParams.get('client_id'), 'google-id');
  assert.ok(google.state.length >= 20);
  assert.equal(
    setCookie(google.response, 'cm_oauth'),
    `cm_oauth=${encodeURIComponent(`${google.state} /tools/draft login`)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600; Secure`
  );
  const discord = await start('discord');
  assert.equal(discord.location.origin, 'https://discord.com');
  assert.equal(discord.location.searchParams.get('redirect_uri'), `${ORIGIN}/api/auth/callback/discord`);
  assert.notEqual(discord.state, google.state);
});

test('a provider without its keys, or one that has no redirect, starts nothing', async () => {
  env = { TOURNAMENT_DB: accountsDb() };
  assert.equal((await start('google')).response.status, 503);
  assert.equal((await start('clerk')).response.status, 404);
  assert.equal((await start('github')).response.status, 404);
  assert.equal((await start('dev')).response.status, 404, 'dev sign-in is off unless asked for');
  env = { TOURNAMENT_DB: accountsDb(), DEV_LOGIN: 'true', ENVIRONMENT: 'production' };
  assert.equal((await start('dev')).response.status, 404, 'and never in production');
});

test('a callback without the state this browser was given signs no one in and asks the provider nothing', async () => {
  const { state, cookie } = await start('google');
  const other = await start('google');
  const tries = {
    'no cookie': () => returnFrom('google', state, ''),
    "another sign-in's state": () => returnFrom('google', state, other.cookie),
    'no state': () => returnFrom('google', '', cookie),
    'no code': () => returnFrom('google', state, cookie, ''),
    'the dev provider': () => returnFrom('dev', state, cookie)
  };
  for (const [why, attempt] of Object.entries(tries)) {
    const { result, asked } = await asProvider(GOOGLE, attempt);
    assert.equal(result.status, 302, why);
    assert.equal(result.headers.get('location'), '/tools/draft?signin=failed', why);
    assert.match(setCookie(result, 'cm_oauth'), /Max-Age=0/u, why);
    assert.deepEqual(asked, [], why);
  }
  assert.equal(count('pending_signups') + count('users') + count('sessions'), 0);
});

test('a provider that fails the exchange signs no one in', async () => {
  for (const fails of ['token', 'profile', 'no-token'] as const) {
    const { state, cookie } = await start('google');
    const { result } = await asProvider(GOOGLE, () => returnFrom('google', state, cookie), fails);
    assert.equal(result.headers.get('location'), '/tools/draft?signin=failed', fails);
  }
  const { state, cookie } = await start('google');
  const { result } = await asProvider({ ...GOOGLE, sub: '' }, () => returnFrom('google', state, cookie));
  assert.equal(result.headers.get('location'), '/tools/draft?signin=failed', 'no account ID');
  assert.equal(count('pending_signups') + count('users'), 0);
});

test('a first Google sign-in waits for the age check, which makes the account and signs it in', async () => {
  const waiting = await signInWith('google', GOOGLE);
  assert.equal(waiting.headers.get('location'), '/welcome');
  assert.match(setCookie(waiting, 'cm_oauth'), /Max-Age=0/u);
  assert.match(setCookie(waiting, 'cm_signup'), /HttpOnly; SameSite=Lax; Max-Age=900; Secure$/u);
  assert.equal(count('users'), 0, 'no account before the age check');
  const signup = cookieOf(waiting, 'cm_signup');
  assert.equal((await call(ageCheck.onRequestGet, '/api/auth/age', { cookie: signup })).status, 204);

  const passed = await checkAge(signup, { birthDate: `${ADULT}-03-01`, handle: 'Drafter', firstName: 'Pat' });
  assert.equal(passed.status, 200);
  assert.deepEqual(await passed.json(), { next: '/tools/draft' });
  assert.match(setCookie(passed, 'cm_signup'), /Max-Age=0/u);
  const session = cookieOf(passed, 'cm_session');
  assert.equal((await userOf(session))?.handle, 'drafter');
  assert.deepEqual(
    rows('SELECT email, birth_date, age_birth_year, first_name FROM users')[0],
    { email: 'pat@example.com', birth_date: `02/27/${ADULT}`, age_birth_year: ADULT, first_name: 'Pat' } // eslint-disable-line camelcase
  );
  assert.deepEqual(rows('SELECT provider, subject FROM identities'), [{ provider: 'google', subject: 'g-1' }]);
  assert.equal(count('account_badges'), 1, 'a new account is granted its launch badge');

  const again = await signInWith('google', GOOGLE, '/cards');
  assert.equal(again.headers.get('location'), '/cards', 'a known account signs straight in');
  assert.equal((await userOf(cookieOf(again, 'cm_session')))?.handle, 'drafter');
  assert.equal(count('users'), 1);
});

test('the age check is passed on a sixteenth birthday, and a sign-up a day short of it keeps nothing', async () => {
  const sixteen = await signInWith('discord', DISCORD);
  const passed = await checkAge(cookieOf(sixteen, 'cm_signup'), { birthDate: `${YEAR - 16}-${today}` });
  assert.equal(passed.status, 200);
  raw().exec('DELETE FROM sessions; DELETE FROM identities; DELETE FROM account_badges; DELETE FROM users');

  const younger = new Date();
  younger.setUTCFullYear(YEAR - 16);
  younger.setUTCDate(younger.getUTCDate() + 1);
  const waiting = await signInWith('discord', DISCORD);
  const refused = await checkAge(cookieOf(waiting, 'cm_signup'), { birthDate: younger.toISOString().slice(0, 10) });
  assert.equal(refused.status, 403);
  assert.deepEqual(await refused.json(), { error: 'Ciphermaniac accounts are for people 16 and older.', minor: true });
  assert.equal(cookieOf(refused, 'cm_session'), '');
  assert.equal(count('users') + count('identities') + count('sessions') + count('pending_signups'), 0);
});

test('the age check asks again for a date that is no date or a username someone holds, then not for a wait used up', async () => {
  await devSignIn('taken');
  const waiting = await signInWith('google', GOOGLE);
  const signup = cookieOf(waiting, 'cm_signup');
  assert.equal((await checkAge(signup, { birthDate: 'soon' })).status, 400);
  assert.equal((await checkAge(signup, { birthDate: `${ADULT}-03-01`, handle: '!' })).status, 400);
  assert.equal((await checkAge(signup, { birthDate: `${ADULT}-03-01`, handle: 'Taken' })).status, 409);
  assert.equal((await checkAge(signup, { birthDate: `${ADULT}-03-01` })).status, 200, 'the wait was still there');
  assert.equal((await checkAge(signup, { birthDate: `${ADULT}-03-01` })).status, 410);
  assert.equal((await call(ageCheck.onRequestGet, '/api/auth/age', { cookie: signup })).status, 410);
  assert.equal((await call(ageCheck.onRequestGet, '/api/auth/age')).status, 410);
  const elsewhere = { method: 'POST', cookie: signup, origin: 'https://evil.test', body: {} };
  assert.equal((await call(ageCheck.onRequestPost, '/api/auth/age', elsewhere)).status, 403);
});

test('an account made before the age check, whose sign-in says it is under 16, is emptied', async () => {
  raw().exec(
    "INSERT INTO users (id, handle, email, created_at) VALUES ('old', 'old-handle', 'kid@example.com', 1);" +
      "INSERT INTO identities (provider, subject, user_id) VALUES ('discord', 'd-1', 'old');" +
      "INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ('hash', 'old', 9999999999999);"
  );
  const waiting = await signInWith('discord', DISCORD);
  assert.equal(waiting.headers.get('location'), '/welcome', 'it waits for the age check it never passed');
  const refused = await checkAge(cookieOf(waiting, 'cm_signup'), { birthDate: `${YEAR - 10}-01-01` });
  assert.equal(refused.status, 403);
  const user = raw().prepare("SELECT email, role, handle FROM users WHERE id = 'old'").get() as Record<string, unknown>;
  assert.equal(user.email, null);
  assert.equal(user.role, 'revoked');
  assert.match(String(user.handle), /^player-/u);
  assert.equal(count('identities') + count('sessions') + count('pending_signups'), 0);
});

test('a session cookie is this host’s alone, HttpOnly, Lax, Secure over https, and kept only as its hash', async () => {
  const response = await call(
    login.onRequestGet,
    '/api/auth/login/dev?name=pat&next=/tools/draft',
    {},
    {
      provider: 'dev'
    }
  );
  assert.equal(response.headers.get('location'), '/tools/draft');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const value = setCookie(response, 'cm_session');
  assert.match(value, /^cm_session=[\w-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=2592000; Secure$/u);
  assert.doesNotMatch(value, /Domain=/iu, 'host-only: never sent to the events site');
  const token = value.slice('cm_session='.length, value.indexOf(';'));
  const kept = raw().prepare('SELECT token_hash FROM sessions').all() as { token_hash: string }[];
  assert.deepEqual(
    kept.map(row => row.token_hash),
    [await sha256(token)]
  );

  const local = await call(
    login.onRequestGet,
    'http://localhost:8788/api/auth/login/dev?name=pat',
    {},
    {
      provider: 'dev'
    }
  );
  assert.doesNotMatch(setCookie(local, 'cm_session'), /Secure/u, 'plain http is a local dev server');
});

test('signing out ends this browser’s session and leaves the account’s others, the events site’s included', async () => {
  const here = await devSignIn('pat');
  const second = await devSignIn('pat');
  const { id } = raw().prepare("SELECT id FROM users WHERE handle = 'pat'").get() as { id: string };
  const eventsToken = await createSession(env.TOURNAMENT_DB!, id);

  for (const origin of ['https://evil.test', 'https://events.ciphermaniac.com', null]) {
    const refused = await call(logout.onRequestPost, '/api/auth/logout', { method: 'POST', cookie: here, origin });
    assert.equal(refused.status, 403, String(origin));
  }
  assert.equal(count('sessions'), 3);

  const out = await call(logout.onRequestPost, '/api/auth/logout', { method: 'POST', cookie: here });
  assert.equal(out.status, 204);
  assert.match(setCookie(out, 'cm_session'), /^cm_session=; .*Max-Age=0/u);
  assert.equal(await userOf(here), null);
  assert.equal((await userOf(second))?.handle, 'pat');
  assert.equal((await userOf(`cm_session=${eventsToken}`))?.handle, 'pat');
  assert.equal(count('sessions'), 2);
});

test('who is signed in, and which sign-ins to offer, for the page to read', async () => {
  const anyone = await call(me.onRequestGet, '/api/me');
  assert.equal(anyone.headers.get('cache-control'), 'no-store');
  assert.equal(anyone.headers.get('access-control-allow-origin'), null);
  assert.deepEqual(await anyone.json(), { user: null, providers: ['google', 'discord', 'dev'], clerkKey: null });
  const user = await userOf(await devSignIn('pat'));
  assert.equal(user?.handle, 'pat');
  env = {};
  assert.deepEqual(await (await call(me.onRequestGet, '/api/me')).json(), {
    user: null,
    providers: [],
    clerkKey: null
  });
});

test('a dev sign-in is a grown-up’s unless it says otherwise; a minor’s is refused, and a gated one waits', async () => {
  const dev = (query: string) => call(login.onRequestGet, `/api/auth/login/dev?${query}`, {}, { provider: 'dev' });
  assert.equal((await dev(`name=kid&birth=${YEAR - 10}-01-01`)).status, 403);
  const gated = await dev('name=new&gate=1');
  assert.equal(gated.headers.get('location'), '/welcome');
  const passed = await checkAge(cookieOf(gated, 'cm_signup'), { birthDate: `${ADULT}-01-01` });
  assert.equal((await userOf(cookieOf(passed, 'cm_session')))?.handle, 'new');
});

test('linking adds a provider to the signed-in account, and asks for a sign-in first', async () => {
  assert.equal((await start('google', '/settings', 'cm_session=none')).response.status, 401);
  const session = await devSignIn('pat');
  const started = await start('google', '/settings', session);
  assert.match(decodeURIComponent(started.cookie), / \/settings link$/u);
  const { result } = await asProvider(GOOGLE, () =>
    returnFrom('google', started.state, `${started.cookie}; ${session}`)
  );
  assert.equal(result.headers.get('location'), '/settings');
  assert.deepEqual(rows('SELECT provider FROM identities ORDER BY provider'), [
    { provider: 'dev' },
    { provider: 'google' }
  ]);
  const someoneElse = await devSignIn('sam');
  const again = await start('google', '/settings', someoneElse);
  const taken = await asProvider(GOOGLE, () => returnFrom('google', again.state, `${again.cookie}; ${someoneElse}`));
  assert.equal(taken.result.headers.get('location'), '/tools/draft?link=used');
});
