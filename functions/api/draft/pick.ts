/**
 * POST /api/draft/pick: one signed-in pick, priced and recorded by the server.
 *
 * The body names the event and one of:
 * - `{ kind: 'market', market, outcome, stake, version, priced? }`: a pick
 *   at the quote seen at `version`, refused as `moved` if anyone picked or
 *   the house repriced since. A player's first pick opens their market from
 *   the field the poller priced (shared/draft/sync `fieldMarket`), and
 *   `priced` names that field's time, so a pick quoted on an older one is
 *   refused as `moved`;
 * - `{ kind: 'deck', deck, tier, stake, revision }`: a deck pick at the share
 *   the card book `revision` predicted, refused as `moved` on any other book;
 * - `{ kind: 'card', card, stake, exact?, revision }`: a card pick at the
 *   odds it was quoted on, the card book and the sizes they count over
 *   (book `cardRevision`), refused as `moved` on any other;
 * - `{ kind: 'house' }`: the house offer.
 * A pick merges into the account's open pick on the same outcome. With
 * `total: true`, a market, deck or card body's stake is that open pick's new
 * total instead, and 0 cancels it, which names no card book (book `Restake`).
 *
 * The house step runs first, so a pick is checked against the newest state;
 * the write then lands only if nothing changed under it (see lib/draft/db).
 * On a board, a deck, card or house pick goes to its first event and is
 * checked against every event on it (shared/draft/board).
 * Answers `{ wallet, market? }`, or 409 with the `reason` it was refused, and
 * for `moved` the `market` as it stands.
 */

import { readJsonObject } from '../../lib/api/body.js';
import { jsonError, jsonResponse } from '../../lib/api/responses.js';
import { sameOrigin } from '../../lib/auth/env.js';
import {
  aboutOf,
  boardNames,
  type CardPick,
  cardRevision,
  changeCardPick,
  changeDeckPick,
  changeMarketPick,
  deckList,
  type DeckPick,
  type FixedChanged,
  HOUSE_AT_MOST,
  HOUSE_CARD,
  houseOffered,
  type Market,
  mergesSince,
  openCardPick,
  openDeckPick,
  openMarketPick,
  type PickRefusal
} from '../../../shared/draft/book.js';
import { cardList } from '../../../shared/draft/cards.js';
import { carries, type EventState, LIST_TIERS, type ListTier } from '../../../shared/draft/event.js';
import { isRecord } from '../../../shared/data/validate.js';
import {
  changePick,
  claimHouse,
  type Outcome,
  type Placing,
  readEvent,
  readHolding,
  readWallet,
  type Stored,
  walletJson
} from '../../lib/draft/db.js';
import { weekendOf } from '../../../shared/live/draftDay.js';
import { fieldOpening, readBoardBook, type Ready, step } from '../../lib/draft/house.js';
import { type DraftContext, readyOf, signedIn, walletResponse } from '../../lib/draft/request.js';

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

/** What the body asks of the open pick on its outcome: an addition, or with `total` its new total (book `Restake`). */
const restake = (body: Record<string, unknown>) => ({ stake: num(body.stake), total: body.total === true });

/** A cancel is priced on nothing that can move but a market, so it names no card book. */
const cancels = (body: Record<string, unknown>) => body.total === true && body.stake === 0;

/**
 * The market a pick is on: held, or opened by this pick from the field the
 * poller priced. Until a pick moves it, a market is quoted by when it was
 * priced (`priced`), which an opening must name and a held one must match.
 */
async function marketOf({ ready, stored, body }: Asked) {
  const found = stored.markets.find(m => m.id === body.market);
  const opened = found ? null : await fieldOpening(ready, stored, String(body.market));
  const market = found ?? opened ?? undefined;
  const named = body.priced === undefined ? !opened : body.priced === (market?.pricedAt ?? 0);
  return { market, opened: opened ?? undefined, quoted: market?.version !== 0 || named };
}

async function marketPick(asked: Asked): Promise<Response> {
  const { ready, stored, at, body, now } = asked;
  const { state } = stored.row;
  const [wallet, { market, opened, quoted }] = await Promise.all([
    readHolding(ready.db, at, 'market', String(body.market)),
    marketOf(asked)
  ]);
  if (!quoted) {
    return refused('moved', market);
  }
  const order = { outcome: num(body.outcome), version: num(body.version), ...restake(body) };
  const open = market && openMarketPick(wallet, at.slug, market, order.outcome);
  const changed = changeMarketPick({ event: state, now }, market, order, { ...wallet, open });
  if (!changed.ok || !market) {
    return refused(changed.ok ? 'closed' : changed.reason, market);
  }
  const { filled } = changed;
  // A server pick on it: the market no longer counts against the event's openings with no pick.
  const { unpicked: _, ...next } = changed.next;
  const pick = filled && {
    slug: at.slug,
    ...boardNames(state),
    market: market.id,
    about: aboutOf(market),
    ...filled,
    at: now
  };
  const landed = await changePick(ready.db, at, {
    outcome: { kind: 'market', key: market.id, path: '$.outcome', value: order.outcome, since: mergesSince(market) },
    open: open ? { id: open.id, stake: open.charge } : null,
    pick: pick && { body: pick, stake: pick.charge, at: now },
    delta: changed.delta,
    market: { next, quoted: order.version, opened }
  });
  return landed ? answer(ready, at, next) : unlanded(ready, at, market, order.version);
}

/** Why a market pick didn't land: something moved under it, the market, the event, or the wallet from another tab. */
async function unlanded(ready: Ready, at: Placing, quoted: Market, version: number): Promise<Response> {
  const read = await readEvent(ready.db, at.slug);
  const current = read?.markets.find(m => m.id === quoted.id);
  // A first pick the wallet no longer covers leaves its market unopened, on an event that hasn't moved.
  const same = current
    ? current.version === version && current.pricedAt === quoted.pricedAt
    : read?.row.sync === at.seen;
  return refused(same ? 'funds' : 'moved', current);
}

/** Lands a deck or card pick's change; refused as `funds` if the wallet or the open pick moved under it. */
async function landFixed(
  ready: Ready,
  at: Placing,
  { outcome, open }: { outcome: Outcome; open?: { id: number; stake: number } },
  changed: FixedChanged<DeckPick | CardPick>
) {
  if (!changed.ok) {
    return refused(changed.reason);
  }
  const { pick } = changed;
  const landed = await changePick(ready.db, at, {
    outcome,
    open: open ? { id: open.id, stake: open.stake } : null,
    pick: pick && { body: pick, stake: pick.stake, safe: 'safe' in pick && pick.safe === true, at: pick.at },
    delta: changed.delta
  });
  return landed ? answer(ready, at) : refused('funds');
}

async function deckPick({ ready, stored, at, body, now }: Asked): Promise<Response> {
  const { state } = stored.row;
  const tier = LIST_TIERS.find(t => t === body.tier) as ListTier | undefined;
  if (!carries(state) || !tier) {
    return refused('closed');
  }
  const label = String(body.deck);
  const board = await boardFor(ready, state, now);
  const [wallet, { decks, revision }] = await Promise.all([
    readHolding(ready.db, at, 'deck', `${tier}:${label}`),
    boardCards(ready, state)
  ]);
  if (!cancels(body) && (body.revision ?? '') !== revision) {
    return refused('moved');
  }
  const open = openDeckPick(wallet, at.slug, label, tier);
  const deck = decks.find(d => d.label === label);
  const changed = changeDeckPick({ event: state, now, board }, deck, { tier, ...restake(body) }, { ...wallet, open });
  const outcome = { kind: 'deck', key: `${tier}:${label}`, path: '$.tier', value: tier, since: 0 } as const;
  return landFixed(ready, at, { outcome, open }, changed);
}

async function cardPick({ ready, stored, at, body, now }: Asked): Promise<Response> {
  const { state } = stored.row;
  // A board's card picks are its first event's.
  if (!carries(state)) {
    return refused('closed');
  }
  const uid = String(body.card);
  const board = await boardFor(ready, state, now);
  const [wallet, { cards, revision }] = await Promise.all([
    readHolding(ready.db, at, 'card', uid),
    boardCards(ready, state)
  ]);
  if (!cancels(body) && (body.revision ?? '') !== cardRevision(revision, state)) {
    return refused('moved');
  }
  const exact = typeof body.exact === 'number' ? body.exact : undefined;
  const open = openCardPick(wallet, at.slug, uid, exact);
  const card = cards.find(c => c.uid === uid);
  const changed = changeCardPick({ event: state, now, board }, card, { exact, ...restake(body) }, { ...wallet, open });
  const outcome = { kind: 'card', key: uid, path: '$.exact.copies', value: exact ?? null, since: 0 } as const;
  return landFixed(ready, at, { outcome, open }, changed);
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
  return walletResponse(await walletJson(ready.db, at.season, at.account), market);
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
