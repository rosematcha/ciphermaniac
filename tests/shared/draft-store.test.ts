import assert from 'node:assert/strict';
import test from 'node:test';

import { advance, type Book, DECK_ID, newBook, place, type PlaceResult } from '../../src/pages/draft/book.ts';
import { applyLatest, type Saved, stepFrom } from '../../src/pages/draft/store.ts';

const pick = (version: number) => (book: Book) => {
  const result: PlaceResult = place(book, { market: DECK_ID, outcome: 0, stake: 100, version });
  return { book: result.ok ? result.book : book, result };
};

function steps(book: Book, n: number): Book {
  let next = book;
  for (let i = 0; i < n; i += 1) {
    next = advance(next);
  }
  return next;
}

test('with no other tab writing, a pick is recorded and its receipt comes from the same change', () => {
  const local: Saved = { rev: 1, book: newBook(7) };
  const applied = applyLatest(local, local, pick(0));
  assert.equal(applied.write, true);
  assert.equal(applied.state.rev, 2);
  assert.ok(applied.result.ok);
  assert.equal(applied.state.book.picks.length, 1);
});

test('a step another tab saved first wins: the pick is refused against the newer event, and nothing is written', () => {
  const start = newBook(7);
  const local: Saved = { rev: 1, book: start };
  // The other tab played through round 3, which closes deck picks.
  const saved: Saved = { rev: 2, book: steps(start, 9) };
  const applied = applyLatest(local, saved, pick(0));
  assert.equal(applied.result.ok, false);
  assert.equal(applied.write, false);
  assert.equal(applied.state, saved);
});

test('two tabs picking the same market: the second sees the first and gets a re-quote, not a lost receipt', () => {
  const start = newBook(7);
  const tabA: Saved = { rev: 1, book: start };
  const first = applyLatest(tabA, tabA, pick(0));
  assert.ok(first.result.ok);
  // Tab B still holds rev 1 and its quote was priced at version 0.
  const tabB: Saved = { rev: 1, book: start };
  const second = applyLatest(tabB, first.state, pick(0));
  assert.equal(!second.result.ok && second.result.reason, 'moved');
  assert.equal(second.write, false);
  assert.equal(second.state.book.picks.length, 1);
});

test('an older save never undoes what this tab holds (its last write failed)', () => {
  const ahead: Saved = { rev: 3, book: newBook(7) };
  const older: Saved = { rev: 2, book: newBook(8) };
  const applied = applyLatest(ahead, older, b => ({ book: b, result: b.event.seed }));
  assert.equal(applied.result, 7);
  assert.equal(applied.state, ahead);
});

test('a replay press only steps from the state it was shown in, so a second queued press is a no-op', () => {
  const start = newBook(7);
  const at = `${start.event.seed}:${start.event.phase}:0:0`;
  const once = stepFrom(at)(start);
  assert.equal(once.event.phase, 'paired');
  assert.equal(stepFrom(at)(once), once);
});
