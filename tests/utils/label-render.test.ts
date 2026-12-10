/**
 * tests/utils/label-render.test.ts
 * renderLabel on a stub DOM: every canvas hands back the same small opaque
 * sprite, and the 2D context records what was drawn. The e2e suite and the
 * label maker page cover the real rasteriser; this covers which ink each output
 * keeps and that every layout reaches the canvas.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { renderLabel } from '../../src/lib/labelmaker/renderLabel';
import { renderReturnLabel } from '../../src/lib/labelmaker/returnLabel';
import { defaultConfig, type LabelConfig } from '../../src/lib/labelmaker/types';
import type { LabelDims } from '../../src/lib/labelmaker/printers';

interface Recorder {
  texts: string[];
  /** fillRect calls, which is how QR modules reach the canvas */
  rects: number;
  /** every pixel buffer written back after the sprite was reduced to its ink */
  written: Uint8ClampedArray[];
}

/** An opaque orange square with a transparent one-pixel border. */
function spritePixels(w: number, h: number): Uint8ClampedArray {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      px.set([200, 100, 50, 255], (y * w + x) * 4);
    }
  }
  return px;
}

function stubDom(): Recorder {
  const rec: Recorder = { texts: [], rects: 0, written: [] };
  const context = () => {
    const state: Record<string, unknown> = {};
    const calls: Record<string, unknown> = {
      getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: spritePixels(w, h) }),
      putImageData: (data: { data: Uint8ClampedArray }) => rec.written.push(data.data.slice()),
      fillText: (text: string) => rec.texts.push(text),
      fillRect: () => {
        rec.rects += 1;
      },
      measureText: (text: string) => ({ width: text.length * 10 })
    };
    return new Proxy(state, {
      get: (target, key: string) => calls[key] ?? target[key] ?? (() => undefined),
      set: (target, key: string, value) => {
        target[key] = value;
        return true;
      }
    });
  };
  const createElement = () => ({ width: 0, height: 0, getContext: context });

  class StubImage {
    naturalWidth = 8;
    naturalHeight = 8;
    onload: (() => void) | null = null;
    set src(_url: string) {
      queueMicrotask(() => this.onload?.());
    }
  }

  Object.assign(globalThis, {
    document: { createElement, fonts: { load: () => Promise.resolve([]) } },
    Image: StubImage
  });
  return rec;
}

const dims = (color: boolean): LabelDims => ({ wDots: 696, hDots: 271, wMm: 62, hMm: 29, dpi: 300, color });
const config = (over: Partial<LabelConfig>): LabelConfig => ({
  ...defaultConfig,
  pokemon1: 'dragapult',
  pokemon2: 'dusknoir',
  title: 'Dragapult Dusknoir',
  ...over
});

/** Opaque RGB triples in the written-back sprite buffers. */
function inkColors(rec: Recorder): Set<string> {
  const seen = new Set<string>();
  for (const px of rec.written) {
    for (let i = 0; i < px.length; i += 4) {
      if (px[i + 3]! > 0) {
        seen.add(`${String(px[i])},${String(px[i + 1])},${String(px[i + 2])}`);
      }
    }
  }
  return seen;
}

const render = async (over: Partial<LabelConfig>, color: boolean) => {
  const rec = stubDom();
  const canvas = document.createElement('canvas');
  await renderLabel(canvas, config(over), dims(color));
  return rec;
};

test('color keeps the sprite pixels as drawn', async () => {
  const rec = await render({}, true);
  assert.deepStrictEqual([...inkColors(rec)], ['200,100,50']);
  assert.deepStrictEqual(rec.texts, ['Dragapult', 'Dusknoir']);
});

test('thermal reduces the sprite to pure black ink', async () => {
  const rec = await render({}, false);
  assert.deepStrictEqual([...inkColors(rec)], ['0,0,0']);
});

test('every ticket stub reaches the canvas', async () => {
  const stars = await render({ layout: 'ticket', stubContent: 'stars', formatText: 'Standard' }, true);
  assert.ok(stars.texts.includes('COMPLEXITY') && stars.texts.includes('Standard'));
  const progress = await render({ layout: 'ticket', stubContent: 'progress', spriteSide: 'right' }, true);
  assert.ok(progress.texts.includes('BUILT') && progress.texts.includes('42/60'));
  const count = await render({ layout: 'ticket', stubContent: 'count', pokemon2: null, duoSizing: 'equal' }, false);
  assert.ok(count.texts.includes('42') && count.texts.includes('OF 60'));
});

test('the keepsake stars row carries the format, and the ticket stub can print a decklist QR', async () => {
  const row = await render({ thirdRow: 'stars', formatText: 'Standard' }, true);
  assert.ok(row.texts.includes('Standard'));
  const blank = await render({ layout: 'ticket', stubContent: 'qr', listUrl: '' }, true);
  const qr = await render({ layout: 'ticket', stubContent: 'qr', listUrl: 'https://example.com/decks/1' }, true);
  // A version-2 code has 25 x 25 modules, about half of them dark.
  assert.ok(qr.rects - blank.rects > 200, `expected QR modules, got ${String(qr.rects - blank.rects)} rects`);
});

test('a link too long to scan, or to encode at all, leaves the stub empty instead of failing', async () => {
  const qr = (listUrl: string) => render({ layout: 'ticket', stubContent: 'qr', listUrl }, true);
  const blank = await qr('');
  // Encodable, but its modules would be under two dots on this stub.
  assert.equal((await qr(`https://example.com/${'a'.repeat(600)}`)).rects, blank.rects);
  // Past the largest QR version, where the encoder throws.
  assert.equal((await qr(`https://example.com/${'a'.repeat(4000)}`)).rects, blank.rects);
});

test('a blank title draws no title line, so the subtitle stays centered', async () => {
  const rec = await render({ title: '', subtitle: 'Second pilot' }, true);
  assert.deepEqual(rec.texts, ['Second pilot']);
});

test('the return label prints the heading, the name, then each detail line', async () => {
  const rec = stubDom();
  const contact = { name: 'Sam', phone: '555 0100', email: '', discord: 'deckbox' };
  await renderReturnLabel(document.createElement('canvas'), contact, dims(true));
  assert.deepStrictEqual(rec.texts, ['IF FOUND, PLEASE RETURN TO', 'Sam', '555 0100', 'Discord: deckbox']);

  const nameless = stubDom();
  await renderReturnLabel(document.createElement('canvas'), { ...contact, name: '' }, dims(false));
  assert.deepStrictEqual(nameless.texts, ['IF FOUND, PLEASE RETURN TO', '555 0100', 'Discord: deckbox']);
});
