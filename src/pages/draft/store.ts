/**
 * The Draft prototype's one piece of state: a Book, kept in this browser so a
 * reload carries on where it left off. Restarting deals a fresh event.
 * @module src/pages/draft/store
 */

import { createSignal, onCleanup } from 'solid-js';
import {
  advance,
  type Book,
  type CardPlaceResult,
  claimHouse,
  DECK_ID,
  newBook,
  place,
  placeCard,
  type PlaceResult
} from './book';

/** Bump when the saved shape changes; an older save is dropped and a fresh event dealt. */
const KEY = 'draft-prototype-v6';
const PHASES = new Set(['pre', 'paired', 'playing', 'between', 'overnight', 'done']);
const KINDS = new Set(['deck', 'player', 'day2', 'match']);

function hasWallet(book: Partial<Book>): boolean {
  return typeof book.balance === 'number' && Number.isFinite(book.balance) && typeof book.house?.claimed === 'boolean';
}

function hasEvent(book: Partial<Book>): boolean {
  const { event } = book;
  return (
    PHASES.has(event?.phase ?? '') &&
    typeof event?.seed === 'number' &&
    Array.isArray(event.swiss) &&
    Array.isArray(event.cut) &&
    Array.isArray(book.picks) &&
    Array.isArray(book.cardPicks)
  );
}

function hasMarkets(book: Partial<Book>): boolean {
  const markets = book.markets ?? [];
  return (
    markets.some(m => m?.id === DECK_ID) && markets.every(m => KINDS.has(m?.kind) && typeof m?.subject === 'number')
  );
}

function isBook(value: unknown): value is Book {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const book = value as Partial<Book>;
  return hasWallet(book) && hasEvent(book) && hasMarkets(book);
}

export interface Saved {
  /** Bumped on every write, so another tab's newer state is never overwritten by a stale one. */
  rev: number;
  book: Book;
}

function load(): Saved | null {
  try {
    const raw = localStorage.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== 'object' || !('rev' in parsed) || !('book' in parsed)) {
      return null;
    }
    const { rev, book } = parsed as { rev: unknown; book: unknown };
    return typeof rev === 'number' && isBook(book) ? { rev, book } : null;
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

/** True when this browser keeps a save at all; without one the prototype runs in memory for the visit. */
function storageWorks(): boolean {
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
 * its write. `change` returns the next book (or the same one for no change)
 * and anything the caller should get back, such as a pick's receipt.
 */
export function applyLatest<T>(
  local: Saved,
  saved: Saved | null,
  change: (book: Book) => { book: Book; result: T }
): { state: Saved; result: T; write: boolean } {
  // Only a newer save wins; an older one (this tab's last write failed) must not undo what it holds in memory.
  const base = saved && saved.rev > local.rev ? saved : local;
  const { book, result } = change(base.book);
  const write = book !== base.book;
  return { state: write ? { rev: base.rev + 1, book } : base, result, write };
}

/** Where an event stands: the step the replay button shows is only taken if it's still there. */
function stamp(book: Book): string {
  return `${book.event.seed}:${book.event.phase}:${book.event.swiss.length}:${book.event.cut.length}`;
}

/** One replay step, taken only from the state it was asked for, so a second queued press can't skip a window. */
export function stepFrom(at: string) {
  return (book: Book): Book => (stamp(book) === at ? advance(book) : book);
}

/** Runs `fn` while holding the draft's cross-tab lock, where the browser has one. */
function exclusive<T>(fn: () => T): Promise<T> {
  const { locks } = navigator as Navigator & { locks?: LockManager };
  return locks ? locks.request(KEY, () => fn()) : Promise.resolve(fn());
}

const UNSAVED: PlaceResult = { ok: false, reason: 'unsaved' };
const CARD_UNSAVED: CardPlaceResult = { ok: false, reason: 'unsaved' };

export function createDraftStore() {
  const persisted = storageWorks();
  const initial = persisted ? load() : null;
  let state: Saved = initial ?? { rev: 0, book: newBook(Date.now() % 100000) };
  if (!initial && persisted) {
    // Saved straight away, so a second tab opened now deals into the same event.
    save(state);
  }
  const [book, setBook] = createSignal<Book>(state.book);
  const show = (next: Saved) => {
    state = next;
    setBook(next.book);
  };
  /**
   * Applies a change to the newest state and saves it, all under the lock. If the save fails in a
   * browser that does keep saves, nothing changes on screen and `failed` comes back instead, so a
   * receipt is never shown for something another tab could later overwrite.
   */
  const run = <T>(change: (current: Book) => { book: Book; result: T }, failed: T): Promise<T> =>
    exclusive(() => {
      const applied = applyLatest(state, persisted ? load() : null, change);
      if (applied.write && persisted && !save(applied.state)) {
        return failed;
      }
      show(applied.state);
      return applied.result;
    });
  const commit = (next: (current: Book) => Book) => run(b => ({ book: next(b), result: undefined }), undefined);
  const onStorage = (e: StorageEvent) => {
    const saved = e.key === KEY ? load() : null;
    if (saved && saved.rev > state.rev) {
      show(saved);
    }
  };
  window.addEventListener('storage', onStorage);
  onCleanup(() => window.removeEventListener('storage', onStorage));
  return {
    book,
    step: () => commit(stepFrom(stamp(book()))),
    /** The next event, carrying the season's balance in. Only once this one is over. */
    nextEvent: () => commit(b => (b.event.phase === 'done' ? newBook(Date.now() % 100000, b.balance) : b)),
    startOver: () => void commit(() => newBook(Date.now() % 100000)),
    /** True when the offer was taken; false if another tab or a closing window got there first. */
    claimHouse: () =>
      run(b => {
        const next = claimHouse(b);
        return { book: next, result: next !== b };
      }, false),
    /** The receipt comes from the same locked change that records the pick, so it can't disagree with the save. */
    place: (order: Parameters<typeof place>[1]): Promise<PlaceResult> =>
      run(b => {
        const result = place(b, order);
        return { book: result.ok ? result.book : b, result };
      }, UNSAVED),
    placeCard: (order: Parameters<typeof placeCard>[1]): Promise<CardPlaceResult> =>
      run(b => {
        const result = placeCard(b, order);
        return { book: result.ok ? result.book : b, result };
      }, CARD_UNSAVED)
  };
}

export type DraftStore = ReturnType<typeof createDraftStore>;
