import assert from 'node:assert/strict';
import test from 'node:test';

import { newWallet, openMarket, type Wallet } from '../../shared/draft/book.ts';
import { applyLatest, forSeason, localPick, type PlaceResult, type Saved } from '../../src/pages/draft/local.ts';
import { eventState } from '../__utils__/draft/state.ts';

/** Between rounds 1 and 2, when player picks are open. */
const EVENT = eventState({ round: 1, complete: true, field: 2698 });
const PLAYER = openMarket('cut', 'cut:a|DE', [0.2, 0.8], { names: ['A'], keys: ['a|DE'] });
const order = (stake: number) => ({ market: PLAYER.id, outcome: 0, stake, version: 0 });
const pickFor = (stake: number) => (wallet: Wallet) => localPick(wallet, { event: EVENT }, PLAYER, order(stake));
const saved = (rev: number, wallet: Wallet = newWallet('2027')): Saved => ({ rev, wallet });

test('with no other tab writing, a pick is recorded and its receipt comes from the same change', () => {
  const applied = applyLatest<PlaceResult>(saved(1), saved(1), pickFor(100));
  assert.ok(applied.result.ok);
  assert.equal(applied.write, true);
  assert.equal(applied.state.rev, 2);
  assert.deepEqual(applied.state.wallet.picks, [applied.result.pick]);
  assert.equal(applied.state.wallet.balance, 1000 - applied.result.pick.charge);
  // A local pick prices like a signed-in one, but moves nothing: the market keeps its version.
  assert.equal(PLAYER.version, 0);
});

test('ten small local picks pay no more than one pick of their total', () => {
  let wallet = newWallet('2027');
  for (let i = 0; i < 10; i++) {
    ({ wallet } = pickFor(50)(wallet));
  }
  const one = pickFor(500)(newWallet('2027')).wallet;
  const paid = (w: Wallet) => w.picks.reduce((sum, p) => sum + p.payout, 0);
  assert.equal(wallet.picks.length, 10);
  assert.ok(paid(wallet) <= paid(one), `${paid(wallet)} > ${paid(one)}`);
});

test("another tab's newer save wins: a pick that would overspend it is refused, and nothing is written", () => {
  const spent = saved(2, { ...newWallet('2027'), balance: 50 });
  const applied = applyLatest<PlaceResult>(saved(1), spent, pickFor(100));
  assert.deepEqual(applied.result, { ok: false, reason: 'funds' });
  assert.equal(applied.write, false);
  assert.equal(applied.state, spent);
});

test("two tabs picking: the second builds on the first's pick rather than replacing it", () => {
  const first = applyLatest<PlaceResult>(saved(1), saved(1), pickFor(100)).state;
  const second = applyLatest<PlaceResult>(saved(1), first, pickFor(100));
  assert.ok(second.result.ok);
  assert.equal(second.state.wallet.picks.length, 2);
  assert.deepEqual(
    second.state.wallet.picks.map(p => p.id),
    [1, 2]
  );
});

test('an older save never undoes what this tab holds (its last write failed)', () => {
  const mine = applyLatest<PlaceResult>(saved(4), saved(4), pickFor(100)).state;
  const applied = applyLatest<PlaceResult>(mine, saved(3), pickFor(100));
  assert.equal(applied.state.wallet.picks.length, 2);
  assert.equal(applied.state.rev, mine.rev + 1);
});

test('a new season starts fresh, and the same season carries on', () => {
  const last = applyLatest<PlaceResult>(saved(2, newWallet('2026')), null, pickFor(100)).state;
  assert.deepEqual(forSeason(last, '2027').wallet, newWallet('2027'));
  assert.equal(forSeason(last, '2026'), last);
});
