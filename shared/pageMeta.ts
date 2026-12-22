/**
 * Each page's title, description and link-preview tags.
 *
 * Preview bots run no JavaScript, so these are in the HTML the server sends: vite.config.ts writes
 * a file for each page in {@link PAGES}, and the card, archetype and player Functions fill in the
 * app shell's. The pages set the same titles for in-app navigation.
 *
 * A page's address goes without `?scope=` or a second spelling. The home, cards and archetypes lists
 * are the exception: each scope is a page of its own, and a static file can't see which one was asked
 * for, so those three declare no address here and the app adds it (src/components/AfterBoot.tsx).
 * @module shared/pageMeta
 */

export const SITE_ORIGIN = 'https://ciphermaniac.com';

const SUFFIX = ' | Ciphermaniac';
const HOME_TITLE = 'Ciphermaniac | Pokémon TCG decks, cards, and matchups';

export interface PageMeta {
  title: string;
  description?: string;
  /** The page's one address, when the server knows it. */
  path?: string;
  /** Leave the page out of search engines. */
  noindex?: boolean;
}

/** The pages whose title never varies, by path. The sitemap lists every one without `noindex`. */
export const PAGES: Readonly<Record<string, Omit<PageMeta, 'path'>>> = {
  '/': {
    title: HOME_TITLE,
    description:
      'What people are playing in the Pokémon TCG: deck shares, card play rates, matchups, and results from majors.'
  },
  '/cards': {
    title: 'Most played Pokémon TCG cards | Ciphermaniac',
    description: 'Pokémon TCG cards ranked by how many tournament decks play them, with copy counts and prices.'
  },
  '/archetypes': {
    title: 'Pokémon TCG meta: most played decks | Ciphermaniac',
    description: 'Pokémon TCG decks ranked by their share of tournament play, with win rates.'
  },
  '/trends': {
    title: 'Pokémon TCG deck and card price trends | Ciphermaniac',
    description: 'How Pokémon TCG deck shares and card prices are changing.'
  },
  '/players': {
    title: 'Pokémon TCG player rankings | Ciphermaniac',
    description: 'Pokémon TCG players ranked by results at majors, with records, Day 2s, and top cuts.'
  },
  '/players/compare': {
    title: 'Compare Pokémon TCG players | Ciphermaniac',
    description: "Two Pokémon TCG players' results at majors, side by side."
  },
  '/tools': {
    title: 'Pokémon TCG tools | Ciphermaniac',
    description: 'Event Locator, Tier List Maker, Deck Box Label Maker, and other Pokémon TCG tools.'
  },
  '/tools/event-locator': {
    title: 'Pokémon TCG event locator: Cups, Challenges, and prereleases | Ciphermaniac',
    description: 'Find League Cups, Challenges, prereleases, and locals near you, on a map.'
  },
  '/tools/tier-list': {
    title: 'Pokémon TCG tier list maker | Ciphermaniac',
    description: 'Rank Pokémon TCG decks, card arts, or formats, then save the tier list as an image.'
  },
  '/tools/deck-box-labels': {
    title: 'Deck box label maker for thermal printers | Ciphermaniac',
    description: 'Design a Pokémon TCG deck box label and print it on a thermal label printer.'
  },
  '/tools/pack-ev': {
    title: 'Pokémon TCG pack EV by set | Ciphermaniac',
    description: 'Compare what an average Pokémon TCG pack holds with its market price, then open simulated packs.'
  },
  '/tools/draft': {
    title: 'Pokémon TCG regional draft | Ciphermaniac',
    description: 'Pick decks, cards, players, and matches at a Pokémon TCG regional, with play money.'
  },
  '/tools/meta-binder': {
    title: 'Pokémon TCG meta binder | Ciphermaniac',
    description: 'Work out which cards you need to own to build the Pokémon TCG decks people are playing.'
  },
  '/tools/card-wall': {
    title: 'Pokémon TCG card wall | Ciphermaniac',
    description:
      'Scroll the cards defining the Pokémon TCG format past each other, and save the loop as a GIF or a video.'
  },
  '/tools/earnings': {
    title: 'Pokémon TCG player earnings | Ciphermaniac',
    description: 'Pokémon TCG players ranked by prize money, across a career or inside a single season.'
  },
  '/tools/set-impact': {
    title: 'Pokémon TCG set impact | Ciphermaniac',
    description: 'How much of every major each Pokémon TCG set supplied over its time in Standard.'
  },
  '/tools/in-loving-memory': {
    title: 'In Loving Memory: rotated Pokémon TCG decks | Ciphermaniac',
    description: 'Every Day 2 decklist from rotated Pokémon TCG archetypes.'
  },
  '/about': {
    title: 'About | Ciphermaniac',
    description: 'Who makes Ciphermaniac, and where its Pokémon TCG data comes from.'
  },
  '/feedback': {
    title: 'Feedback | Ciphermaniac',
    description: 'Report a bug or send a suggestion.'
  },
  // Reachable by link, but not for an index: an internal export tool, and a step of signing in.
  '/tools/social-graphics': {
    title: 'Social Graphics | Ciphermaniac',
    description: 'Pokémon TCG tournament graphics.',
    noindex: true
  },
  '/welcome': {
    title: 'Set up your account | Ciphermaniac',
    description: 'Set up your Ciphermaniac account.',
    noindex: true
  }
};

/** Old addresses the app sends on to another page (src/main.tsx). Each is served with that page's tags. */
export const ALIASES: Readonly<Record<string, string>> = {
  '/events': '/tools/event-locator',
  '/events/locator': '/tools/event-locator',
  '/standings': '/players',
  '/toys': '/tools',
  '/toys/social-graphics': '/tools/social-graphics',
  '/toys/in-loving-memory': '/tools/in-loving-memory'
};

/** Lists where `?scope=` opens a page of its own rather than another view of one. */
export const SCOPED_LISTS: readonly string[] = ['/', '/cards', '/archetypes'];

/** One of {@link PAGES}, with its address when it has only one. */
export function staticPage(path: string): PageMeta {
  const page = PAGES[path];
  return page.noindex || SCOPED_LISTS.includes(path) ? page : { ...page, path };
}

/** @param scope - A major's or format's name, or false for the online meta */
export function homeTitle(scope: string | false): string {
  return scope ? `${scope}: Pokémon TCG results${SUFFIX}` : HOME_TITLE;
}

/** @param name - The card's name, or null while it isn't known */
export function cardTitle(name: string | null, set: string, number: string): string {
  return `${name ? `${name} (${set} ${number}) play rate and decks` : `${set} ${number}`}${SUFFIX}`;
}

/** @param label - The archetype's display name, or null when there is no such archetype to show */
export function archetypeTitle(label: string | null): string {
  return `${label ? `${label} deck: lists, cards, and matchups` : 'Not found'}${SUFFIX}`;
}

export function playerTitle(name: string | null): string {
  return `${name ? `${name}: Pokémon TCG results and decks` : 'Player'}${SUFFIX}`;
}

/** A page whose data the server didn't find: named for its address, and saying nothing more. */
export function unnamedPage(name: string): PageMeta {
  return { title: `${name}${SUFFIX}` };
}

export function cardPage(name: string, set: string, number: string): PageMeta {
  return {
    title: cardTitle(name, set, number),
    description: `How often ${name} is played in the Pokémon TCG, which decks play it, and every printing.`
  };
}

/** @param name - The deck's name in the data, underscores and all */
export function archetypePage(name: string, label: string): PageMeta {
  return {
    path: `/archetypes/${encodeURIComponent(name)}`,
    title: archetypeTitle(label),
    description: `${label} decks in the Pokémon TCG: which cards they play, how many copies, recent lists, and matchups.`
  };
}

export function playerPage(id: string, name: string): PageMeta {
  return {
    path: `/players/${id}`,
    title: playerTitle(name),
    description: `${name}'s finishes, decks, and matchups at Pokémon TCG majors.`
  };
}

/**
 * The preview image for a page. Every page shows the brand image; a card's or deck's own image
 * plugs in here, by its address (`/cards/PRE/073`, `/archetypes/Dragapult`).
 */
function previewImage(_path: string | undefined): string {
  return `${SITE_ORIGIN}/img/preview.jpg`;
}

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, character => ENTITIES[character]);
}

/** Google's preferred source for the site's name in results; home only. */
const WEBSITE = JSON.stringify({
  '@context': 'https://schema.org',
  '@type': 'WebSite',
  name: 'Ciphermaniac',
  url: `${SITE_ORIGIN}/`
});

function headTags({ title, description, path, noindex }: PageMeta): string {
  const meta = (key: 'name' | 'property', name: string, content: string) =>
    `<meta ${key}="${name}" content="${escapeHtml(content)}">`;
  return [
    `<title>${escapeHtml(title)}</title>`,
    ...(description ? [meta('name', 'description', description), meta('property', 'og:description', description)] : []),
    ...(path ? [`<link rel="canonical" href="${escapeHtml(SITE_ORIGIN + path)}">`] : []),
    ...(noindex ? [meta('name', 'robots', 'noindex')] : []),
    meta('property', 'og:site_name', 'Ciphermaniac'),
    meta('property', 'og:type', 'website'),
    meta('property', 'og:title', title.replace(SUFFIX, '')),
    meta('property', 'og:image', previewImage(path)),
    meta('property', 'og:image:type', 'image/jpeg'),
    meta('property', 'og:image:width', '1200'),
    meta('property', 'og:image:height', '630'),
    meta('name', 'twitter:card', 'summary_large_image'),
    ...(title === HOME_TITLE ? [`<script type="application/ld+json">${WEBSITE}</script>`] : [])
  ].join('\n  ');
}

const REGION = /<!--page-->[\s\S]*?<!--\/page-->/;

/** The document with `page`'s tags in place of whichever page's it was built with. */
export function withPageMeta(html: string, page: PageMeta): string {
  return html.replace(REGION, () => `<!--page-->\n  ${headTags(page)}\n  <!--/page-->`);
}
