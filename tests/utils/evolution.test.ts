import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { mockFetch, restoreFetch } from '../__utils__/test-helpers';
import { fetchEvolutionMap } from '../../src/lib/data/evolution.ts';

afterEach(restoreFetch);

test('a lost connection gives an empty evolution map at once, and the next ask reads the file', async () => {
  const requested: string[] = [];
  let online = false;
  mockFetch({
    predicate: () => true,
    handler: (input: RequestInfo) => {
      requested.push(String(input));
      if (!online) {
        throw new TypeError('Failed to fetch');
      }
      return { status: 200, body: { 'MEG::114': 'charizard' } };
    }
  });
  assert.equal((await fetchEvolutionMap()).size, 0);
  assert.equal(requested.length, 1, 'asked once, without waiting to ask again');

  online = true;
  assert.deepEqual([...(await fetchEvolutionMap())], [['MEG::114', 'charizard']]);
  assert.match(requested[1], /evolves-from\.json$/);
});
