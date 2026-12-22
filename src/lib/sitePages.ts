/** A page or tool search can name; `words` are others people use for it. */
interface SitePage {
  href: string;
  name: string;
  words?: string;
}

/** Social Graphics is left out on purpose: an internal export tool, open to anyone with its link. */
export const SITE_PAGES: readonly SitePage[] = [
  { href: '/cards', name: 'Cards' },
  { href: '/archetypes', name: 'Archetypes', words: 'decks lists decklists' },
  { href: '/trends', name: 'Trends' },
  { href: '/players', name: 'Players' },
  { href: '/players/compare', name: 'Compare Players', words: 'head to head' },
  { href: '/tools', name: 'Tools' },
  {
    href: '/tools/event-locator',
    name: 'Event Locator',
    words: 'events locals league cups challenges prereleases'
  },
  { href: '/host', name: 'Run an Event', words: 'tom swiss pairings' },
  { href: '/tools/draft', name: 'Draft', words: 'fantasy' },
  { href: '/tools/tier-list', name: 'Tier List Maker', words: 'tierlist' },
  { href: '/tools/deck-box-labels', name: 'Deck Box Label Maker' },
  { href: '/tools/card-wall', name: 'Card Wall', words: 'gif' },
  { href: '/tools/meta-binder', name: 'Meta Binder', words: 'collection' },
  { href: '/tools/pack-ev', name: 'Pack EV', words: 'opening boosters' },
  { href: '/tools/set-impact', name: 'Set Impact' },
  { href: '/tools/earnings', name: 'Earnings', words: 'prize money' },
  { href: '/tools/in-loving-memory', name: 'In Loving Memory', words: 'rotated decks' },
  { href: '/about', name: 'About' },
  { href: '/feedback', name: 'Feedback', words: 'contact' }
];
