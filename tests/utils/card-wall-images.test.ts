import assert from 'node:assert/strict';
import test from 'node:test';
import { loadWallImages } from '../../src/lib/cardWall/images.ts';

test('wall art asks our copy first where AVIF reads, falls back to the proxy, and leaves a gap when both fail', async t => {
  const requests: string[] = [];
  let readsAvif = true;
  class FakeImage {
    crossOrigin: string | null = null;
    onload = () => {};
    onerror = () => {};
    decode = () => (readsAvif ? Promise.resolve() : Promise.reject(new Error('unsupported')));
    set src(url: string) {
      if (url.startsWith('data:')) {
        return;
      }
      requests.push(`${this.crossOrigin} ${url}`);
      const loads = url.includes('/SVI_181_') || url === '/thumbnails/sm/MEW/006';
      queueMicrotask(() => (loads ? this.onload() : this.onerror()));
    }
  }
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'Image');
  Object.defineProperty(globalThis, 'Image', { value: FakeImage, configurable: true });
  t.after(() =>
    previous ? Object.defineProperty(globalThis, 'Image', previous) : Reflect.deleteProperty(globalThis, 'Image')
  );

  const cards = [
    { name: 'mirrored', set: 'SVI', number: '181' },
    { name: 'proxied', set: 'MEW', number: '6' },
    { name: 'missing', set: 'TWM', number: '130' }
  ];
  const images = await loadWallImages(cards);

  assert.deepEqual([...images.keys()], ['SVI::181', 'MEW::6']);
  assert.ok(requests.every(request => request.startsWith('anonymous ')));
  assert.match(requests[0]!, /\/card-images\/SVI\/SVI_181_R_EN_SM\.avif$/);
  assert.equal(requests.filter(request => request.includes('/thumbnails/') && request.includes('SVI')).length, 0);

  readsAvif = false;
  requests.length = 0;
  await loadWallImages([{ name: 'old browser', set: 'PAL', number: '185' }]);
  assert.ok(requests[0]!.endsWith(' /thumbnails/sm/PAL/185'), requests[0]);
});
