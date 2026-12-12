import test from 'node:test';
import assert from 'node:assert/strict';

import { buildCanonicalCardId } from '../../shared/deckCardId.ts';

const db = { synonyms: { 'Dragapult ex::PRE::073': 'Dragapult ex::TWM::130' }, canonicals: {} };

test('buildCanonicalCardId keys every print of a card by its global canonical', () => {
  assert.equal(buildCanonicalCardId({ name: 'Dragapult ex', set: 'PRE', number: 73 }, db), 'TWM~130');
  assert.equal(buildCanonicalCardId({ name: 'Dragapult ex', set: 'TWM', number: '130' }, db), 'TWM~130');
  assert.equal(buildCanonicalCardId({ name: 'Dragapult ex', set: 'PRE', number: 73 }, null), 'PRE~073');
  assert.equal(buildCanonicalCardId({ name: 'Dragapult ex', set: null, number: 73 }, db), null);
});
