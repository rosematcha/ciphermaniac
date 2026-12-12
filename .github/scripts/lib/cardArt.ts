/**
 * The one encode for every card image we host: the English mirror (scripts/convert-card-images.ts)
 * and the fan-translated Japanese mirror (cityLeagues/proxies.ts) both write through it.
 * @module .github/scripts/lib/cardArt
 */
import sharp from 'sharp';

// Measured on 28 cards across all tiers against the WebP q80 it replaced: about 37% smaller and
// higher SSIMULACRA2 on every tier. 4:4:4 is pinned because 4:2:0 smears text on red and pink
// cards; effort 4 scores within about two points of effort 6 at a quarter of the encode time.
const AVIF_OPTIONS = { quality: 55, effort: 4, chromaSubsampling: '4:4:4' } as const;

/**
 * One tier of card art as AVIF.
 * @param png - Source image
 * @param width - Tier width to resize to (never enlarging), or null for a source already cut to it
 */
export function encodeCardArt(png: Uint8Array | ArrayBuffer, width: number | null): Promise<Buffer> {
  const image = sharp(png instanceof ArrayBuffer ? Buffer.from(png) : png);
  const sized = width === null ? image : image.resize({ width, withoutEnlargement: true });
  return sized.avif(AVIF_OPTIONS).toBuffer();
}
