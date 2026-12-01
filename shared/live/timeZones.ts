/**
 * The time zone of an RK9 venue, read from the event list's venue cell:
 * `Gdansk, PL`, `South Brisbane, AU`, `Olinda, Pernambuco, BR`.
 *
 * A country with one zone maps by its code. A country with several keeps the
 * cities that have hosted a regional or an international, matched anywhere in
 * the venue so a suburb or state RK9 adds still finds its city; any other city
 * there gets the country's most-used zone.
 *
 * Isomorphic — no environment-specific dependencies.
 * @module shared/live/timeZones
 */

const COUNTRY_ZONES: Readonly<Record<string, string>> = {
  AR: 'America/Argentina/Buenos_Aires',
  AT: 'Europe/Vienna',
  BE: 'Europe/Brussels',
  CH: 'Europe/Zurich',
  CL: 'America/Santiago',
  CO: 'America/Bogota',
  CZ: 'Europe/Prague',
  DE: 'Europe/Berlin',
  DK: 'Europe/Copenhagen',
  ES: 'Europe/Madrid',
  FI: 'Europe/Helsinki',
  FR: 'Europe/Paris',
  GB: 'Europe/London',
  IE: 'Europe/Dublin',
  IT: 'Europe/Rome',
  JP: 'Asia/Tokyo',
  NL: 'Europe/Amsterdam',
  NO: 'Europe/Oslo',
  NZ: 'Pacific/Auckland',
  PE: 'America/Lima',
  PL: 'Europe/Warsaw',
  PT: 'Europe/Lisbon',
  SE: 'Europe/Stockholm',
  SG: 'Asia/Singapore',
  UK: 'Europe/London'
};

/** City keys are lower case without accents; the first zone is the country's fallback. */
const CITY_ZONES: Readonly<Record<string, readonly [fallback: string, cities: Readonly<Record<string, string>>]>> = {
  US: [
    'America/New_York',
    {
      anaheim: 'America/Los_Angeles',
      'las vegas': 'America/Los_Angeles',
      'los angeles': 'America/Los_Angeles',
      portland: 'America/Los_Angeles',
      sacramento: 'America/Los_Angeles',
      'san francisco': 'America/Los_Angeles',
      seattle: 'America/Los_Angeles',
      houston: 'America/Chicago',
      milwaukee: 'America/Chicago',
      'new orleans': 'America/Chicago',
      'san antonio': 'America/Chicago'
    }
  ],
  CA: ['America/Toronto', { vancouver: 'America/Vancouver' }],
  AU: [
    'Australia/Sydney',
    {
      brisbane: 'Australia/Brisbane',
      melbourne: 'Australia/Melbourne',
      'south wharf': 'Australia/Melbourne',
      perth: 'Australia/Perth'
    }
  ],
  BR: ['America/Sao_Paulo', { fortaleza: 'America/Fortaleza', olinda: 'America/Recife', recife: 'America/Recife' }],
  MX: ['America/Mexico_City', { merida: 'America/Merida', monterrey: 'America/Monterrey' }]
};

/** `São Paulo` → `sao paulo`. */
function plain(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();
}

/** The venue's IANA zone, or undefined for an empty venue or a country not listed. */
export function venueTimeZone(venue: string): string | undefined {
  const at = venue.lastIndexOf(',');
  const country = venue
    .slice(at + 1)
    .trim()
    .toUpperCase();
  const cities = CITY_ZONES[country];
  if (!cities) {
    return COUNTRY_ZONES[country];
  }
  const place = plain(venue.slice(0, Math.max(at, 0)));
  return Object.entries(cities[1]).find(([city]) => place.includes(city))?.[1] ?? cities[0];
}
