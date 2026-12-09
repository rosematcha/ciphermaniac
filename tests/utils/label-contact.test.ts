import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CONTACT_STORAGE_KEY,
  contactDetails,
  emptyContact,
  hasContact,
  loadContact,
  saveContact
} from '../../src/lib/labelmaker/contact.ts';

function memoryStorage(seed: Record<string, string> = {}): Storage {
  const map = new Map(Object.entries(seed));
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => map.get(k) ?? null,
    key: (i: number) => [...map.keys()][i] ?? null,
    removeItem: (k: string) => map.delete(k) as unknown as void,
    setItem: (k: string, v: string) => void map.set(k, v)
  };
}

test('a contact counts only once something other than whitespace is filled in', () => {
  assert.strictEqual(hasContact(emptyContact), false);
  assert.strictEqual(hasContact({ ...emptyContact, phone: '   ' }), false);
  assert.strictEqual(hasContact({ ...emptyContact, discord: 'deckbox' }), true);
});

test('detail lines drop blanks and name the Discord handle', () => {
  assert.deepStrictEqual(contactDetails({ name: 'Sam', phone: ' 555 0100 ', email: '', discord: 'deckbox' }), [
    '555 0100',
    'Discord: deckbox'
  ]);
});

test('contact round-trips through storage, and a corrupt entry loads empty', () => {
  const storage = memoryStorage();
  const contact = { name: 'Sam', phone: '555 0100', email: 'sam@example.com', discord: 'deckbox' };
  saveContact(storage, contact);
  assert.deepStrictEqual(loadContact(storage), contact);
  assert.deepStrictEqual(loadContact(memoryStorage({ [CONTACT_STORAGE_KEY]: '{oops' })), emptyContact);
  assert.deepStrictEqual(loadContact(memoryStorage({ [CONTACT_STORAGE_KEY]: '{"name":7}' })), emptyContact);
});
