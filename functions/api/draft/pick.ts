/**
 * POST /api/draft/pick: one signed-in pick, priced and recorded by the server.
 *
 * The body names the event and one of:
 * - `{ kind: 'market', market, outcome, stake, version }`: a pick at the quote
 *   seen at `version`, refused as `moved` if anyone picked or the house
 *   repriced since;
 * - `{ kind: 'deck', deck, tier, stake, revision }`: a deck pick at the share
 *   the card book `revision` predicted, refused as `moved` on any other book;
 * - `{ kind: 'card', card, stake, exact?, revision }`: a card pick at the
 *   odds it was quoted on, the card book and the sizes they count over
 *   (book `cardRevision`), refused as `moved` on any other;
 * - `{ kind: 'house' }`: the house offer.
 *
 * The house step runs first, so a pick is checked against the newest state;
 * the write then lands only if nothing changed under it (see lib/draft/db).
 * On a board, a deck, card or house pick goes to its first event and is
 * checked against every event on it (shared/draft/board).
 * Answers `{ wallet, market? }`, or 409 with the `reason` it was refused, and
 * for `moved` the `market` as it stands.
 */

import { readJsonObject } from '../../lib/api/body.js';
import { jsonError, jsonResponse, PRIVATE } from '../../lib/api/responses.js';
import { sameOrigin } from '../../lib/auth/env.js';
import {
  aboutOf,
  boardNames,
  cardRevision,
  deckList,
  HOUSE_AT_MOST,
  HOUSE_CARD,
  houseOffered,
  type Market,
  type PickRefusal,
  quoteCard,
  quoteDeck,
  quotePick
} from '../../../shared/draft/book.js';
import { cardList } from '../../../shared/draft/cards.js';
import { carries, type EventState, LIST_TIERS, type ListTier } from '../../../shared/draft/event.js';
import { isRecord } from '../../../shared/data/validate.js';
import {
  claimHouse,
  placeFixedPick,
  placeMarketPick,
  type Placing,
  readEvent,
  readWallet,
  type Stored
} from '../../lib/draft/db.js';
import { weekendOf } from '../../../shared/live/draftDay.js';
import { readBoardBook, type Ready, step } from '../../lib/draft/house.js';
import { type DraftContext, readyOf, signedIn } from '../../lib/draft/request.js';

const MAX_BODY_BYTES = 1024;

/** A refusal; one because the price moved carries the market as it stands, so the slip can show the new quote. */
const refused = (reason: PickRefusal, market?: Market) =>
  jsonResponse(
    { error: 'Pick refused', reason, market: reason === 'moved' ? market : undefined },
    { status: 409, cacheControl: 'no-store', cors: false }
  );

const num = (value: unknown): number => (typeof value === 'number' ? value : NaN);

interface Asked {
  ready: Ready;
  stored: Stored;
  at: Placing;
  body: Record<string, unknown>;
  now: number;
}

/** The board's followed events, this one first and the others stepped; the event itself off a board. */
async function boardFor(ready: Ready, state: EventState, now: number): Promise<EventState[]> {
  const events = [state];
  for (const w of state.with ?? []) {
    const stored = await readEvent(ready.db, w.slug);
    events.push(...(stored ? [(await step(ready, stored, now)).row.state] : []));
  }
  return events;
}

/** The board's decks and cards, priced on every event's book, and the book's revision. */
async function boardCards(ready: Ready, state: EventState) {
  const book = (await readBoardBook(ready.bucket, [state, ...(state.with ?? [])])) ?? {
    decks: [],
    shares: [],
    cards: []
  };
  return { decks: deckList(book), cards: cardList(book), revision: book.revision ?? '' };
}

async function marketPick({ ready, stored, at, body, now }: Asked): Promise<Response> {
  const wallet = await readWallet(ready.db, at.season, at.account);
  const market = stored.markets.find(m => m.id === body.market);
  const order = { outcome: num(body.outcome), stake: num(body.stake), version: num(body.version) };
  const { state } = stored.row;
  const quoted = quotePick({ event: state, now }, market, order, wallet);
  if (!quoted.ok || !market) {
    return refused(quoted.ok ? 'closed' : quoted.reason, market);
  }
  const pick = {
    slug: at.slug,
    ...boardNames(state),
    market: market.id,
    about: aboutOf(market),
    ...quoted.filled,
    at: now
  };
  if ((await placeMarketPick(ready.db, at, { pick, next: quoted.next, quoted: order.version })) === null) {
    // Something moved under it: the market, the event, or the wallet from another tab.
    const current = (await readEvent(ready.db, at.slug))?.markets.find(m => m.id === market.id);
    return refused(current?.version !== order.version ? 'moved' : 'funds', current);
  }
  return answer(ready, at, quoted.next);
}

async function deckPick({ ready, stored, at, body, now }: Asked): Promise<Response> {
  const { state } = stored.row;
  const tier = LIST_TIERS.find(t => t === body.tier) as ListTier | undefined;
  if (!carries(state) || !tier) {
    return refused('closed');
  }
  const board = await boardFor(ready, state, now);
  const [wallet, { decks, revision }] = await Promise.all([
    readWallet(ready.db, at.season, at.account),
    boardCards(ready, state)
  ]);
  if ((body.revision ?? '') !== revision) {
    return refused('moved');
  }
  const deck = decks.find(d => d.label === body.deck);
  const quoted = quoteDeck({ event: state, now, board }, deck, { tier, stake: num(body.stake) }, wallet);
  if (!quoted.ok) {
    return refused(quoted.reason);
  }
  return (await placeFixedPick(ready.db, at, { kind: 'deck', pick: quoted.pick })) === null
    ? refused('funds')
    : answer(ready, at);
}

async function cardPick({ ready, stored, at, body, now }: Asked): Promise<Response> {
  const { state } = stored.row;
  // A board's card picks are its first event's.
  if (!carries(state)) {
    return refused('closed');
  }
  const board = await boardFor(ready, state, now);
  const [wallet, { cards, revision }] = await Promise.all([
    readWallet(ready.db, at.season, at.account),
    boardCards(ready, state)
  ]);
  if ((body.revision ?? '') !== cardRevision(revision, state)) {
    return refused('moved');
  }
  const exact = typeof body.exact === 'number' ? body.exact : undefined;
  const quoted = quoteCard(
    { event: state, now, board },
    cards.find(c => c.uid === body.card),
    { stake: num(body.stake), exact },
    wallet
  );
  if (!quoted.ok) {
    return refused(quoted.reason);
  }
  return (await placeFixedPick(ready.db, at, { kind: 'card', pick: quoted.pick })) === null
    ? refused('funds')
    : answer(ready, at);
}

async function housePick({ ready, stored, at, now }: Asked): Promise<Response> {
  const { state } = stored.row;
  const board = await boardFor(ready, state, now);
  const [wallet, { cards }] = await Promise.all([
    readWallet(ready.db, at.season, at.account),
    boardCards(ready, state)
  ]);
  const card = cards.find(c => c.name === HOUSE_CARD);
  if (!card || !houseOffered(wallet, board)) {
    return refused('closed');
  }
  const taken = await claimHouse(ready.db, at, { slug: at.slug, card: card.uid }, HOUSE_AT_MOST);
  return taken === null ? refused('closed') : answer(ready, at);
}

async function answer(ready: Ready, at: Placing, market?: unknown): Promise<Response> {
  return jsonResponse({ wallet: await readWallet(ready.db, at.season, at.account), market }, PRIVATE);
}

const KINDS = { market: marketPick, deck: deckPick, card: cardPick, house: housePick };

export async function onRequestPost({ request, env }: DraftContext): Promise<Response> {
  const ready = readyOf(env);
  if (!ready) {
    return jsonError('Draft is not available', 503);
  }
  if (!sameOrigin(request)) {
    return jsonError('Forbidden', 403);
  }
  const user = await signedIn(env, request);
  if (!user) {
    return jsonError('Please sign in again to continue.', 401);
  }
  const body = await readJsonObject(request, MAX_BODY_BYTES);
  const kind = KINDS[String(body?.kind) as keyof typeof KINDS] as (typeof KINDS)[keyof typeof KINDS] | undefined;
  const found = isRecord(body) && typeof body.event === 'string' ? await readEvent(ready.db, body.event) : null;
  if (!body || !kind || !found) {
    return jsonError('Not a pick', 400);
  }
  const now = Date.now();
  const stored = await step(ready, found, now);
  const { state } = stored.row;
  const at = {
    season: stored.row.season,
    account: user.id,
    slug: state.slug,
    seen: stored.row.sync,
    weekend: weekendOf(state)
  };
  return kind({ ready, stored, at, body, now });
}
