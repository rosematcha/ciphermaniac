import { expect, type Page } from '@playwright/test';

/** Measured against the viewport set, not `window.innerWidth`: a phone zooms out to fit wide content, so that grows too. */
export async function expectNoSidewaysScroll(page: Page): Promise<void> {
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width, 'page width in px').toBeLessThanOrEqual(page.viewportSize()!.width);
}
