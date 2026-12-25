/**
 * Bounded edit distance for typo-tolerant search.
 * @module utils/editDistance
 */

/** Reused DP rows: two back for swaps, one back, and the current row. */
let rows: [Int32Array, Int32Array, Int32Array] = [new Int32Array(0), new Int32Array(0), new Int32Array(0)];

function rowsFor(width: number): void {
  if (rows[0].length < width) {
    rows = [new Int32Array(width), new Int32Array(width), new Int32Array(width)];
  }
}

/** One DP cell of {@link rows}: insertion, deletion, substitution, or a swap of neighbours. */
function cell(a: string, b: string, i: number, j: number): number {
  const [before, previous, current] = rows;
  const cost = a[i - 1] === b[j - 1] ? 0 : 1;
  let value = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
  if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
    value = Math.min(value, before[j - 2] + 1);
  }
  return value;
}

/**
 * Fill the optimal-string-alignment table of `a` against `b` row by row and
 * return the last row, or null as soon as a row can no longer finish within
 * the limit.
 */
function lastRow(a: string, b: string, limit: number): Int32Array | null {
  rowsFor(b.length + 1);
  for (let j = 0; j <= b.length; j++) {
    rows[1][j] = j;
  }
  for (let i = 1; i <= a.length; i++) {
    const current = rows[2];
    current[0] = i;
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      current[j] = cell(a, b, i, j);
      rowMin = Math.min(rowMin, current[j]);
    }
    if (rowMin > limit) {
      return null;
    }
    rows = [rows[1], current, rows[0]];
  }
  return rows[1];
}

/**
 * Each letter of `a` that `b` lacks needs an edit of its own, so more of them
 * than the limit rules a pair out before any table is filled.
 */
export function tooManyMissing(a: string, b: string, limit: number): boolean {
  let missing = 0;
  for (const letter of a) {
    if (!b.includes(letter) && ++missing > limit) {
      return true;
    }
  }
  return false;
}

/**
 * Whether `a` is within `limit` edits of `b` or of some start of `b`, for a
 * reader who has typed part of a word with a slip in it.
 * @param a - The typed word
 * @param b - The word it may be the start of
 * @param limit - Most edits allowed
 * @returns True when some prefix of `b`, `b` included, is within the limit
 */
export function prefixWithinEdits(a: string, b: string, limit: number): boolean {
  if (b.length < a.length - limit) {
    return false;
  }
  const head = b.slice(0, a.length + limit);
  if (tooManyMissing(a, head, limit)) {
    return false;
  }
  const row = lastRow(a, head, limit);
  if (!row) {
    return false;
  }
  for (let j = Math.max(0, a.length - limit); j <= head.length; j++) {
    if (row[j] <= limit) {
      return true;
    }
  }
  return false;
}
