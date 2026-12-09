import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';

import { buildPdf, rgbaToRgb } from '../../src/lib/labelmaker/pdf.ts';

const latin1 = (bytes: Uint8Array) => Buffer.from(bytes).toString('latin1');

test('rgbaToRgb drops the alpha byte of every pixel', () => {
  assert.deepStrictEqual([...rgbaToRgb(new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, 0]))], [1, 2, 3, 4, 5, 6]);
});

test('buildPdf writes one page per label at its physical size, with a valid xref', async () => {
  const red = new Uint8Array([255, 0, 0, 255, 0, 0]);
  const pdf = latin1(
    await buildPdf([
      { rgb: red, w: 2, h: 1, wMm: 25.4, hMm: 12.7 },
      { rgb: red, w: 1, h: 2, wMm: 50.8, hMm: 25.4 }
    ])
  );

  assert.ok(pdf.startsWith('%PDF-1.4\n'));
  assert.match(pdf, /\/Count 2 >>/);
  assert.match(pdf, /\/MediaBox \[0 0 72 36\]/);
  assert.match(pdf, /\/MediaBox \[0 0 144 72\]/);

  // Every xref entry must land exactly on its object header.
  const xrefAt = Number(/startxref\n(\d+)/.exec(pdf)![1]);
  const entries = pdf
    .slice(xrefAt)
    .split('\n')
    .slice(3, 3 + 8);
  entries.forEach((line, i) => {
    assert.ok(pdf.startsWith(`${String(i + 1)} 0 obj`, Number(line.slice(0, 10))), `object ${String(i + 1)}`);
  });

  // The image stream inflates back to the exact pixels it was given.
  const stream = /\/Image[^]*?\/Length (\d+) >>\nstream\n/.exec(pdf)!;
  const start = stream.index + stream[0].length;
  const data = Buffer.from(pdf.slice(start, start + Number(stream[1])), 'latin1');
  assert.deepStrictEqual([...inflateSync(data)], [...red]);
});
