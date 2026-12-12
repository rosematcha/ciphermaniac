/**
 * Where a card's art comes from, and in what order to try.
 *
 * Pure URL construction, split out of CardImage so the source decision can be
 * tested without a browser — an adversarial review pointed out the component
 * had no tests at all, and the `skipR2` opt-out shipped with a gap because of
 * it.
 *
 * Why not hotlink the LimitlessTCG CDN: it sits behind Cloudflare
 * bot-management, which sets a `__cf_bm` cookie scoped to the public suffix
 * `digitaloceanspaces.com`. Browsers reject that cookie, and without the
 * session it establishes, concurrent image loads get 403-challenged — so a page
 * full of card art shows placeholders. The same-origin proxy sidesteps it (the
 * browser talks to us; we fetch the CDN) and its responses are edge-cached.
 * There is deliberately no direct-CDN fallback tier: those requests are doomed
 * in real browsers.
 * @module src/components/cardImage/sources
 */

import { hasPtcgioImages, ptcgioImageUrls, ptcgioSrcset } from '../../utils/ptcgio';
import { R2_ORIGIN } from '../../lib/constants';
import { isJokeArt } from '../../lib/jokeMode';
import { isJapanOnlySet, japaneseSetOf, jpCardImageKey } from '../../../shared/data/japanOnlyCards';

export type CardImageSize = 'xs' | 'sm' | 'lg';

/**
 * Where the first attempt comes from.
 *
 * `r2`: our AVIF re-encodes. `proxy`: the same-origin `/thumbnails` Function.
 * `hotlink`: Limitless's CDN directly, for surfaces that show hundreds of cards
 * nobody plays (the pack opener's bulk pile) — neither our storage nor our
 * Function quota should carry those. Hotlinking was once bot-blocked in real
 * browsers (see the note above), so every mode keeps the proxy chain behind it:
 * a hotlink that gets challenged falls through to the proxy rather than to the
 * placeholder.
 */
export type ArtSource = 'r2' | 'proxy' | 'hotlink';

const LIMITLESS_CDN = 'https://limitlesstcg.nyc3.cdn.digitaloceanspaces.com/tpci';

function cdnTierUrl(setU: string, num: string, size: CardImageSize): string {
  return `${LIMITLESS_CDN}/${setU}/${setU}_${num}_R_EN_${size.toUpperCase()}.png`;
}

/** Rendered width of each tier, for srcset descriptors. */
export const TIER_WIDTH: Record<CardImageSize, number> = { xs: 136, sm: 274, lg: 460 };

/** Bucket prefix for the AVIF re-encodes. Exported for the readiness probe. */
export const R2_CARD_IMAGES = `${R2_ORIGIN}/card-images`;
const THUMBNAILS_PROXY = '/thumbnails';

/**
 * The September 10th arts ship with the bundle rather than the CDN: they are
 * printings that do not exist, so no upstream has a scan. One file, no tiers.
 */
function jokeArtUrl(set: string, number: string | number): string | null {
  const num = String(number);
  return isJokeArt(set, num) ? `/joke-arts/${num}.webp` : null;
}

const TIER_OF = { xs: 'XS', sm: 'SM', lg: 'LG' } as const;

/** The bucket key of one tier of a card's art: what the mirror writes and the browser asks for. */
export function cardImageKey(setU: string, num: string, tier: Uppercase<CardImageSize>): string {
  return `card-images/${setU}/${setU}_${num}_R_EN_${tier}.avif`;
}

function r2TierUrl(setU: string, num: string, size: CardImageSize): string {
  return `${R2_ORIGIN}/${cardImageKey(setU, num, TIER_OF[size])}`;
}

/** Same-origin proxy URL. The Function normalizes the number server-side. */
function thumbTierUrl(setU: string, num: string, size: CardImageSize): string {
  return `${THUMBNAILS_PROXY}/${size}/${setU}/${num}`;
}

const SIZE_CHAINS: Record<CardImageSize, CardImageSize[]> = {
  lg: ['lg', 'sm', 'xs'],
  sm: ['sm', 'xs'],
  xs: ['xs']
};

/**
 * A collector number as Limitless files and our mirror key it: three digits and a lowercase variant
 * suffix (`061`, `182a`), other forms as given (`TG24`). The mirror writes the keys this builds.
 */
export function paddedNumber(number: string | number): string {
  const stripped = String(number).replace(/^0+/, '') || '0';
  const parts = stripped.match(/^(\d+)([A-Za-z]*)$/);
  return parts ? `${parts[1].padStart(3, '0')}${(parts[2] ?? '').toLowerCase()}` : stripped;
}

/** A card's image key stem as the mirror writes it and the ready marker lists it: `SET_NUM`. */
export function imageKey(set: string, number: string | number): string {
  return `${set.toUpperCase()}_${paddedNumber(number)}`;
}

/**
 * Whether a printing's art is on R2, given the bucket's ready marker: every printing mirrored, and
 * this one not among those the mirror could not source.
 */
export function printOnR2From(
  readiness: { prints: boolean; unmirrored: ReadonlySet<string> },
  set: string,
  number: string | number
): boolean {
  return readiness.prints && !readiness.unmirrored.has(imageKey(set, number));
}

const TIER_URLS = { r2: r2TierUrl, hotlink: cdnTierUrl, proxy: thumbTierUrl };

/**
 * Cards with no English print yet (`JP-M6`) show our R2 copy of their
 * fan-translated image from pokemonproxies.com, which the City League source
 * mirrors. It is the only English art these cards have, so CardImage asks for
 * it (source `r2`) whenever the browser decodes AVIF, whatever the `_ready`
 * marker or `skipR2` say: those speak for the English mirror. A print the fan
 * site never covered (a secret rare, a set it skipped) falls through to
 * Limitless's Japanese scan through the proxy, as does every print on a
 * browser without AVIF.
 */
function jpR2TierUrl(setU: string, number: string | number, size: CardImageSize): string {
  return `${R2_ORIGIN}/${jpCardImageKey(japaneseSetOf(setU), String(number), TIER_OF[size])}`;
}

function jpAttempts(setU: string, number: string | number, preferredSize: CardImageSize, source: ArtSource): string[] {
  const num = paddedNumber(number);
  const scans = SIZE_CHAINS[preferredSize].map(size => thumbTierUrl(setU, num, size));
  return source === 'r2' ? [jpR2TierUrl(setU, num, preferredSize), ...scans] : scans;
}

function jpSrcset(setU: string, number: string | number, preferredSize: CardImageSize, source: ArtSource): string {
  const urlFor = source === 'r2' ? jpR2TierUrl : thumbTierUrl;
  const tiers = [...SIZE_CHAINS[preferredSize]].reverse();
  return tiers.map(t => `${urlFor(setU, paddedNumber(number), t)} ${TIER_WIDTH[t]}w`).join(', ');
}

/**
 * srcset over every tier up to (and including) the preferred size, using the
 * padded number form. Only used for the first attempt — if anything 404s we
 * fall back to the plain single-src retry chain, which stays authoritative.
 */
export function buildSrcset(
  set: string,
  number: string | number,
  preferredSize: CardImageSize,
  source: ArtSource
): string {
  const setU = String(set).toUpperCase();
  const joke = jokeArtUrl(setU, number);
  if (joke) {
    return `${joke} ${TIER_WIDTH.lg}w`;
  }
  if (isJapanOnlySet(setU)) {
    return jpSrcset(setU, number, preferredSize, source);
  }
  const num = paddedNumber(number);
  // Vintage sets come from pokemontcg.io (see utils/ptcgio.ts) unless the R2
  // mirror, which re-encodes them into the Limitless tiers, is in play.
  if (hasPtcgioImages(setU) && source !== 'r2') {
    return ptcgioSrcset(setU, num) ?? '';
  }
  const tiers = [...SIZE_CHAINS[preferredSize]].reverse();
  // R2 AVIF when ready, the CDN when the caller asked to hotlink, else the
  // same-origin proxy. A failed srcset pick drops to the attempt chain, which
  // still ends at the proxy.
  const urlFor = TIER_URLS[source];
  return tiers.map(t => `${urlFor(setU, num, t)} ${TIER_WIDTH[t]}w`).join(', ');
}

export function buildAttempts(
  set: string,
  number: string | number,
  preferredSize: CardImageSize,
  source: ArtSource
): string[] {
  const setU = String(set).toUpperCase();
  const joke = jokeArtUrl(setU, number);
  if (joke) {
    return [joke];
  }
  if (isJapanOnlySet(setU)) {
    return jpAttempts(setU, number, preferredSize, source);
  }
  const padded = paddedNumber(number);
  // 0. Vintage sets (DP era and older, POP, XY promos): Limitless's CDN has no
  //    scans, so its proxy tiers would only 404. The R2 mirror re-encodes them
  //    from pokemontcg.io, so its AVIF leads when R2 is in play; pokemontcg.io
  //    itself backs it for prints the mirror has not seen.
  if (hasPtcgioImages(setU)) {
    const ptcgio = ptcgioImageUrls(setU, padded, preferredSize);
    return source === 'r2' ? [r2TierUrl(setU, padded, preferredSize), ...ptcgio] : ptcgio;
  }

  const urls = SIZE_CHAINS[preferredSize].map(size => thumbTierUrl(setU, padded, size));
  // 1. R2 AVIF (preferred tier) when the pipeline has run — lightest, our domain.
  //    Or the CDN itself, when the caller hotlinks: no storage, no Function.
  if (source !== 'proxy') {
    urls.unshift(TIER_URLS[source](setU, padded, preferredSize));
  }
  return urls;
}
