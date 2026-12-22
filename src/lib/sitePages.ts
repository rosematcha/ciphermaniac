/** A page search can name; `words` are others people use for it. */
interface SitePage {
  href: string;
  name: string;
  words?: string;
}

/** A tool, with the line the Tools page says about it. */
export interface Tool extends SitePage {
  desc: string;
}

export interface ToolGroup {
  name: string;
  /** The first leads the group, large and with a picture (see pages/ToolsPage). */
  tools: readonly [Tool, ...Tool[]];
}

/**
 * Every tool, as the Tools page and search list them. Social Graphics is left out on purpose: an
 * internal export tool, open to anyone with its link, that also stays out of the sitemap and the
 * crawlers (static/robots.txt).
 */
export const TOOL_GROUPS: readonly ToolGroup[] = [
  {
    name: 'Make',
    tools: [
      {
        href: '/tools/tier-list',
        name: 'Tier List Maker',
        desc: "Rank an event's archetypes, or one card's distinct arts, and save it as an image",
        words: 'tierlist'
      },
      {
        href: '/tools/deck-box-labels',
        name: 'Deck Box Label Maker',
        desc: 'Design a deck box label and print it on a thermal label printer'
      },
      {
        href: '/tools/card-wall',
        name: 'Card Wall',
        desc: 'Scroll the cards defining the format past each other, and save the loop as a GIF or a video',
        words: 'gif'
      }
    ]
  },
  {
    name: 'Events',
    tools: [
      {
        href: '/tools/event-locator',
        name: 'Event Locator',
        desc: 'Find League Cups, Challenges, prereleases and locals near you, on a map',
        words: 'events locals league cups challenges prereleases'
      },
      {
        href: '/host',
        name: 'Run an Event',
        desc: 'Pair a Swiss event, or follow one run in TOM',
        words: 'tom swiss pairings'
      },
      {
        href: '/tools/draft',
        name: 'Draft',
        desc: 'Pick decks, cards, players and matches at a regional, with play money',
        words: 'fantasy'
      }
    ]
  },
  {
    name: 'Data',
    tools: [
      {
        href: '/tools/pack-ev',
        name: 'Pack EV',
        desc: 'Weigh what a pack holds against what the sealed product costs, then rip a few',
        words: 'opening boosters'
      },
      {
        href: '/tools/meta-binder',
        name: 'Meta Binder',
        desc: 'Work out which cards you need to own to build the decks people are playing',
        words: 'collection'
      },
      {
        href: '/tools/set-impact',
        name: 'Set Impact',
        desc: 'How much of every major each set supplied over its time in Standard'
      },
      {
        href: '/tools/earnings',
        name: 'Earnings',
        desc: 'Rank players by prize money, across a career or inside a single season',
        words: 'prize money'
      },
      {
        href: '/tools/in-loving-memory',
        name: 'In Loving Memory',
        desc: 'Every Day-2 decklist from rotated archetypes, frozen at the end of their run',
        words: 'rotated decks'
      }
    ]
  }
];

export const SITE_PAGES: readonly SitePage[] = [
  { href: '/cards', name: 'Cards' },
  { href: '/archetypes', name: 'Archetypes', words: 'decks lists decklists' },
  { href: '/trends', name: 'Trends' },
  { href: '/players', name: 'Players' },
  { href: '/players/compare', name: 'Compare Players', words: 'head to head' },
  { href: '/tools', name: 'Tools' },
  ...TOOL_GROUPS.flatMap(group => group.tools),
  { href: '/about', name: 'About' },
  { href: '/feedback', name: 'Feedback', words: 'contact' }
];
