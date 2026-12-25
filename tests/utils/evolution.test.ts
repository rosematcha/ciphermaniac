import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { mockFetch, restoreFetch } from '../__utils__/test-helpers';
import { dataClient } from '../../src/lib/data/client.ts';
import { fetchEvolutionMap } from '../../src/lib/data/evolution.ts';

afterEach(() => {
  restoreFetch();
  dataClient.clearCache();
});

function serve(status: number, body: unknown): string[] {
  const requested: string[] = [];
  mockFetch({
    predicate: () => true,
    handler: (input: RequestInfo) => {
      requested.push(String(input));
      return { status, body };
    }
  });
  return requested;
}

test('the evolution map reads the small published file', async () => {
  const requested = serve(200, { 'MEG::114': 'charizard' });
  assert.deepEqual([...(await fetchEvolutionMap())], [['MEG::114', 'charizard']]);
  assert.match(requested.join(), /evolves-from\.json$/);
});

test('the evolution map is empty when the file is missing', async () => {
  const requested = serve(404, null);
  assert.equal((await fetchEvolutionMap()).size, 0);
  assert.doesNotMatch(requested.join(), /card-types/);
});
