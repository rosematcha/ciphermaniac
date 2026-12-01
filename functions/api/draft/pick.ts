/**
 * POST /api/draft/pick: one signed-in pick, priced and recorded by the server.
 *
 * The body names the event and one of:
 * - `{ kind: 'market', market, outcome, stake, version }`: a pick at the quote
 *   seen at `version`, refused as `moved` if anyone picked or the house
 *   repriced since;
 * - `{ kind: 'card', card, stake, exact? }`: a card pick at the posted odds;
 * - `{ kind: 'house' }`: the house offer.
 *
 * The house step runs first, so a pick is checked against the newest state;
 * the write then lands only if nothing changed under it (see lib/draft/db).
 * Answers `{ wallet, market? }`, or 409 with the `reason` it was refused.
 */

import { readJsonObject } from '../../lib/api/body.js';
import { jsonError, jsonResponse, PRIVATE } from '../../lib/api/responses.js';
import { sameOrigin } from '../../lib/auth/env.js';
import {
  aboutOf,
  DECK_ID,
  HOUSE_AT_MOST,
  HOUSE_CARD,
  houseOffered,
  type PickRefusal,
  quoteCard,
  quotePick
} from '../../../shared/draft/book.js';
import { cardList } from '../../../shared/draft/cards.js';
import { draftCardsKey, readCardBook } from '../../../shared/draft/files.js';
import { isRecord } from '../../../shared/data/validate.js';
import {
  claimHouse,
  placeCardPick,
  placeMarketPick,
  type Placing,
  readEvent,
  readWallet,
  type Stored
} from '../../lib/draft/db.js';
import { readJson, type Ready, step } from '../../lib/draft/house.js';
import { type DraftContext, readyOf, signedIn } from '../../lib/draft/request.js';

const MAX_BODY_BYTES = 1024;

const refused = (reason: PickRefusal) =>
  jsonResponse({ error: 'Pick refused', reason }, { status: 409, cacheControl: 'no-store', cors: false });

const num = (value: unknown): number => (typeof value === 'number' ? value : NaN);

interface Asked {
  ready: Ready;
  stored: Stored;
  at: Placing;
  body: Record<string, unknown>;
  now: number;
}

async function marketPick({ ready, stored, at, body, now }: Asked): Promise<Response> {
  const wallet = await readWallet(ready.db, at.season, at.account);
  const market = stored.markets.find(m => m.id === body.market);
  const order = { outcome: num(body.outcome), stake: num(body.stake), version: num(body.version) };
  const quoted = quotePick({ event: stored.row.state, now }, market, order, wallet.balance);
  if (!quoted.ok || !market) {
    return refused(quoted.ok ? 'closed' : quoted.reason);
  }
  const pick = { slug: at.slug, market: market.id, about: aboutOf(market), ...quoted.filled, at: now };
  if ((await placeMarketPick(ready.db, at, { pick, next: quoted.next, quoted: order.version })) === null) {
    // Something moved under it: the market, the event, or the wallet from another tab.
    const now2 = await readEvent(ready.db, at.slug);
    const moved = now2?.markets.find(m => m.id === market.id)?.version !== order.version;
    return refused(moved ? 'moved' : 'funds');
  }
  return answer(ready, at, quoted.next);
}

async function cardPick({ ready, stored, at, body, now }: Asked): Promise<Response> {
  const [wallet, book] = await Promise.all([
    readWallet(ready.db, at.season, at.account),
    readJson(ready.bucket, draftCardsKey(at.slug))
  ]);
  const cards = cardList(readCardBook(book) ?? { decks: [], shares: [], cards: [] });
  const exact = typeof body.exact === 'number' ? body.exact : undefined;
  const quoted = quoteCard(
    { event: stored.row.state, now },
    cards.find(c => c.uid === body.card),
    { stake: num(body.stake), exact },
    wallet
  );
  if (!quoted.ok) {
    return refused(quoted.reason);
  }
  return (await placeCardPick(ready.db, at, quoted.pick)) === null ? refused('funds') : answer(ready, at);
}

async function housePick({ ready, stored, at, now }: Asked): Promise<Response> {
  const [wallet, book] = await Promise.all([
    readWallet(ready.db, at.season, at.account),
    readJson(ready.bucket, draftCardsKey(at.slug))
  ]);
  const card = cardList(readCardBook(book) ?? { decks: [], shares: [], cards: [] }).find(c => c.name === HOUSE_CARD);
  const deck = stored.markets.find(m => m.id === DECK_ID);
  if (!card || !houseOffered(wallet, stored.row.state, deck, now)) {
    return refused('closed');
  }
  const taken = await claimHouse(ready.db, at, { slug: at.slug, card: card.uid }, HOUSE_AT_MOST);
  return taken === null ? refused('closed') : answer(ready, at);
}

async function answer(ready: Ready, at: Placing, market?: unknown): Promise<Response> {
  return jsonResponse({ wallet: await readWallet(ready.db, at.season, at.account), market }, PRIVATE);
}

const KINDS = { market: marketPick, card: cardPick, house: housePick };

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
  const at = { season: stored.row.season, account: user.id, slug: stored.row.state.slug, seen: stored.row.sync };
  return kind({ ready, stored, at, body, now });
}
