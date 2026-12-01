/**
 * Venue time zones: by country where it has one zone, by city where it has
 * several, with the country's most-used zone for a city not listed.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { venueTimeZone } from '../../shared/live/timeZones.ts';

test('venues as RK9 prints them map to their zone', () => {
  const venues = {
    'Gdańsk, PL': 'Europe/Warsaw',
    'Birmingham, UK': 'Europe/London',
    'South Brisbane, AU': 'Australia/Brisbane',
    'South Wharf, AU': 'Australia/Melbourne',
    'Las Vegas, US': 'America/Los_Angeles',
    'New Orleans, US': 'America/Chicago',
    'Mérida, Yuc., MX': 'America/Merida',
    'Olinda, Pernambuco, BR': 'America/Recife',
    'Vancouver, CA': 'America/Vancouver'
  };
  assert.deepEqual(
    Object.keys(venues).map(venue => venueTimeZone(venue)),
    Object.values(venues)
  );
});

test("a city not listed takes its country's most-used zone; no venue or an unlisted country has none", () => {
  assert.equal(venueTimeZone('Somewhere, US'), 'America/New_York');
  assert.equal(venueTimeZone('Heroica Puebla de Zaragoza, Puebla, MX'), 'America/Mexico_City');
  assert.equal(venueTimeZone(''), undefined);
  assert.equal(venueTimeZone('Reykjavik, IS'), undefined);
});
