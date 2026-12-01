/**
 * Calling the sign-in functions as Pages would, against the shared accounts
 * database (a copy of the events site's schema) in SQLite: requests from this
 * site's origin, the cookies an answer sets, and a provider answering the
 * code exchange.
 */

import { mock } from 'node:test';

import type { TournamentEnv } from '../../functions/lib/auth/env.ts';
import { sqliteD1 } from './sqliteD1.ts';

export const ORIGIN = 'https://ciphermaniac.com';

/** A fresh accounts database. */
export const accountsDb = () => sqliteD1(new URL('../fixtures/d1/tournaments.sql', import.meta.url));

export interface Call {
  method?: string;
  cookie?: string;
  /** The Origin header; this site's on anything but a GET unless set, and none when null. */
  origin?: string | null;
  body?: unknown;
}

export function request(path: string, call: Call = {}): Request {
  const method = call.method ?? 'GET';
  const headers = new Headers();
  if (call.cookie) {
    headers.set('cookie', call.cookie);
  }
  const origin = call.origin === undefined ? (method === 'GET' ? null : ORIGIN) : call.origin;
  if (origin !== null) {
    headers.set('origin', origin);
  }
  if (call.body !== undefined) {
    headers.set('content-type', 'application/json');
  }
  const body = call.body === undefined ? undefined : JSON.stringify(call.body);
  return new Request(path.startsWith('http') ? path : ORIGIN + path, { method, headers, body });
}

type Handler = (context: never) => Promise<Response>;

/** Runs `handler` for `path` as Pages would, with `env` and the route's `params`. */
export function calls(envOf: () => TournamentEnv) {
  return (handler: Handler, path: string, call: Call = {}, params: Record<string, string> = {}) =>
    handler({ request: request(path, call), env: envOf(), params } as never);
}

/** The whole Set-Cookie value an answer gives `name`, or ''. */
export const setCookie = (response: Response, name: string) =>
  response.headers.getSetCookie().find(value => value.startsWith(`${name}=`)) ?? '';

/** The `name=value` pair an answer sets, as the browser sends it back, or ''. */
export const cookieOf = (response: Response, name: string) => setCookie(response, name).split(';')[0] ?? '';

/**
 * A provider answering while `body` runs: its token endpoint with an access
 * token, its profile endpoint with `profile`. `fails` names the one that
 * fails. Returns what `body` did and the URLs asked.
 */
export async function asProvider<T>(
  profile: Record<string, unknown>,
  body: () => Promise<T>,
  fails: 'token' | 'profile' | 'no-token' | null = null
): Promise<{ result: T; asked: string[] }> {
  const asked: string[] = [];
  const fetch = mock.method(globalThis, 'fetch', (url: string | URL) => {
    const address = String(url);
    asked.push(address);
    const token = address.includes('/token');
    if ((token && fails === 'token') || (!token && fails === 'profile')) {
      return Promise.resolve(new Response('no', { status: 400 }));
    }
    // eslint-disable-next-line camelcase -- the OAuth field name
    return Promise.resolve(Response.json(token ? (fails === 'no-token' ? {} : { access_token: 'token' }) : profile));
  });
  try {
    return { result: await body(), asked };
  } finally {
    fetch.mock.restore();
  }
}
