/**
 * Card art for the wall, loaded so it can be drawn to an exportable canvas.
 *
 * An image from another origin taints the canvas and `getImageData` throws,
 * which would kill the GIF export outright. Our R2 copies are asked for with
 * CORS, which keeps the canvas clean, and `/thumbnails` is same-origin.
 *
 * One tier for everything: `sm` is 274px wide, which covers every card size the
 * wall draws except a two-row 1080p stage, where it upscales about 20% — on
 * art that is moving, and usually blurred, that is a better trade than making
 * the page fetch 48 large scans up front.
 * @module src/lib/cardWall/images
 */

import { checkAvif } from '../../components/cardImage/loading';
import { type ArtSource, buildAttempts } from '../../components/cardImage/sources';
import type { WallCard } from './roster';

const cache = new Map<string, Promise<HTMLImageElement | null>>();

/** Stable key for a printing, used to look art up while drawing. */
export function cardKey(card: WallCard): string {
  return `${card.set}::${card.number}`;
}

/** Our copy first where the browser can read it, then `/thumbnails`. */
function load(card: WallCard, source: ArtSource): Promise<HTMLImageElement | null> {
  const key = cardKey(card);
  let pending = cache.get(key);
  if (!pending) {
    pending = new Promise(resolve => {
      const urls = buildAttempts(card.set, card.number, 'sm', source).values();
      const img = new Image();
      const tryNext = () => {
        const { value } = urls.next();
        if (value) {
          img.src = value;
        } else {
          // Null rather than rejecting: one missing scan should leave a gap in
          // the wall, not fail the whole load and blank the stage.
          resolve(null);
        }
      };
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = tryNext;
      tryNext();
    });
    cache.set(key, pending);
  }
  return pending;
}

export type WallImages = Map<string, HTMLImageElement>;

/**
 * Load every roster image, reporting progress as they arrive.
 * @param cards - roster to load
 * @param onProgress - called with (loaded, total) after each settles
 * @returns art by {@link cardKey}, missing entries simply absent
 */
export async function loadWallImages(
  cards: readonly WallCard[],
  onProgress?: (loaded: number, total: number) => void
): Promise<WallImages> {
  const images: WallImages = new Map();
  const source = (await new Promise<boolean>(checkAvif)) ? 'r2' : 'proxy';
  let done = 0;
  await Promise.all(
    cards.map(async card => {
      const img = await load(card, source);
      if (img) {
        images.set(cardKey(card), img);
      }
      done += 1;
      onProgress?.(done, cards.length);
    })
  );
  return images;
}
