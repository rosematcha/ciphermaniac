/**
 * Search-term folding: lowercase and strip diacritics so "Pokegear" matches
 * "Pokégear". Fold BOTH the query and the candidate with this before
 * comparing.
 * @module utils/searchFold
 */

// Every keystroke re-folds the same names; data names are a bounded set.
const folded = new Map<string, string>();

/** Lowercased, diacritic-free form of a string for search comparison. */
export function foldSearch(value: string): string {
  let result = folded.get(value);
  if (result === undefined) {
    result = value.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');
    folded.set(value, result);
  }
  return result;
}
