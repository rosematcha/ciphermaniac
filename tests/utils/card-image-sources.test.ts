/**
 * CardImage source selection.
 *
 * The R2 bucket only holds art the conversion pipeline has SEEN in a recent
 * tournament, so any printing outside that set 404s before the proxy retry
 * succeeds. `skipR2` is how a caller says "these images are probably not in
 * there" — and an adversarial review found the card page's hero, which renders
 * a previewed filmstrip printing at the `lg` tier, was still missing it.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { buildAttempts, buildSrcset } from '../../src/components/cardImage/sources.ts';

const R2 = 'r2.ciphermaniac.com/card-images';
const PROXY = '/thumbnails';

test('with R2 available the first attempt is the AVIF tier', () => {
  const attempts: string[] = buildAttempts('SVI', '181', 'lg', 'r2');
  assert.ok(attempts[0].includes(R2), attempts[0]);
  assert.ok(attempts[0].endsWith('_LG.avif'));
});

test('skipR2 removes the R2 attempt entirely and preserves the size fallback chain and its order', () => {
  const withR2 = buildAttempts('SVI', '181', 'lg', 'r2').filter(u => u.startsWith(PROXY));
  const without = buildAttempts('SVI', '181', 'lg', 'proxy');
  // Every attempt is a proxy tier, so no attempt may hit R2 when the caller opted out.
  assert.deepEqual(without, withR2, 'dropping the R2 tier must not reorder or lose proxy tiers');
  assert.deepEqual(
    without.map(u => u.split('/')[2]),
    ['lg', 'sm', 'xs']
  );
});

test('skipR2 swaps the srcset source rather than disabling it', () => {
  const withR2 = buildSrcset('SVI', '181', 'lg', 'r2');
  const without = buildSrcset('SVI', '181', 'lg', 'proxy');
  assert.ok(withR2.includes(R2));
  assert.ok(without.length > 0, 'srcset must survive the opt-out');
  assert.equal(without.includes(R2), false);
  // Same tiers, same widths — only the origin differs.
  assert.deepEqual(
    without.split(', ').map(p => p.split(' ')[1]),
    withR2.split(', ').map(p => p.split(' ')[1])
  );
});

test('the number is zero-padded for both sources, since the CDN is strict about it', () => {
  assert.ok(buildAttempts('SVI', '1', 'xs', 'r2')[0].includes('_001_'));
  assert.ok(buildAttempts('SVI', '1', 'xs', 'proxy')[0].endsWith('/SVI/001'));
});

test('a vintage set without R2 goes straight to pokemontcg.io', () => {
  // Limitless has no scans for those sets, so its proxy tiers would only 404.
  for (const source of ['proxy', 'hotlink'] as const) {
    const attempts: string[] = buildAttempts('BS', '4', 'lg', source);
    assert.equal(
      attempts.some(u => u.includes(R2)),
      false,
      `skipping R2 must not hit it (source=${source})`
    );
    assert.equal(
      attempts.some(u => u.startsWith(`${PROXY}/lg/`) || u.startsWith(`${PROXY}/sm/`)),
      false,
      `vintage must not ask Limitless for a scan it does not have (source=${source})`
    );
    // Same-origin first: a hotlinked pokemontcg.io scan displays, but sends no
    // CORS header, so it cannot be inlined into an export.
    assert.ok(attempts[0].startsWith(`${PROXY}/ptcgio/base1/4_hires`), attempts[0]);
    assert.ok(attempts.at(-1)?.startsWith('https://images.pokemontcg.io/'), String(attempts.at(-1)));
    assert.ok(buildSrcset('BS', '4', 'lg', source).startsWith(`${PROXY}/ptcgio/base1/4 `));
  }
});

test('a vintage set prefers its R2 mirror and keeps pokemontcg.io behind it', () => {
  // The mirror re-encodes pokemontcg.io scans into the Limitless tiers, so R2
  // serves vintage art under the same key scheme as every other set.
  const attempts = buildAttempts('P4', '10', 'lg', 'r2');
  assert.equal(attempts[0], `https://${R2}/P4/P4_010_R_EN_LG.avif`);
  assert.deepEqual(attempts.slice(1), buildAttempts('P4', '10', 'lg', 'proxy'));
  assert.equal(
    attempts.some(u => u.startsWith(`${PROXY}/lg/`)),
    false,
    'still no Limitless tier for a set Limitless lacks'
  );
  assert.equal(
    buildSrcset('P4', '10', 'sm', 'r2'),
    `https://${R2}/P4/P4_010_R_EN_XS.avif 136w, https://${R2}/P4/P4_010_R_EN_SM.avif 274w`
  );
});

test('the UVU set resolves to a bundled art rather than any CDN', () => {
  assert.deepEqual(buildAttempts('UVU', '002', 'lg', 'r2'), ['/joke-arts/002.webp']);
  assert.deepEqual(buildAttempts('uvu', '002', 'xs', 'proxy'), ['/joke-arts/002.webp']);
  assert.equal(buildSrcset('UVU', '002', 'lg', 'r2'), '/joke-arts/002.webp 460w');
});

test('a hotlink tries the Limitless CDN first and keeps the proxy chain behind it', () => {
  const attempts = buildAttempts('TWM', '188', 'sm', 'hotlink');
  assert.equal(attempts[0], 'https://limitlesstcg.nyc3.cdn.digitaloceanspaces.com/tpci/TWM/TWM_188_R_EN_SM.png');
  assert.equal(
    attempts.some(u => u.includes(R2)),
    false,
    'a hotlink never touches our storage'
  );
  // If the CDN challenges the browser, the proxy still serves the art.
  assert.deepEqual(attempts.slice(1), buildAttempts('TWM', '188', 'sm', 'proxy'));
});

test('a hotlink srcset points every tier at the CDN', () => {
  const srcset = buildSrcset('TWM', '1', 'sm', 'hotlink');
  assert.ok(srcset.includes('/tpci/TWM/TWM_001_R_EN_XS.png 136w'), srcset);
  assert.equal(srcset.includes(PROXY), false);
});

test('a UVU number with no bundled art resolves normally, path traversal included', () => {
  for (const number of ['../secrets', '087']) {
    const attempts = buildAttempts('UVU', number, 'xs', 'proxy');
    assert.ok(!attempts.some(u => u.startsWith('/joke-arts/')));
    assert.ok(attempts.length > 0);
  }
});

test('an unnumbered basic Energy (000P) resolves to its bare type letter', () => {
  const attempts = buildAttempts('TEU', '000P', 'lg', 'hotlink');
  assert.ok(attempts[0].endsWith('/TEU/TEU_P_R_EN_LG.png'), attempts[0]);
  assert.equal(attempts[1], `${PROXY}/lg/TEU/P`);
});

test('responsive sources never exceed the requested Limitless tier', () => {
  for (const source of ['r2', 'proxy', 'hotlink'] as const) {
    for (const [size, widths] of [
      ['xs', ['136w']],
      ['sm', ['136w', '274w']],
      ['lg', ['136w', '274w', '460w']]
    ] as const) {
      const srcset = buildSrcset('SLG', '068A', size, source);
      assert.deepEqual(
        srcset.split(', ').map(entry => entry.split(' ')[1]),
        [...widths]
      );
      assert.ok(srcset.includes('068a'), 'srcset and fallback normalize variant suffixes identically');
      assert.ok(buildAttempts('SLG', '068A', size, source)[0].includes('068a'));
    }
  }
});

test('every fallback URL is unique, preserves tier order, and ends at xs', () => {
  for (const source of ['r2', 'proxy', 'hotlink'] as const) {
    for (const size of ['xs', 'sm', 'lg'] as const) {
      const attempts = buildAttempts('SVI', 1, size, source);
      assert.equal(new Set(attempts).size, attempts.length);
      const tiers = size === 'lg' ? ['lg', 'sm', 'xs'] : size === 'sm' ? ['sm', 'xs'] : ['xs'];
      assert.deepEqual(
        attempts.filter(url => url.startsWith(PROXY)).map(url => url.split('/')[2]),
        tiers
      );
      assert.equal(attempts.length, tiers.length + Number(source !== 'proxy'));
    }
  }
});

test('a Japanese-only print starts at our copy of its fan image, then the Japanese scan', () => {
  assert.deepEqual(buildAttempts('JP-M6', '62', 'lg', 'r2'), [
    'https://r2.ciphermaniac.com/jp-card-images/M6/M6_062_LG.avif',
    `${PROXY}/lg/JP-M6/062`,
    `${PROXY}/sm/JP-M6/062`,
    `${PROXY}/xs/JP-M6/062`
  ]);
  // Our codes are uppercase, whatever the case the card arrived in.
  assert.equal(
    buildAttempts('jp-m6a', '15', 'xs', 'r2')[0],
    'https://r2.ciphermaniac.com/jp-card-images/M6A/M6A_015_XS.avif'
  );
});

test('a Japanese-only print on a browser without AVIF goes straight to the Japanese scan', () => {
  assert.deepEqual(buildAttempts('JP-M6', '62', 'lg', 'proxy'), [
    `${PROXY}/lg/JP-M6/062`,
    `${PROXY}/sm/JP-M6/062`,
    `${PROXY}/xs/JP-M6/062`
  ]);
  assert.equal(buildSrcset('JP-M6', '62', 'sm', 'proxy'), `${PROXY}/xs/JP-M6/062 136w, ${PROXY}/sm/JP-M6/062 274w`);
});

test('a Japanese-only print offers its fan image tiers as the srcset', () => {
  assert.equal(
    buildSrcset('JP-M6', '62', 'sm', 'r2'),
    'https://r2.ciphermaniac.com/jp-card-images/M6/M6_062_XS.avif 136w, ' +
      'https://r2.ciphermaniac.com/jp-card-images/M6/M6_062_SM.avif 274w'
  );
});
