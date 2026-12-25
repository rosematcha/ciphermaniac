/**
 * Minimal Cloudflare Workers runtime types used by Pages Functions.
 *
 * The full @cloudflare/workers-types package conflicts with the DOM lib
 * (duplicate Request/Response/etc.), so only the surface actually used in
 * functions/ is declared here.
 */

/** Cloudflare exposes the always-present default cache on CacheStorage. */
interface CacheStorage {
  readonly default: Cache;
}
