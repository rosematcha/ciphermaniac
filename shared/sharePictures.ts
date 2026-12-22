/**
 * The pictures link previews show for a card or a deck, as the producer
 * (.github/scripts/run-share-pictures.ts) files them and the page Functions find them.
 *
 * Each page has an id (`cards/MEG_114`, `decks/n's_zoroark`) and the index gives the version of its
 * current picture. A redrawn picture is a new version, so a new address no preview has cached.
 * @module shared/sharePictures
 */

import { canonicalizeVariant } from './data/cardIdentity.js';

const ORIGIN = 'https://r2.ciphermaniac.com';
export const SHARE_PREFIX = 'share-pictures/';
/** `{ [picture id]: version }`, listing only pictures already stored. */
export const SHARE_INDEX_KEY = `${SHARE_PREFIX}index.json`;

export function cardPictureId(set: string, number: string): string {
  return `cards/${canonicalizeVariant(set, number).join('_')}`;
}

/** The app opens any casing of a deck's name. */
export function deckPictureId(name: string): string {
  return `decks/${name.toLowerCase()}`;
}

export function pictureKey(id: string, version: string): string {
  return `${SHARE_PREFIX}${id}-${version}.jpg`;
}

/** The address of a page's picture, found in the index's text, or null when it has none. */
export function pictureUrl(index: string, id: string): string | null {
  const entry = `${JSON.stringify(id)}:"`;
  const start = index.indexOf(entry) + entry.length;
  const end = index.indexOf('"', start);
  if (start < entry.length || end <= start) {
    return null;
  }
  return `${ORIGIN}/${pictureKey(id, index.slice(start, end)).split('/').map(encodeURIComponent).join('/')}`;
}
