import assert from 'node:assert/strict';
import { test } from 'node:test';
import { prefixWithinEdits } from '../../src/utils/editDistance';

/** Plain optimal-string-alignment distance, for checking the bounded version. */
function reference(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0))
  );
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[a.length][b.length];
}

test('a prefix match accepts some start of the longer word', () => {
  assert.equal(prefixWithinEdits('dragpu', 'dragapult', 1), true);
  assert.equal(prefixWithinEdits('dragaplut', 'dragapult', 1), true);
  assert.equal(prefixWithinEdits('fezandipity', 'fezandipiti', 1), true);
  assert.equal(prefixWithinEdits('bosses', 'bosssorders', 1), true);
  assert.equal(prefixWithinEdits('gardevoir', 'garde', 2), false);
  assert.equal(prefixWithinEdits('zoroark', 'dragapult', 2), false);
});

test('a prefix match agrees with checking every start by brute force', () => {
  const words = ['iono', 'ion', 'oino', 'arven', 'raven', 'boss', 'bosses', 'pidgeot', 'pidgeotto', 'ab', 'ba', ''];
  for (const a of words) {
    for (const b of words) {
      for (let limit = 0; limit <= 2; limit++) {
        const brute = Array.from({ length: b.length + 1 }, (_, n) => reference(a, b.slice(0, n))).some(d => d <= limit);
        assert.equal(prefixWithinEdits(a, b, limit), brute, `${a} -> ${b} within ${limit}`);
      }
    }
  }
});
