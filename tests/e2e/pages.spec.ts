/**
 * Opens every page once at phone and desktop size. The commit hook runs this
 * file on its own, so keep it to seconds; behavior belongs in the other specs.
 */

import { expect, type Page, test } from '@playwright/test';
import { localOnly } from '../__utils__/localOnly.ts';

/** Each page's address, and text that shows only once it has rendered its content. */
const pages: Record<string, string | RegExp> = {
  '/': 'Mega Excadrill',
  '/cards': "Lillie's Determination",
  '/cards/MEG/114': 'Copies per deck',
  '/archetypes': 'Mega Excadrill',
  '/archetypes/Dragapult': 'Typical list',
  '/trends': 'avg over',
  '/players': 'Gabriel Smart',
  '/players/1272': 'New Orleans Internationals',
  '/players/compare': 'Choose two players.',
  '/live/testcup-2027': 'Ada Lovelace',
  '/live/testcup-2027/player/jose-nunez--mx': 'José Núñez',
  '/tools': 'Tier List Maker',
  '/tools/event-locator': 'Listings from Pokedata',
  '/tools/social-graphics': /Boss's Orders|built for desktop/,
  '/tools/in-loving-memory': 'Every Day-2 decklist',
  '/tools/deck-box-labels': /^Subtitle$|built for desktop/,
  '/tools/meta-binder': 'Frequent Supporters',
  '/tools/card-wall': 'Shuffle',
  '/tools/tier-list': 'Unranked',
  '/tools/earnings': 'Tord Reklev',
  '/tools/pack-ev': 'Twilight Masquerade',
  '/tools/set-impact': 'Sword & Shield',
  '/tools/draft': 'Leaderboard',
  '/welcome': 'Set up your account',
  '/about': 'Howdy',
  '/feedback': 'Something to say',
  '/no-such-page': 'Back to home'
};

/** Pages the fixtures hold no data for, which keep their loading state. */
const withoutData = ['/tools/draft', '/tools/in-loving-memory'];

/** The fixtures publish no online trends, so the chart gets its own. */
const trends = {
  trendReport: {
    series: [
      {
        base: 'Dragapult',
        displayName: 'Dragapult',
        avgShare: 25,
        timeline: [
          { date: '2026-09-01', share: 20 },
          { date: '2026-09-02', share: 30 }
        ]
      }
    ]
  },
  cardTrends: { rising: [], falling: [] }
};

/**
 * What runs past the side of the screen: the document itself, or anything
 * visible in `main`, which clips its overflow and so never scrolls. Content
 * inside its own scrolling or clipping box is fine.
 */
function pastTheEdge(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const root = document.documentElement;
    const clipped = (element: Element): boolean => {
      const parent = element.parentElement;
      return (
        parent !== null &&
        parent.tagName !== 'MAIN' &&
        (getComputedStyle(parent).overflowX !== 'visible' || clipped(parent))
      );
    };
    const outside = [...document.querySelectorAll('main *')].filter(element => {
      const { left, right, width } = element.getBoundingClientRect();
      return (
        width > 1 &&
        (left < -1 || right > root.clientWidth + 1) &&
        element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
        !clipped(element)
      );
    });
    const found = outside.map(element => `${element.tagName.toLowerCase()}.${element.getAttribute('class')}`);
    return root.scrollWidth > root.clientWidth ? ['the document', ...found] : found;
  });
}

// The hook runs this beside every other check, so a page may be slow to open.
const patient = expect.configure({ timeout: 20_000 });

for (const [size, viewport] of Object.entries({
  phone: { width: 390, height: 844 },
  desktop: { width: 1280, height: 800 }
})) {
  test.describe(size, () => {
    test.describe.configure({ mode: 'parallel', timeout: 90_000 });
    test.use({ viewport });

    for (const [path, text] of Object.entries(pages)) {
      test(`${path} shows its content without errors`, async ({ page }) => {
        const errors: string[] = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.route('**/*', localOnly());
        if (path === '/trends') {
          await page.route('**/trends.json', route => route.fulfill({ json: trends }));
        }
        await page.goto(path);
        await patient(page.locator('main').getByText(text).filter({ visible: true }).first()).toBeVisible();
        if (!withoutData.includes(path)) {
          await patient(page.locator('main .skeleton')).toHaveCount(0);
        }
        // Errors from work the page starts after its content shows, such as a canvas preview.
        await page.waitForTimeout(800);
        await patient(page.locator('main .error-fallback')).toHaveCount(0);
        expect(await pastTheEdge(page), 'past the side of the screen').toEqual([]);
        expect(errors, 'uncaught page errors').toEqual([]);
      });
    }
  });
}
