import assert from 'node:assert/strict';
import { test } from 'node:test';

import { sheetDrift } from '../../scripts/check-design-drift.ts';

const selectFace = (css: string) => sheetDrift(css).filter(hit => hit.rule === 'select-face');

test('a page may place a select but not redraw its face', () => {
  const css = `
    .toolbar > .select:first-child { width: 108px; flex: 1; margin-left: 4px; grid-column: 2; }
    .rail select { min-width: 0; }
    .filters .select.is-on { background-color: red; }
    .form select:focus { box-shadow: none; border-color: blue; }
    .pick:has(select:disabled) { opacity: 0.4; }
    .arche-filter-select { appearance: none; }
    .t-selector-trigger { font-size: 12px; }
    :is(.select, .search):hover { background: red; }
    .x :where(select) { border: 0; }
    .field > :is(.select, .search) { width: 100%; }
    :is(.select) .hint { color: red; }
    .x:is(:not(.a), .select) { padding: 0; }
    .pick:has(:is(.select)) { color: red; }
    .row:not(:is(.select)) { color: red; }
    :is(.a:not(.b), .select) { color: red; }
    .foo:not(.a).select:not(.b) { color: red; }
    .pick:has(:is(select, input)) { color: red; }
    select[aria-label="Card type"] { color: red; }
    [data-note=".select"] { color: red; }
    select[name="rows[0] type"] { color: red; }
    [data-note="].select"] { color: red; }
    select[title="a\\"] b"] { color: red; }
  `;
  assert.deepEqual(
    selectFace(css).map(hit => [hit.selector, hit.message]),
    [
      ['.filters .select.is-on', "background-color on a select — the package's .select owns the face"],
      ['.form select:focus', "box-shadow, border-color on a select — the package's .select owns the face"],
      [':is(.select, .search):hover', "background on a select — the package's .select owns the face"],
      ['.x :where(select)', "border on a select — the package's .select owns the face"],
      ['.x:is(:not(.a), .select)', "padding on a select — the package's .select owns the face"],
      [':is(.a:not(.b), .select)', "color on a select — the package's .select owns the face"],
      ['.foo:not(.a).select:not(.b)', "color on a select — the package's .select owns the face"],
      ['select[aria-label="Card type"]', "color on a select — the package's .select owns the face"],
      ['select[name="rows[0] type"]', "color on a select — the package's .select owns the face"],
      ['select[title="a\\"] b"]', "color on a select — the package's .select owns the face"]
    ]
  );
});
