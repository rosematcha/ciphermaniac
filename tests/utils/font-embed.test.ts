import assert from 'node:assert/strict';
import test from 'node:test';
import { interEmbedCss, loadExporter } from '../../src/utils/fontEmbed.ts';

test('the export embeds the variable Inter files the page loads, and retries after a failed fetch or error status', async t => {
  const requested: string[] = [];
  let failure: 'offline' | 'unavailable' | null = 'offline';
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    if (failure === 'offline') {
      throw new TypeError('offline');
    }
    if (failure === 'unavailable') {
      return new Response('Service Unavailable', { status: 503 });
    }
    requested.push(String(input));
    return new Response(new Uint8Array([1, 2, 3]));
  });
  await assert.rejects(interEmbedCss());
  failure = 'unavailable';
  await assert.rejects(interEmbedCss(), /HTTP 503/);
  await assert.rejects(loadExporter(), /^Error: Could not export the image\. Reload the page and try again\.$/);

  failure = null;
  const css = await interEmbedCss();
  assert.deepEqual(requested.sort(), ['/fonts/inter-latin-ext-var.woff2', '/fonts/inter-latin-var.woff2']);
  assert.equal(css.match(/@font-face/g)?.length, 2);
  assert.match(css, /font-weight:400 800;/);
  assert.match(css, /U\+1E00-1EFF/);
  assert.match(css, /src:url\(data:font\/woff2;base64,AQID\)/);
  assert.equal(await interEmbedCss(), css);
  assert.equal((await loadExporter())[1], css);
});
