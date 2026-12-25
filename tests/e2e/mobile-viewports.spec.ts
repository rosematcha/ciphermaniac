import { expect, test } from '@playwright/test';
import { encodeSlimIndex } from '../../shared/playerTypes';
import { expectNoSidewaysScroll } from '../__utils__/noSidewaysScroll.ts';

test.describe('narrow mobile viewport @mobileOnly', () => {
  test.describe.configure({ mode: 'parallel' });
  test.use({ viewport: { width: 384, height: 832 }, hasTouch: true });

  // The other main pages are measured with their accessibility checks in routes.spec.ts.
  test('/tools/tier-list stays inside the viewport', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('/tools/tier-list', { waitUntil: 'load' });
    await expect(page.locator('.tl-item').first()).toBeVisible();
    await expectNoSidewaysScroll(page);
    expect(errors).toEqual([]);
  });

  test('archetype tabs signal hidden content', async ({ page }) => {
    await page.goto('/archetypes/Dragapult', { waitUntil: 'load' });
    const tabs = page.locator('.tabs');
    await expect(tabs.locator('button').first()).toBeVisible();
    await tabs.evaluate(element => element.setAttribute('style', 'max-width: 180px'));
    await expect
      .poll(() =>
        tabs.evaluate(element => ({
          overflows: element.scrollWidth > element.clientWidth + 1,
          hasFade: element.classList.contains('fade-r') || element.classList.contains('fade-l')
        }))
      )
      .toEqual({ overflows: true, hasFade: true });
  });

  test('printings scroll in one row that opens on the page print', async ({ page }) => {
    // Boss's Orders has 13 printings; MEG 114 is the 11th.
    await page.goto('/cards/MEG/114', { waitUntil: 'load' });
    const row = page.locator('.ps-frames');
    await expect(row.locator('.ps-frame')).toHaveCount(13);
    await expect
      .poll(() =>
        row.evaluate(element => {
          const box = element.getBoundingClientRect();
          const frames = [...element.children].map(child => child.getBoundingClientRect());
          const page = frames[10];
          return {
            oneRow: new Set(frames.map(frame => Math.round(frame.top))).size === 1,
            pageInView: page.left >= box.left && page.right <= box.right,
            feathered: element.classList.contains('is-feathered')
          };
        })
      )
      .toEqual({ oneRow: true, pageInView: true, feathered: true });
  });

  test('visible controls clear the 44px touch target minimum', async ({ page }) => {
    const players = Array.from({ length: 60 }, (_, i) => ({
      playerId: `p${i}`,
      name: `Player ${i}`,
      eventCount: 10,
      day2s: 60 - i,
      wins: 0,
      losses: 0,
      topCuts: 0,
      tournamentWins: 0
    }));
    await page.route('**/index-slim.json', route => route.fulfill({ json: encodeSlimIndex(players) }));
    for (const [route, selectors] of [
      ['/cards', ['.gsearch-trigger', '.t-selector-trigger', '.chip']],
      ['/players', ['.pagination button']]
    ] as const) {
      await page.goto(route, { waitUntil: 'load' });
      for (const selector of selectors) {
        const controls = page.locator(selector);
        await expect(controls.first()).toBeVisible();
        const heights = await controls.evaluateAll(elements =>
          elements
            .filter(element => element.getBoundingClientRect().width > 0)
            .slice(0, 5)
            .map(element => Math.round(element.getBoundingClientRect().height))
        );
        expect(heights.length, `${selector} has no visible controls on ${route}`).toBeGreaterThan(0);
        for (const height of heights) {
          expect(height, `${selector} is ${height}px tall on ${route}`).toBeGreaterThanOrEqual(44);
        }
      }
    }
  });
});
