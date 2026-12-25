/**
 * GET /cards/:set/:number: a 301 to the card's main printing, or the app titled for the card
 * (functions/lib/page.ts).
 *
 * The redirect comes from the route table published with the deployed release, solved by the same
 * resolver the app uses (`shared/data/canonicalCardRoute`), so the two never send people in circles.
 * A release without a table, or a lookup that runs out of time, serves the page as it is: the app
 * finds the main printing itself (`resolveCanonicalSetNumber` in src/lib/data/routes.ts).
 */

import { cardRouteKey } from '../../../shared/data/canonicalCardRoute';
import type { ReleaseManifest } from '../../../shared/data/build/release';
import { EMBEDDED_RELEASE } from '../../../shared/generated/release.js';
import { canonicalizeVariant, cardNumberIndexKey } from '../../../shared/data/cardIdentity';
import { cardPage, type PageMeta, unnamedPage } from '../../../shared/pageMeta';
import { cardPictureId } from '../../../shared/sharePictures';
import { createReleaseResolver } from '../../../shared/releaseManifest';
import { type Bucket, decodeParam, type PageContext, readShared, servePage } from '../../lib/page';

/** A file of `SET::NUMBER` ids, left as text: parsing any of them would be most of the page's CPU. */
function cardsText(text: string): string {
  if (!text.includes('::') || !text.trimEnd().endsWith('}')) {
    throw new Error('No cards in the file');
  }
  return text;
}

/** The main printing's `SET/NUMBER` in a route table (`"TWM::130":"PRE/073"`), or null for a card that is its own. */
export function mainPrinting(table: string, set: string, number: string): string | null {
  const targetOf = (key: string) => {
    const at = table.indexOf(`"${key}":`);
    return at < 0
      ? null
      : (/^":"([^"/]+)\/([^"/]+)"/.exec(table.slice(at + key.length + 1, at + key.length + 60)) ?? null);
  };
  const [, toSet, toNumber] = targetOf(cardRouteKey(set, number)) ?? [];
  // A target that redirects again could loop, so a table holding one is not followed there.
  return toSet && !targetOf(cardRouteKey(toSet, toNumber)) ? `${toSet}/${toNumber}` : null;
}

/** The name before an id in {@link cardsText}. The JSON string it opens is found just before it. */
function nameIn(text: string, id: string): string | null {
  const end = text.indexOf(`::${id}"`);
  const [json] = end < 0 ? [] : (/"(?:[^"\\]|\\.)*$/.exec(text.slice(Math.max(0, end - 200), end)) ?? []);
  return json ? (JSON.parse(`${json}"`) as string) : null;
}

/** The page for one release; `onRequest` is the deployed release's. */
export function createCardPage(release: ReleaseManifest | null) {
  const { scopePath } = createReleaseResolver(release);
  const routes = scopePath('assets', 'card-routes.json');
  const online = scopePath('online', 'master.json');
  // Cards out of the online meta: every one with several printings, then every one with a price.
  const elsewhere = [scopePath('assets', 'card-prints.json'), scopePath('prices', 'prices.json')];
  const files = [routes, online, ...elsewhere];

  async function findCard(bucket: Bucket | undefined, set: string, number: string): Promise<PageMeta | null> {
    for (const file of [online, ...elsewhere]) {
      const name = nameIn(await readShared(bucket, file, cardsText), `${set}::${number}`);
      if (name) {
        const page = cardPage(name, set, number);
        // The plain address shows the online meta, so only a card in it has one to point at.
        return file === online
          ? { ...page, path: `/cards/${encodeURIComponent(set)}/${encodeURIComponent(number)}` }
          : page;
      }
    }
    return null;
  }

  async function findPage(request: Request, bucket: Bucket | undefined, set: string, number: string) {
    // A warning, since a release may have no table: an error here would report every visit to Sentry.
    const table = await readShared(bucket, routes, cardsText).catch((error: unknown) => {
      console.warn('card page: no route table', error);
      return '';
    });
    const main = mainPrinting(table, set, number);
    if (!main) {
      return findCard(bucket, set, number);
    }
    const to = new URL(request.url);
    to.pathname = `/cards/${main}`;
    return Response.redirect(to.toString(), 301);
  }

  return (context: PageContext<'set' | 'number'>): Promise<Response> => {
    const { env, params, request } = context;
    // As ids spell them, however many zeros the address has.
    const [set, number] = canonicalizeVariant(decodeParam(params.set), cardNumberIndexKey(decodeParam(params.number)));
    if (!set || !number) {
      return context.next();
    }
    // Read side by side for the lookup to join: one after another, a cold server ran out of time to name an older card.
    context.waitUntil(Promise.allSettled(files.map(file => readShared(env.REPORTS, file, cardsText))));
    return servePage(
      context,
      unnamedPage(`${set} ${number}`),
      findPage(request, env.REPORTS, set, number),
      cardPictureId(set, number)
    );
  };
}

export const onRequest = createCardPage(EMBEDDED_RELEASE);
