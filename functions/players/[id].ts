/** GET /players/:id: the app, titled for the player (functions/lib/page.ts). */

import { type PageMeta, playerPage, unnamedPage } from '../../shared/pageMeta.js';
import { playerRouteShard } from '../../shared/playerObjectRoutes.js';
import { isNonEmptyString, isRecord } from '../../shared/data/validate.js';
import type { ReleaseManifest } from '../../shared/data/build/release.js';
import { EMBEDDED_RELEASE } from '../../shared/generated/release.js';
import { type Bucket, decodeParam, type PageContext, readShared, readText, servePage } from '../lib/page.js';

function parseRecord(text: string): Record<string, unknown> {
  const data: unknown = JSON.parse(text);
  if (!isRecord(data)) {
    throw new Error('Expected an object');
  }
  return data;
}

async function findPlayer(bucket: Bucket | undefined, root: string, id: string): Promise<PageMeta | null> {
  const file = `${id}/profile.json`;
  const routes = await readShared(bucket, `${root}/_routes/${playerRouteShard(file)}.json`, parseRecord);
  const path = routes[file];
  if (!isNonEmptyString(path)) {
    return null;
  }
  const { name } = parseRecord(await readText(bucket, path));
  return isNonEmptyString(name) ? playerPage(id, name) : null;
}

/** The page for one release; `onRequest` is the deployed release's. */
export const createPlayerPage = (release: ReleaseManifest | null) => (context: PageContext<'id'>) => {
  const id = decodeParam(context.params.id);
  return id.toLowerCase() === 'compare'
    ? // A page of its own, already titled (shared/pageMeta.ts).
      context.next()
    : servePage(
        context,
        unnamedPage('Player'),
        findPlayer(context.env.REPORTS, release?.roots.players ?? 'players', encodeURIComponent(id))
      );
};

export const onRequest = createPlayerPage(EMBEDDED_RELEASE);
