/**
 * A local season: the wallet kept in this browser, for play without an
 * account. It never reaches the leaderboard, and a new season, or signing in,
 * starts fresh. Every change runs under a cross-tab lock against the newest
 * save, so two tabs can't spend the same points.
 * @module src/pages/draft/local
 */

import {
  aboutOf,
  boardNames,
  type CardPick,
  changeCardPick,
  changeDeckPick,
  changeMarketPick,
  type DeckInfo,
  type DeckPick,
  houseOffered,
  type Market,
  newWallet,
  openCardPick,
  openDeckPick,
  openMarketPick,
  type Pick,
  type PickRefusal,
  type Restake,
  type Wallet,
  withFills
} from '../../../shared/draft/book';
import type { CardInfo } from '../../../shared/draft/cards';
import type { EventState, ListTier } from '../../../shared/draft/event';
import { isRecord } from '../../../shared/data/validate';

/** Bump when the saved shape changes; an older save is dropped. */
export const KEY = 'draft-season-v2';

export interface Saved {
  /** Bumped on every write, so another tab's newer state is never overwritten by a stale one. */
  rev: number;
  wallet: Wallet;
}

function isWallet(value: unknown): value is Wallet {
  return (
    isRecord(value) &&
    typeof value.season === 'string' &&
    typeof value.balance === 'number' &&
    Number.isFinite(value.balance) &&
    Array.isArray(value.picks) &&
    Array.isArray(value.deckPicks) &&
    Array.isArray(value.cardPicks) &&
    Array.isArray(value.house)
  );
}

function load(): Saved | null {
  try {
    const raw = localStorage.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    return isRecord(parsed) && typeof parsed.rev === 'number' && isWallet(parsed.wallet)
      ? { rev: parsed.rev, wallet: parsed.wallet }
      : null;
  } catch {
    return null;
  }
}

/** Whether a write landed. */
function save(saved: Saved): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(saved));
    return true;
  } catch {
    return false;
  }
}

/** True when this browser keeps a save at all; without one the season runs in memory for the visit. */
export function storageWorks(): boolean {
  try {
    localStorage.setItem(`${KEY}-probe`, '1');
    localStorage.removeItem(`${KEY}-probe`);
    return true;
  } catch {
    return false;
  }
}

/**
 * One change, applied to whichever state is newest: this tab's, or a save
 * another tab wrote since. Pure, so the cross-tab cases can be tested; the
 * store runs it inside a lock so no other tab writes between its read and
 * its write. `change` returns the next wallet (or the same one for no change)
 * and anything the caller should get back, such as a pick's receipt.
 */
export function applyLatest<T>(
  local: Saved,
  saved: Saved | null,
  change: (wallet: Wallet) => { wallet: Wallet; result: T }
): { state: Saved; result: T; write: boolean } {
  // Only a newer save wins; an older one (this tab's last write failed) must not undo what it holds in memory.
  const base = saved && saved.rev > local.rev ? saved : local;
  const { wallet, result } = change(base.wallet);
  const write = wallet !== base.wallet;
  return { state: write ? { rev: base.rev + 1, wallet } : base, result, write };
}

/** The season's wallet as saved, or a fresh one when the save is from another season. */
export function forSeason(saved: Saved | null, season: string): Saved {
  return saved && saved.wallet.season === season ? saved : { rev: (saved?.rev ?? 0) + 1, wallet: newWallet(season) };
}

/** Runs `fn` while holding the draft's cross-tab lock, where the browser has one. */
function exclusive<T>(fn: () => T): Promise<T> {
  const { locks } = navigator as Navigator & { locks?: LockManager };
  return locks ? locks.request(KEY, () => fn()) : Promise.resolve(fn());
}

/**
 * The local season's store. `run` applies a change to the newest state and
 * saves it under the lock; if the save fails in a browser that keeps saves,
 * nothing changes and `failed` comes back, so a receipt is never shown for
 * something another tab could later overwrite. A tab still on an older season
 * once another has saved the next one writes nothing, and fails the same way.
 */
export function localSeason(season: string, show: (wallet: Wallet) => void) {
  const persisted = storageWorks();
  let state = forSeason(persisted ? load() : null, season);
  if (persisted) {
    save(state);
  }
  show(state.wallet);
  const onStorage = (e: StorageEvent) => {
    const saved = e.key === KEY ? load() : null;
    if (saved && saved.rev > state.rev && saved.wallet.season === season) {
      state = saved;
      show(saved.wallet);
    }
  };
  window.addEventListener('storage', onStorage);
  return {
    season,
    run: <T>(change: (wallet: Wallet) => { wallet: Wallet; result: T }, failed: T): Promise<T> =>
      exclusive(() => {
        const saved = persisted ? load() : null;
        if (saved && saved.wallet.season !== season) {
          return failed;
        }
        const applied = applyLatest(state, saved, change);
        if (applied.write && persisted && !save(applied.state)) {
          return failed;
        }
        ({ state } = applied);
        show(state.wallet);
        return applied.result;
      }),
    stop: () => window.removeEventListener('storage', onStorage)
  };
}

/** A pick placed, merged or changed; null once cancelled. */
export type PlaceResult = { ok: true; pick: Pick | null } | { ok: false; reason: PickRefusal };
export type DeckPlaceResult = { ok: true; pick: DeckPick | null } | { ok: false; reason: PickRefusal };
export type CardPlaceResult = { ok: true; pick: CardPick | null } | { ok: false; reason: PickRefusal };

const nextId = (items: readonly { id: number }[]) => Math.max(0, ...items.map(item => item.id)) + 1;

/** A pick's stake, added to the open pick on its outcome or, with `total`, its new total (book `Restake`). */
/** A market pick, at the version it was quoted on, and until a pick moves the market, when it was priced (`priced`). */
export type Order = { market: string; outcome: number; version: number; priced?: number } & Restake;
export type DeckOrder = { deck: string; tier: ListTier } & Restake;
export type CardOrder = { card: string; exact?: number } & Restake;
type Change<T> = { wallet: Wallet; result: T };
/** The event a pick is on, and on a board its followed events. */
export type On = { event: EventState; board?: readonly EventState[] };

/** A changed pick's id: the open pick's it replaces, or the next free one. */
const idFor = (picks: readonly { id: number }[], open: { id: number } | undefined) => open?.id ?? nextId(picks);

/** The picks with the open one replaced by `pick` in its place, a new one last, or the open one gone. */
function replaced<P extends { id: number }>(picks: readonly P[], open: P | undefined, pick: P | null): P[] {
  if (!pick) {
    return picks.filter(p => p !== open);
  }
  return open ? picks.map(p => (p === open ? pick : p)) : [...picks, pick];
}

/** A local market pick: priced like a signed-in one after the player's own picks on it, without moving the market. */
export function localPick(w: Wallet, on: On, market: Market | undefined, order: Order): Change<PlaceResult> {
  const at = Date.now();
  const { event } = on;
  const open = market && openMarketPick(w, event.slug, market, order.outcome);
  // A local pick moves no shared price, so it has no room to fit (book `moveRoom`); it does move its own.
  const priced = market && withFills(market, w.picks, event.slug);
  const changed = changeMarketPick({ ...on, now: at }, priced, order, { balance: w.balance, picks: null, open });
  if (!changed.ok || !market) {
    return { wallet: w, result: { ok: false, reason: changed.ok ? 'closed' : changed.reason } };
  }
  const { filled } = changed;
  const about = { slug: event.slug, ...boardNames(event), market: market.id, about: aboutOf(market) };
  const pick = filled && { ...about, ...filled, at, id: idFor(w.picks, open) };
  return {
    wallet: { ...w, balance: w.balance - changed.delta, picks: replaced(w.picks, open, pick) },
    result: { ok: true, pick }
  };
}

export function localDeck(w: Wallet, on: On, deck: DeckInfo | undefined, order: DeckOrder): Change<DeckPlaceResult> {
  const open = openDeckPick(w, on.event.slug, order.deck, order.tier);
  const changed = changeDeckPick({ ...on, now: Date.now() }, deck, order, { balance: w.balance, open });
  if (!changed.ok) {
    return { wallet: w, result: changed };
  }
  const pick = changed.pick && { ...changed.pick, id: idFor(w.deckPicks, open) };
  return {
    wallet: { ...w, balance: w.balance - changed.delta, deckPicks: replaced(w.deckPicks, open, pick) },
    result: { ok: true, pick }
  };
}

export function localCard(w: Wallet, on: On, card: CardInfo | undefined, order: CardOrder): Change<CardPlaceResult> {
  const open = openCardPick(w, on.event.slug, order.card, order.exact);
  const changed = changeCardPick({ ...on, now: Date.now() }, card, order, { balance: w.balance, open });
  if (!changed.ok) {
    return { wallet: w, result: changed };
  }
  const pick = changed.pick && { ...changed.pick, id: idFor(w.cardPicks, open) };
  return {
    wallet: { ...w, balance: w.balance - changed.delta, cardPicks: replaced(w.cardPicks, open, pick) },
    result: { ok: true, pick }
  };
}

/** The house offer at the board's first event, `board` its followed events, that event first. */
export function localHouse(w: Wallet, board: readonly EventState[], card: CardInfo): Change<boolean> {
  if (!houseOffered(w, board)) {
    return { wallet: w, result: false };
  }
  return { wallet: { ...w, house: [...w.house, { slug: board[0].slug, card: card.uid }] }, result: true };
}
