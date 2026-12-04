/**
 * Where Draft's data comes from: the server's published market state
 * (`/api/draft/season`), the event's card book and lists beside its live
 * rounds on R2, and, for a signed-in player, their season from the server.
 * @module src/pages/draft/data
 */

import { isRecord } from '../../../shared/data/validate';
import type { ListOutcomes, Market, PickRefusal, Wallet } from '../../../shared/draft/book';
import type { CardBook } from '../../../shared/draft/cards';
import { type EventState, LIST_TIERS } from '../../../shared/draft/event';
import {
  draftCardsKey,
  draftFeaturedKey,
  draftListsKey,
  type FeaturedFile,
  readCardBook,
  readFeatured,
  readLists
} from '../../../shared/draft/files';
import type { LiveEvent, LiveIndex } from '../../../shared/live/types';
import { createDataClient } from '../../lib/data/client';

/** Beside the live rounds, so read as written, and shared by readers for the same twenty seconds the live pages use. */
const r2 = createDataClient({
  resolvePath: path => path,
  ttlMs: 20_000,
  fetch: (input, init) => globalThis.fetch(input, { ...init, cache: 'no-cache' })
});

/** One event on the board, as the server publishes it. */
export interface Part {
  /** The event Draft follows, once its picks open. */
  event: EventState | null;
  /** The scheduled event whose picks aren't open yet. */
  upcoming: LiveEvent | null;
  markets: Market[];
}

/** The board: its first event, which carries the deck and card picks, then the rest of its weekend (`more`). */
export interface Published extends Part {
  season: string;
  more: Part[];
}

const KINDS = new Set<string>([...LIST_TIERS, 'match']);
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

const isPart = (value: unknown): value is Part =>
  isRecord(value) && isEvent(value.event) && Array.isArray(value.markets) && value.markets.every(isMarket);

function readPublished(value: unknown): Published | null {
  if (!isRecord(value) || typeof value.season !== 'string' || !isPart(value)) {
    return null;
  }
  const more = Array.isArray(value.more) ? value.more : [];
  return more.every(isPart) ? { ...(value as unknown as Published), more } : null;
}

/**
 * The published state for the season's event, or for one event Draft followed.
 * `version` names the live indexes this page has seen (store `lookLive`), so
 * the server's shared copy is from after them. Null when the server can't say.
 */
export async function fetchPublished(slug?: string, version = ''): Promise<Published | null> {
  try {
    const query = new URLSearchParams({ ...(slug ? { event: slug } : {}), ...(version ? { v: version } : {}) });
    const response = await fetch(`/api/draft/season${query.size > 0 ? `?${query}` : ''}`, { cache: 'no-store' });
    return response.ok ? readPublished(await response.json()) : null;
  } catch {
    return null;
  }
}

/** An event's card book; `fresh` reads it again rather than from what this page read in the last twenty seconds. */
export async function fetchBook(slug: string, fresh = false): Promise<CardBook | null> {
  if (fresh) {
    r2.clearCache();
  }
  return readCardBook(await r2.fetchJsonOptional<unknown>(`/${draftCardsKey(slug)}`));
}

/** The field the poller priced for an event: every player Draft can pick. Null until the roster or round 1 lists someone. */
export async function fetchField(slug: string): Promise<FeaturedFile | null> {
  return readFeatured(await r2.fetchJsonOptional<unknown>(`/${draftFeaturedKey(slug)}`));
}

/** An event's live index, through the CDN; null until the poller has seen a round posted. */
export async function fetchIndex(slug: string): Promise<LiveIndex | null> {
  const index = await r2.fetchJsonOptional<unknown>(`/live/v1/${encodeURIComponent(slug)}/index.json`);
  return isRecord(index) && typeof index.round === 'number' ? (index as unknown as LiveIndex) : null;
}

/**
 * The live schedule as the banner keeps it in this browser (lib/liveSchedule),
 * read from storage rather than through that module: importing it from Draft
 * splits the live chunk every page loads. The banner asks for it as the site
 * starts, so it is usually stored before Draft draws, even on a first visit.
 */
export function storedSchedule(): LiveEvent[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem('cm-live-schedule') ?? 'null');
    const events = isRecord(stored) && isRecord(stored.schedule) ? stored.schedule.events : null;
    return Array.isArray(events) ? (events as LiveEvent[]) : [];
  } catch {
    return [];
  }
}

/** An event's lists; null when they don't load, whatever the reason. */
export async function fetchLists(rk9Id: string): Promise<ListOutcomes | null> {
  return readLists(await r2.fetchJsonOptional<unknown>(`/${draftListsKey(rk9Id)}`).catch(() => null));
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

/** Who this browser is signed in as; null when the server didn't answer, so neither season starts on a guess. */
export async function fetchMe(): Promise<Me | null> {
  try {
    const response = await fetch('/api/me', { cache: 'no-store' });
    const body: unknown = response.ok ? await response.json() : null;
    if (!isRecord(body)) {
      return null;
    }
    const providers = Array.isArray(body.providers) ? body.providers.filter(p => typeof p === 'string') : [];
    return {
      handle: isRecord(body.user) && typeof body.user.handle === 'string' ? body.user.handle : null,
      providers,
      clerkKey: typeof body.clerkKey === 'string' ? body.clerkKey : null
    };
  } catch {
    return null;
  }
}

export interface Leader {
  handle: string;
  points: number;
  rank: number;
  /** Net on the weekend's settled picks; null with no pick there. Not on `mine`. */
  week?: number | null;
}

export interface Leaders {
  season: string;
  players: number;
  /** Every ranked season, by points. */
  top: Leader[];
  /** The board the weekend column nets, and whether its events are done; null before its first pick. */
  weekend: { slugs: string[]; done: boolean } | null;
  /** The signed-in player's own place; null signed out or before their first pick. */
  mine: Leader | null;
}

const isLeader = (value: unknown): value is Leader =>
  isRecord(value) &&
  typeof value.handle === 'string' &&
  typeof value.points === 'number' &&
  typeof value.rank === 'number' &&
  (value.week === undefined || value.week === null || typeof value.week === 'number');

const isWeekend = (value: unknown): boolean =>
  value === null ||
  (isRecord(value) &&
    typeof value.done === 'boolean' &&
    Array.isArray(value.slugs) &&
    value.slugs.every(slug => typeof slug === 'string'));

const isLeaders = (body: unknown): body is Leaders =>
  isRecord(body) &&
  typeof body.season === 'string' &&
  typeof body.players === 'number' &&
  Array.isArray(body.top) &&
  body.top.every(isLeader) &&
  isWeekend(body.weekend ?? null) &&
  (body.mine === null || isLeader(body.mine));

/** The ranks, as of the settlements this page has seen (`at`), so the server's shared copy is never from before them. */
export async function fetchLeaders(at = ''): Promise<Leaders | null> {
  try {
    const response = await fetch(`/api/draft/leaderboard?at=${encodeURIComponent(at)}`, { cache: 'no-store' });
    const body: unknown = response.ok ? await response.json() : null;
    return isLeaders(body) ? { ...body, weekend: body.weekend ?? null } : null;
  } catch {
    return null;
  }
}

/** A leaderboard player's picks, open and settled, in a season, and their events' names, newest first. */
export interface PlayerPicks {
  wallet: Wallet;
  events: { slug: string; name: string }[];
}

const isEventName = (value: unknown) =>
  isRecord(value) && typeof value.slug === 'string' && typeof value.name === 'string';

/** A player's picks, as of the settlements this page has seen (`at`); null when they don't load. */
export async function fetchPicks(player: string, season: string, at: string): Promise<PlayerPicks | null> {
  try {
    const response = await fetch(`/api/draft/picks?${new URLSearchParams({ player, season, at })}`);
    const body: unknown = response.ok ? await response.json() : null;
    const valid =
      isRecord(body) && isWallet(body.wallet) && Array.isArray(body.events) && body.events.every(isEventName);
    return valid ? (body as unknown as PlayerPicks) : null;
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
  Array.isArray(value.deckPicks) &&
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

/** A signed-in pick's answer; a refusal because the price moved carries the market as it stands. */
export type Posted =
  { ok: true; wallet: Wallet; market?: Market } | { ok: false; reason: PickRefusal; market?: Market };

const marketIn = (answer: Record<string, unknown>): Market | undefined =>
  isMarket(answer.market) ? (answer.market as Market) : undefined;

const REASONS = new Set<string>(['closed', 'funds', 'moved', 'stake']);

/** Opens a player's market on the server for a local pick on it, which settles on it there; null if it can't. */
export async function openMarket(event: string, market: string): Promise<Market | null> {
  try {
    const response = await fetch('/api/draft/open', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event, market })
    });
    const answer: unknown = response.ok ? await response.json() : null;
    return isRecord(answer) ? (marketIn(answer) ?? null) : null;
  } catch {
    return null;
  }
}

/** Sends a signed-in pick. A refusal the server explains comes back as its reason; anything else as unsaved. */
export async function postPick(body: Record<string, unknown>): Promise<Posted> {
  try {
    const response = await fetch('/api/draft/pick', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const answer: unknown = await response.json();
    if (!isRecord(answer)) {
      return { ok: false, reason: 'unsaved' };
    }
    if (response.ok && isWallet(answer.wallet)) {
      return { ok: true, wallet: answer.wallet, market: marketIn(answer) };
    }
    const reason = String(answer.reason);
    return REASONS.has(reason)
      ? { ok: false, reason: reason as PickRefusal, market: reason === 'moved' ? marketIn(answer) : undefined }
      : { ok: false, reason: 'unsaved' };
  } catch {
    return { ok: false, reason: 'unsaved' };
  }
}
