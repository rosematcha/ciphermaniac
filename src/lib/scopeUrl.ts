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

export const STORAGE_KEY = 'cm:tournament';
/** When the site was last used, so a scope chosen long ago doesn't greet a new visit. */
export const SEEN_KEY = 'cm:lastSeen';

export function readStored(): string | null {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return rememberedScope(v && v.length > 0 ? v : null, Number(localStorage.getItem(SEEN_KEY)), Date.now());
  } catch {
    return null;
  }
}

let adopted: string | null = null;

/** The scope the running app has open, or null until the provider adopts one. */
export const adoptedScope = (): string | null => adopted;

export function adoptScope(key: string): void {
  adopted = key;
}

/** A default visit needs no catalog lookup. Explicit links and remembered events still wait. */
export function startsOnline(search: string, stored: string | null): boolean {
  const params = new URLSearchParams(search);
  return !params.has('scope') && !params.has('tour') && (!stored || stored === ONLINE_META_NAME);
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

/**
 * Pages that show no scope of their own, where a scope picked in the menu opens home. A tool or a
 * form isn't one: leaving it could lose unfinished work.
 */
export function pickOpensHome(pathname: string): boolean {
  return /^\/(trends|players(\/.+)?|tools)\/?$/.test(pathname);
}

export function scopeParam(key: string): string | undefined {
  if (key === ONLINE_META_NAME) {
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
