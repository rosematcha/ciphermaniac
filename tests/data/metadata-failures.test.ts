import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadCardTypesDatabase } from '../../shared/data/cardTypesDatabase';

test('the card types loader returns a safe fallback for Error and non-Error failures', async () => {
  for (const failure of [new Error('offline'), 'unavailable']) {
    const bucket = {
      get: async () => {
        throw failure;
      }
    };
    assert.deepEqual(await loadCardTypesDatabase({ REPORTS: bucket }), {});
  }
});
