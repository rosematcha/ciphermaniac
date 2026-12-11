import test from 'node:test';
import assert from 'node:assert/strict';

import { shareTrend } from '../../src/pages/archetypePage/shareTrend.ts';

test('a share that moved 0.2 points or less reads as steady', () => {
  assert.equal(shareTrend([4.7, 4.9])?.dir, 'steady');
  assert.equal(shareTrend([4.7, 4.5])?.dir, 'steady');
  assert.equal(shareTrend([4.7, 5.0])?.dir, 'up');
  assert.deepEqual(shareTrend([14.1, 12.8]), { dir: 'down', arrow: '↓', tip: 'Down from 14.1% to 12.8% over 30 days' });
  assert.equal(shareTrend([5.5]), null);
});
