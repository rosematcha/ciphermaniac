import { ONLINE_META_NAME, resolveScopeSlug, scopeSlug } from '../../shared/data/tournamentKeys';

export interface InitialScope {
  key: string;
  removeInvalidParam: boolean;
}

/** A remembered scope lapses after this long away; the visit then opens on the online meta. */
export const STORED_SCOPE_TTL_MS = 2 * 60 * 60 * 1000;

/**
 * The remembered scope, if the last visit was recent enough to keep it. A
 * missing or unreadable visit time counts as long ago.
 */
export function rememberedScope(stored: string | null, lastSeenMs: number, nowMs: number): string | null {
  return lastSeenMs > 0 && nowMs - lastSeenMs <= STORED_SCOPE_TTL_MS ? stored : null;
}

export function resolveInitialScope(
  urlSlug: string | undefined,
  storedKey: string | null,
  publishedKeys: readonly string[]
): InitialScope {
  const fromUrl = urlSlug ? resolveScopeSlug(urlSlug, publishedKeys) : null;
  if (fromUrl) {
    return { key: fromUrl, removeInvalidParam: false };
  }
  const fromStorage = storedKey && publishedKeys.includes(storedKey) ? storedKey : ONLINE_META_NAME;
  return { key: fromStorage, removeInvalidParam: Boolean(urlSlug) };
}

export function isScopeAwarePath(pathname: string): boolean {
  return (
    pathname === '/' ||
    pathname === '/cards' ||
    pathname.startsWith('/cards/') ||
    pathname === '/archetypes' ||
    pathname.startsWith('/archetypes/')
  );
}

export function scopeParam(key: string): string | undefined {
  if (key === ONLINE_META_NAME || key.startsWith('snapshot:')) {
    return undefined;
  }
  return scopeSlug(key);
}

/** The home page scoped to a tournament, per the `?scope=` URL param. */
export function scopeHref(key: string): string {
  const scope = scopeParam(key);
  return scope ? `/?scope=${encodeURIComponent(scope)}` : '/';
}

export function writeScopeParam(params: URLSearchParams, key: string): void {
  const value = scopeParam(key);
  if (value) {
    params.set('scope', value);
  } else {
    params.delete('scope');
  }
}
