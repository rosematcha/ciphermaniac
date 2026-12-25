/**
 * Data path construction for the browser.
 *
 * One home for the rules that turn a UI-level identifier (a tournament key, a
 * card's set/number) into an R2 path or an index key. Both halves of a lookup
 * have to agree on these, and when the construction was inlined at each call
 * site they could quietly stop agreeing.
 *
 * These produce LEGACY paths. Rewriting them onto immutable release roots is
 * the client's job (see ./client and ../releaseClient), so nothing here needs
 * to know whether a release manifest is embedded.
 * @module src/lib/data/paths
 */

import { ONLINE_META_NAME } from '../constants';
import { formatFolder, formatIdFromKey } from '../../../shared/formats/registry';

/** The rolling online meta report's tournament key. */
export const ONLINE = ONLINE_META_NAME;

/** Root path for a tournament's reports. */
export function tournamentPath(name: string): string {
  const format = formatIdFromKey(name);
  if (format) {
    return `/${formatFolder(format)}`;
  }
  return `/reports/${encodeURIComponent(name)}`;
}
