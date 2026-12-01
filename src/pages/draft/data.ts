/**
 * Where Draft's data comes from: the server's published market state
 * (`/api/draft/season`), the event's card book and lists beside its live
 * rounds on R2, and, for a signed-in player, their season from the server.
 * @module src/pages/draft/data
 */

import { isRecord } from '../../../shared/data/validate';
import type { ListOutcomes, Market, PickRefusal, Wallet } from '../../../shared/draft/book';
import type { CardBook } from '../../../shared/draft/cards';
import type { EventState } from '../../../shared/draft/event';
import { draftCardsKey, draftListsKey, readCardBook, readLists } from '../../../shared/draft/files';
import type { LiveEvent } from '../../../shared/live/types';
import { createDataClient } from '../../lib/data/client';

/** Beside the live rounds, so read as written, and shared by readers for the same twenty seconds the live pages use. */
const r2 = createDataClient({
  resolvePath: path => path,
  ttlMs: 20_000,
  fetch: (input, init) => globalThis.fetch(input, { ...init, cache: 'no-cache' })
});

export interface Published {
  season: string;
  /** The event Draft follows, once its picks open. */
  event: EventState | null;
  /** The scheduled event whose picks aren't open yet. */
  upcoming: LiveEvent | null;
  markets: Market[];
}

const KINDS = new Set(['deck', 'player', 'day2', 'match']);
const isNumbers = (value: unknown) => Array.isArray(value) && value.every(n => typeof n === 'number');

const isMarket = (value: unknown): boolean =>
  isRecord(value) &&
  typeof value.id === 'string' &&
  KINDS.has(String(value.kind)) &&
  Array.isArray(value.names) &&
  isNumbers(value.q) &&
  isNumbers(value.q0) &&
  typeof value.b === 'number' &&
  typeof value.version === 'number' &&
  typeof value.status === 'string';

const isEvent = (value: unknown): boolean =>
  value === null ||
  (isRecord(value) &&
    typeof value.slug === 'string' &&
    typeof value.round === 'number' &&
    typeof value.kind === 'string');

function readPublished(value: unknown): Published | null {
  if (!isRecord(value) || typeof value.season !== 'string' || !isEvent(value.event)) {
    return null;
  }
  const markets = Array.isArray(value.markets) && value.markets.every(isMarket) ? (value.markets as Market[]) : null;
  return markets && { ...(value as unknown as Published), markets };
}

/** The published state for the season's event, or for one event Draft followed. Null when the server can't say. */
export async function fetchPublished(slug?: string): Promise<Published | null> {
  try {
    const query = slug ? `?event=${encodeURIComponent(slug)}` : '';
    const response = await fetch(`/api/draft/season${query}`, { cache: 'no-store' });
    return response.ok ? readPublished(await response.json()) : null;
  } catch {
    return null;
  }
}

export async function fetchBook(slug: string): Promise<CardBook | null> {
  return readCardBook(await r2.fetchJsonOptional<unknown>(`/${draftCardsKey(slug)}`));
}

export async function fetchLists(rk9Id: string): Promise<ListOutcomes | null> {
  return readLists(await r2.fetchJsonOptional<unknown>(`/${draftListsKey(rk9Id)}`));
}

/** Decks viewers have named at the event, by seat key, from the live page's reports. */
export async function fetchReportedDecks(slug: string): Promise<Record<string, string>> {
  const reports = await r2.fetchJsonOptional<unknown>(`/live/v1/${slug}/reports.json`);
  return isRecord(reports) && isRecord(reports.decks) ? (reports.decks as Record<string, string>) : {};
}

/** Who is signed in, and the ways in the server offers (`/api/me`). */
export interface Me {
  /** The signed-in account's username; null plays locally. */
  handle: string | null;
  /** `google`, `discord`, `clerk` (username and password) and, on a local server, `dev`. */
  providers: string[];
  clerkKey: string | null;
}

const SIGNED_OUT: Me = { handle: null, providers: [], clerkKey: null };

/** Who this browser is signed in as; anything but a clear answer plays locally. */
export async function fetchMe(): Promise<Me> {
  try {
    const response = await fetch('/api/me', { cache: 'no-store' });
    const body: unknown = response.ok ? await response.json() : null;
    if (!isRecord(body)) {
      return SIGNED_OUT;
    }
    const providers = Array.isArray(body.providers) ? body.providers.filter(p => typeof p === 'string') : [];
    return {
      handle: isRecord(body.user) && typeof body.user.handle === 'string' ? body.user.handle : null,
      providers,
      clerkKey: typeof body.clerkKey === 'string' ? body.clerkKey : null
    };
  } catch {
    return SIGNED_OUT;
  }
}

export interface Leader {
  handle: string;
  points: number;
  rank: number;
}

export interface Leaders {
  season: string;
  players: number;
  top: Leader[];
  /** The signed-in player's own place; null signed out or before their first pick. */
  mine: Leader | null;
}

const isLeader = (value: unknown): value is Leader =>
  isRecord(value) &&
  typeof value.handle === 'string' &&
  typeof value.points === 'number' &&
  typeof value.rank === 'number';

/** The season's leaderboard, or null when the server didn't answer with one. */
export async function fetchLeaders(): Promise<Leaders | null> {
  try {
    const response = await fetch('/api/draft/leaderboard', { cache: 'no-store' });
    const body: unknown = response.ok ? await response.json() : null;
    const valid =
      isRecord(body) &&
      typeof body.season === 'string' &&
      typeof body.players === 'number' &&
      Array.isArray(body.top) &&
      body.top.every(isLeader) &&
      (body.mine === null || isLeader(body.mine));
    return valid ? (body as unknown as Leaders) : null;
  } catch {
    return null;
  }
}

/** Ends this browser's session; the page reloads to start the local season again. */
export async function signOut(): Promise<void> {
  await fetch('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
}

const isWallet = (value: unknown): value is Wallet =>
  isRecord(value) &&
  typeof value.balance === 'number' &&
  Array.isArray(value.picks) &&
  Array.isArray(value.cardPicks) &&
  Array.isArray(value.house);

/** The signed-in season, or null when the server didn't answer with one. */
export async function fetchMine(): Promise<Wallet | null> {
  try {
    const response = await fetch('/api/draft/me', { cache: 'no-store' });
    const body: unknown = response.ok ? await response.json() : null;
    return isRecord(body) && isWallet(body.wallet) ? body.wallet : null;
  } catch {
    return null;
  }
}

export type Posted = { ok: true; wallet: Wallet; market?: Market } | { ok: false; reason: PickRefusal };

const REASONS = new Set<string>(['closed', 'funds', 'moved', 'stake']);

/** Sends a signed-in pick. A refusal the server explains comes back as its reason; anything else as unsaved. */
export async function postPick(body: Record<string, unknown>): Promise<Posted> {
  try {
    const response = await fetch('/api/draft/pick', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const answer: unknown = await response.json();
    if (response.ok && isRecord(answer) && isWallet(answer.wallet)) {
      return {
        ok: true,
        wallet: answer.wallet,
        market: isMarket(answer.market) ? (answer.market as Market) : undefined
      };
    }
    const reason = isRecord(answer) ? String(answer.reason) : '';
    return { ok: false, reason: REASONS.has(reason) ? (reason as PickRefusal) : 'unsaved' };
  } catch {
    return { ok: false, reason: 'unsaved' };
  }
}
