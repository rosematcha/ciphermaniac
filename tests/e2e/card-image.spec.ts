import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

for (const exhausted of [false, true]) {
  test(`card hero ${exhausted ? 'exhausts each fallback once' : 'decodes the first successful fallback'} @mobile`, async ({
    page
  }) => {
    await page.addInitScript(() => sessionStorage.setItem('cm:r2CardImagesAvif', '0'));
    const attempts: string[] = [];
    await page.route('**/*', route => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (request.resourceType() !== 'image') {
        return route.continue();
      }
      if (/^\/thumbnails\/(lg|sm|xs)\/MEG\/114$/.test(path)) {
        attempts.push(path);
        if (exhausted || path.includes('/lg/')) {
          return route.fulfill({ status: 404, body: '' });
        }
      }
      return route.fulfill({
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="274" height="381"/>'
      });
    });
    // The printings strip loads the same xs thumbnail; without reprints it stays out of the count.
    await page.route('**/card-synonyms-slim.json', route =>
      route.fulfill({ json: { synonyms: {}, canonicals: {} }, headers: { 'access-control-allow-origin': '*' } })
    );
    await page.goto('/cards/MEG/114');
    const hero = page.locator('.card-image-real');
    if (exhausted) {
      await expect(hero.locator('.card-image-fallback')).toBeVisible();
      expect(attempts).toEqual(['/thumbnails/lg/MEG/114', '/thumbnails/sm/MEG/114', '/thumbnails/xs/MEG/114']);
    } else {
      const image = hero.locator('img');
      await expect(image).toHaveAttribute('data-loaded', '');
      await expect(image).toHaveAttribute('src', '/thumbnails/sm/MEG/114');
      expect(attempts).toEqual(['/thumbnails/lg/MEG/114', '/thumbnails/sm/MEG/114']);
      expect(await image.evaluate(img => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    }
  });
}

test('art loads from the mirror before the ready marker answers, and keeps its address after', async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem('cm:avif', '1'));
  let releaseMarker: () => void = () => {};
  const markerHeld = new Promise<void>(resolve => {
    releaseMarker = resolve;
  });
  await page.route('**/card-images/_ready', async route => {
    await markerHeld;
    await route.fulfill({
      json: { avif: true, cards: 1, prints: true, unmirrored: [] },
      headers: { 'access-control-allow-origin': '*' }
    });
  });
  await page.route('**/*', route => {
    if (route.request().resourceType() !== 'image') {
      return route.fallback();
    }
    return route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="274" height="381"/>'
    });
  });
  await page.goto('/cards/MEG/114');
  const frames = page.locator('.ps-frame');
  await expect(frames.nth(1)).toBeVisible();
  await expect(page.locator('.card-image-real img')).toHaveAttribute(
    'src',
    /\/card-images\/MEG\/MEG_114_R_EN_LG\.avif$/
  );
  const addresses = () => frames.locator('img').evaluateAll(images => images.map(image => image.getAttribute('src')));
  const before = await addresses();
  expect(before.join()).not.toContain('/thumbnails/');
  releaseMarker();
  await page.waitForFunction(() => sessionStorage.getItem('cm:r2CardImagesAvif')?.startsWith('{'));
  expect(await addresses()).toEqual(before);
  await frames.nth(1).click();
  const label = (await frames.nth(1).getAttribute('title')) ?? '';
  const [set, number] = label.split(' · ')[0].split(' ');
  await expect(page.locator('.card-image-real img')).toHaveAttribute(
    'src',
    new RegExp(`/card-images/${set}/${set}_0*${number}_R_EN_(LG|SM|XS)\\.avif`, 'i')
  );
});

test('card art falls back to the proxy when the mirror is empty', async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem('cm:avif', '1'));
  const asked: string[] = [];
  await page.route('**/card-images/**', route => {
    asked.push(route.request().url());
    return route.fulfill({ status: 404, body: '' });
  });
  // The marker never answers, so each picture has to fall back by itself.
  await page.route('**/card-images/_ready', route => route.abort());
  await page.route('**/thumbnails/**', route =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="274" height="381"/>'
    })
  );
  await page.goto('/cards/MEG/114');
  for (const image of [page.locator('.card-image-real img'), page.locator('.ps-frame img').first()]) {
    await expect(image).toHaveAttribute('data-loaded', '');
    await expect(image).toHaveAttribute('src', /^\/thumbnails\//);
  }
  expect(asked).not.toEqual([]);
});

test('a browser that cannot decode AVIF keeps card art on the PNG proxy @mobile', async ({ page }) => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setDisabledImageTypes', { imageTypes: ['avif'] });
  // The marker is known before the first card mounts, so only the decode check holds art back.
  await page.addInitScript(() =>
    sessionStorage.setItem('cm:r2CardImagesAvif', '{"avif":true,"prints":true,"unmirrored":[]}')
  );
  const r2: string[] = [];
  await page.route('**/*', route => {
    if (route.request().resourceType() !== 'image') {
      return route.fallback();
    }
    if (route.request().url().includes('/card-images/')) {
      r2.push(route.request().url());
    }
    return route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="274" height="381"/>'
    });
  });
  await page.goto('/cards/MEG/114');
  const image = page.locator('.card-image-real img');
  await expect(image).toHaveAttribute('data-loaded', '');
  await expect(image).toHaveAttribute('src', '/thumbnails/lg/MEG/114');
  const frames = page.locator('.ps-frame');
  await frames.nth(1).click();
  await expect(image).toHaveAttribute('src', /^\/thumbnails\/lg\//);
  await expect(image).not.toHaveAttribute('src', '/thumbnails/lg/MEG/114');
  expect(r2).toEqual([]);
});

test('a hover before the AVIF check answers warms nothing the preview will not use', async ({ page }) => {
  await page.addInitScript(() => {
    sessionStorage.setItem('cm:r2CardImagesAvif', '{"avif":true,"prints":true,"unmirrored":[]}');
    // Hold the boot decode check until the hover's preload has had its chance to start.
    const { decode } = HTMLImageElement.prototype;
    let release!: () => void;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    // Answer the check right after the hovered anchor's mouseenter handler has run, inside the
    // 130 ms dwell. Releasing from the test instead raced the dwell on a loaded runner.
    document.addEventListener(
      'mouseover',
      event => {
        if (event.target instanceof Element && event.target.closest('.card-hover-anchor')) {
          setTimeout(release);
        }
      },
      { capture: true }
    );
    HTMLImageElement.prototype.decode = function () {
      return this.src.startsWith('data:image/avif') ? held.then(() => decode.call(this)) : decode.call(this);
    };
  });
  const art: string[] = [];
  page.on('request', request => {
    if (request.resourceType() === 'image') {
      art.push(new URL(request.url()).pathname);
    }
  });
  const avif = readFileSync('tests/fixtures/lighthouse/card-images/XS.avif');
  const png = readFileSync('static/img/substitute.png');
  await page.route('**/card-images/**/*.avif', route => route.fulfill({ body: avif, contentType: 'image/avif' }));
  await page.route('**/thumbnails/**', route => route.fulfill({ body: png, contentType: 'image/png' }));
  await page.goto('/cards');
  await page.getByRole('radio', { name: 'List' }).click();
  const anchor = page.locator('.card-hover-anchor').first();
  // The preload starts on mouseenter; the preview mounts after the dwell, once the check has answered.
  await anchor.hover();
  const img = page.locator('.card-hover-preview img');
  await expect(img).toHaveAttribute('src', /_R_EN_XS\.avif$/);
  const [, set, number] =
    /\/card-images\/([^/]+)\/[^_]+_([^_]+)_R_EN_XS\.avif$/.exec((await img.getAttribute('src')) ?? '') ?? [];
  expect(set).toBeTruthy();
  expect(art).not.toContain(`/thumbnails/xs/${set}/${number}`);
});

test('reused card art hides a failed source instead of showing it', async ({ page }) => {
  // The hero keeps one <img> and hands it the printing picked. When that
  // printing's first source fails, the element drops the old art for a broken
  // image, so it has to go back to hidden until the retry lands.
  await page.addInitScript(() => sessionStorage.setItem('cm:r2CardImagesAvif', '0'));
  let picked = false;
  let failed = false;
  await page.route('**/thumbnails/**', route => {
    if (!picked || !/\/thumbnails\/(lg|sm)\//.test(route.request().url())) {
      return route.fulfill({
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="274" height="381"/>'
      });
    }
    // The picked printing's first source fails; its retry stays held open.
    if (failed) {
      return undefined;
    }
    failed = true;
    return route.fulfill({ status: 404, body: '' });
  });
  await page.goto('/cards/MEG/114');
  const hero = page.locator('.card-image-real img');
  await expect(hero).toHaveAttribute('data-loaded', '');
  const first = await hero.getAttribute('src');
  const element = await hero.elementHandle();
  picked = true;
  await page.locator('.ps-frame').nth(1).click();
  await expect(hero).toHaveAttribute('src', /\/thumbnails\/sm\//);
  expect(await hero.getAttribute('src')).not.toBe(first);
  expect(await hero.evaluate((img, was) => img === was, element)).toBe(true);
  await expect(hero).not.toHaveAttribute('data-loaded', '');
  await expect(hero).toHaveCSS('opacity', '0');
});
