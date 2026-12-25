/**
 * Release files that browsers read whole, which a release also stores at full brotli strength under
 * `_packed/` in the same root: about a quarter smaller than Cloudflare sends the plain ones. The plain
 * file stays: Pages Functions and the builders read stored bytes, and other readers keep their addresses.
 */

/**
 * Where twins go in a root. The number is the version of the choice of files and of the print price
 * order: raise it with any change to them, so no release claims twins an older one wrote.
 */
export const PACKED_DIR = '_packed/1/';
/** Holds the twins of every version. */
export const PACKED_ROOT = '_packed/';
/** What a release's dependencies say when every one of its packed files is stored. */
export const PACKED_RELEASE = { packing: PACKED_DIR };

const NAMES = [
  'archetype-icons|archive|card-art-groups|card-prints|card-synonyms(?:-slim)?|cardUsage|conversion|index(?:-slim)?',
  'lists|majors-trends|master|matchupProfiles|players|price-movers|prices(?:-meta)?|standard-lists|top',
  'trends'
].join('|');
const PACKED = new RegExp(
  `^(?:(?:[^/]+/)?(?:${NAMES})|archetypes/(?:index|[^/]+/lists)|[^/]+/archetypes/index|history/[^/]+)\\.json$`
);

/** True for a path within a release root that has a packed twin. */
export function isPacked(relativePath: string): boolean {
  return PACKED.test(relativePath);
}

/** The plain file's address, for the address of a twin; null for any other. */
export const plainAddress = (address: string): string | null =>
  address.includes(`/${PACKED_DIR}`) ? address.replace(PACKED_DIR, '') : null;

/** The path a browser asks for: the packed twin where there is one. */
export function packedPath(relativePath: string): string {
  return isPacked(relativePath) ? PACKED_DIR + relativePath : relativePath;
}
