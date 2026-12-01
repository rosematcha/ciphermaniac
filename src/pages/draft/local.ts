/**
 * A local season: the wallet kept in this browser, for play without an
 * account. It never reaches the leaderboard, and a new season, or signing in,
 * starts fresh. Every change runs under a cross-tab lock against the newest
 * save, so two tabs can't spend the same points.
 * @module src/pages/draft/local
 */

import {
  aboutOf,
  type CardPick,
  houseOffered,
  type Market,
  newWallet,
  type Pick,
  type PickRefusal,
  quoteCard,
  quotePick,
  type Wallet
} from '../../../shared/draft/book';
import type { CardInfo } from '../../../shared/draft/cards';
import type { EventState } from '../../../shared/draft/event';
import { isRecord } from '../../../shared/data/validate';

/** Bump when the saved shape changes; an older save is dropped. */
export const KEY = 'draft-season-v1';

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
    Array.isArray(value.cardPicks) &&
    Array.isArray(value.house)
  );
}

export function load(): Saved | null {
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
 * something another tab could later overwrite.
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
    run: <T>(change: (wallet: Wallet) => { wallet: Wallet; result: T }, failed: T): Promise<T> =>
      exclusive(() => {
        const applied = applyLatest(state, persisted ? load() : null, change);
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

export type PlaceResult = { ok: true; pick: Pick } | { ok: false; reason: PickRefusal };
export type CardPlaceResult = { ok: true; pick: CardPick } | { ok: false; reason: Exclude<PickRefusal, 'moved'> };

const nextId = (items: readonly { id: number }[]) => Math.max(0, ...items.map(item => item.id)) + 1;

export type Order = { market: string; outcome: number; stake: number; version: number };
export type CardOrder = { card: string; stake: number; exact?: number };
type Change<T> = { wallet: Wallet; result: T };

/** A local market pick: priced like a signed-in one, without moving the market. */
export function localPick(w: Wallet, event: EventState, market: Market | undefined, order: Order): Change<PlaceResult> {
  const at = Date.now();
  const quoted = quotePick({ event, now: at }, market, order, w.balance);
  if (!quoted.ok || !market) {
    return { wallet: w, result: { ok: false, reason: quoted.ok ? 'closed' : quoted.reason } };
  }
  const pick: Pick = {
    id: nextId(w.picks),
    slug: event.slug,
    market: market.id,
    about: aboutOf(market),
    ...quoted.filled,
    at
  };
  return { wallet: { ...w, balance: w.balance - pick.charge, picks: [...w.picks, pick] }, result: { ok: true, pick } };
}

export function localCard(
  w: Wallet,
  event: EventState,
  card: CardInfo | undefined,
  order: CardOrder
): Change<CardPlaceResult> {
  const quoted = quoteCard({ event, now: Date.now() }, card, order, w);
  if (!quoted.ok) {
    return { wallet: w, result: quoted };
  }
  const pick: CardPick = { ...quoted.pick, id: nextId(w.cardPicks) };
  return {
    wallet: { ...w, balance: w.balance - pick.stake, cardPicks: [...w.cardPicks, pick] },
    result: { ok: true, pick }
  };
}

export function localHouse(w: Wallet, event: EventState, deck: Market | undefined, card: CardInfo): Change<boolean> {
  if (!houseOffered(w, event, deck, Date.now())) {
    return { wallet: w, result: false };
  }
  return { wallet: { ...w, house: [...w.house, { slug: event.slug, card: card.uid }] }, result: true };
}
