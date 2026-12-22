/** GET /archetypes/:slug: the app, titled for the deck (functions/lib/page.ts). */

import { archetypePage, type PageMeta, unnamedPage } from '../../shared/pageMeta.js';
import { deckPictureId } from '../../shared/sharePictures.js';
import { isNonEmptyString, isRecord } from '../../shared/data/validate.js';
import { ARCHETYPE_INDEX_KEY } from '../lib/api/archetypeIndexKey.js';
import { decodeParam, type PageContext, readShared, servePage } from '../lib/page.js';

/** Decks by lower-cased name, since the app opens any casing of one. */
function decksIn(text: string): Map<string, PageMeta> {
  const index: unknown = JSON.parse(text);
  const decks = (Array.isArray(index) ? index : [])
    .filter(isRecord)
    .flatMap(({ name, label }) =>
      isNonEmptyString(name)
        ? [[name.toLowerCase(), archetypePage(name, isNonEmptyString(label) ? label : name)] as const]
        : []
    );
  if (decks.length === 0) {
    throw new Error('No decks in the archetype index');
  }
  return new Map(decks);
}

export function onRequest(context: PageContext<'slug'>): Promise<Response> {
  const slug = decodeParam(context.params.slug);
  const online = readShared(context.env.REPORTS, ARCHETYPE_INDEX_KEY, decksIn);
  return servePage(
    context,
    unnamedPage(slug.replaceAll('_', ' ')),
    online.then(decks => decks.get(slug.toLowerCase()) ?? null),
    deckPictureId(slug)
  );
}
