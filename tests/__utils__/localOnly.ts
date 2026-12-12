import type { Route } from '@playwright/test';

/**
 * A route handler that keeps a page on the local fixtures: images become a blank SVG and any
 * other host throws, so broken fixture wiring fails loudly instead of reaching production.
 * @param upcoming - Answer the upcoming-events API with a 503 instead of the local server
 */
export function localOnly(upcoming = true) {
  return (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.resourceType() === 'image') {
      return route.fulfill({
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>'
      });
    }
    if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') {
      throw new Error(`page requested external resource: ${url.href}`);
    }
    if (upcoming && url.pathname === '/api/limitless/upcoming') {
      return route.fulfill({ status: 503, body: 'Unavailable in route fixtures' });
    }
    return route.continue();
  };
}
