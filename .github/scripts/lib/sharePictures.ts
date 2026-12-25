/**
 * Which picture each card and deck page shares, and the drawing of it: the top of the printed card,
 * with its share of online decks beside it when that is strong.
 * @module .github/scripts/lib/sharePictures
 */
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import sharp, { type OverlayOptions } from 'sharp';
import { paddedNumber } from '../../../src/components/cardImage/sources';
import { cardRouteKey } from '../../../shared/data/canonicalCardRoute';
import { cardPictureId, deckPictureId } from '../../../shared/sharePictures';

/** Bump when the drawing changes, so every picture is redrawn at a new address. */
const LAYOUT = 1;
const WIDTH = 1200;
const HEIGHT = 630;
const GROUND = '#1c1d1b';
const GAP = 6;
const ART_WIDTH = 640;
const TEXT_LEFT = ART_WIDTH + 64;

/** Percent of online decks a page needs before its picture says so; a top deck is only about 8%. */
const CARD_FLOOR = 5;
const DECK_FLOOR = 1;

/** The days a number covers, as the picture words them, and the month they end in, `2026-12`. */
export interface Window {
  days: string;
  month: string;
}

export interface Picture {
  /** The cards whose art it shows, `SET/NUMBER`: one, or two side by side. */
  art: string[];
  /** The big number, and the days it covers. */
  share?: { percent: string } & Window;
}

/** A page's pictures in order of preference: the number when it has one, then the plain art. */
export interface PagePictures {
  id: string;
  pictures: Picture[];
}

/** By month, not day: the days move daily, so a picture whose number holds is redrawn once a month. */
export function pictureVersion({ art, share }: Picture): string {
  return createHash('sha256')
    .update(JSON.stringify([LAYOUT, art, share ? [share.percent, share.month] : null]))
    .digest('hex')
    .slice(0, 10);
}

/** `8–21 December`, or `25 November – 8 December`. The window's end is the midnight after its last day. */
export function windowDays(meta: { windowStart: string; windowEnd: string }): Window {
  const start = new Date(meta.windowStart);
  const end = new Date(Date.parse(meta.windowEnd) - 1);
  const month = (date: Date) => date.toLocaleDateString('en-GB', { month: 'long', timeZone: 'UTC' });
  const to = `${end.getUTCDate()} ${month(end)}`;
  const days =
    month(start) === month(end) ? `${start.getUTCDate()}–${to}` : `${start.getUTCDate()} ${month(start)} – ${to}`;
  return { days, month: end.toISOString().slice(0, 7) };
}

/** A card as our art and its sources file it. */
function artOf(set: string, number: string): string {
  return `${set.toUpperCase()}/${paddedNumber(number)}`;
}

function choose(art: string[], percent: number, floor: number, window: Window): Picture[] {
  const plain = { art };
  return percent >= floor ? [{ art, share: { percent: `${Math.round(percent)}%`, ...window } }, plain] : [plain];
}

export interface OnlineMeta {
  window: Window;
  items: ReadonlyArray<{ set?: string; number?: string | number; pct: number }>;
}

/**
 * Every card with a page of its own.
 * @param cards - `SET::NUMBER` of every card any report holds
 * @param aliases - Route keys ({@link cardRouteKey}) of the printings that redirect to another
 */
export function cardPictures(cards: string[], aliases: ReadonlySet<string>, online: OnlineMeta): PagePictures[] {
  const percents = new Map(online.items.map(item => [cardPictureId(item.set ?? '', String(item.number)), item.pct]));
  return cards
    .map(card => card.split('::'))
    .filter(([set, number]) => !aliases.has(cardRouteKey(set, number)))
    .map(([set, number]) => {
      const id = cardPictureId(set, number);
      return { id, pictures: choose([artOf(set, number)], percents.get(id) ?? 0, CARD_FLOOR, online.window) };
    });
}

export interface DeckEntry {
  name: string;
  percent: number;
  thumbnails?: string[];
}

/** Every deck any report names, pictured as the first report that has art for it does; online is first. */
export function deckPictures(online: DeckEntry[], others: DeckEntry[], window: Window): PagePictures[] {
  const decks = new Map<string, PagePictures>();
  for (const [index, { name, percent, thumbnails = [] }] of [...online, ...others].entries()) {
    const id = deckPictureId(name);
    const art = thumbnails.slice(0, 2).map(card => artOf(...(card.split('/') as [string, string])));
    if (art.length > 0 && !decks.has(id)) {
      decks.set(id, { id, pictures: choose(art, index < online.length ? percent * 100 : 0, DECK_FLOOR, window) });
    }
  }
  return [...decks.values()];
}

/** The top of a printed card, inset past its rounded corners and cut to a slot. */
async function cardTop(art: Buffer, width: number, height: number): Promise<Buffer> {
  const { width: w, height: h } = await sharp(art).metadata();
  const left = Math.round(w * 0.022);
  const top = Math.round(h * 0.016);
  const cut = w - 2 * left;
  return (
    sharp(art)
      .flatten({ background: GROUND })
      .extract({ left, top, width: cut, height: Math.min(Math.round((cut * height) / width), h - top) })
      .resize(width, height)
      // Otherwise it is encoded as the AVIF it came from, which is slow and loses detail.
      .png({ compressionLevel: 1 })
      .toBuffer()
  );
}

const FONT_FILE = fileURLToPath(new URL('../data/inter-basic-latin.ttf', import.meta.url));

interface TextStyle {
  size: number;
  weight: number;
  color: string;
}

function setText(value: string, { size, weight, color }: TextStyle, family = 'Inter') {
  const text = `<span foreground="${color}" font_weight="${weight}">${value}</span>`;
  return sharp({ text: { text, font: `${family} ${size}px`, fontfile: FONT_FILE, rgba: true, dpi: 72 } })
    .png()
    .toBuffer({ resolveWithObject: true });
}

const NUMBER: TextStyle = { size: 190, weight: 700, color: '#f5f3eb' };

/** The text library draws in another font, without a word, when it can't use the one it was given. */
export async function assertInter(family = 'Inter'): Promise<void> {
  const [drawn, fallback] = await Promise.all([setText('91%', NUMBER, family), setText('91%', NUMBER, 'No Such Font')]);
  if (drawn.data.equals(fallback.data)) {
    throw new Error(`Share pictures: ${FONT_FILE} was not used`);
  }
}

/** One line of text, set smaller only when it would run off the picture. */
async function line(value: string, style: TextStyle) {
  const room = WIDTH - TEXT_LEFT - 24;
  const drawn = await setText(value, style);
  return drawn.info.width <= room
    ? drawn
    : setText(value, { ...style, size: Math.floor((style.size * room) / drawn.info.width) });
}

async function shareLayers({ percent, days }: NonNullable<Picture['share']>): Promise<OverlayOptions[]> {
  const lines = await Promise.all([
    line(percent, NUMBER),
    line('of online decks', { size: 52, weight: 600, color: '#f5f3eb' }),
    line(days, { size: 40, weight: 500, color: '#b9b6aa' })
  ]);
  const gaps = [44, 26, 0];
  let top = Math.round((HEIGHT - lines.reduce((sum, { info }, i) => sum + info.height + gaps[i], 0)) / 2);
  return lines.map(({ data, info }, i) => {
    const layer = { input: data, left: TEXT_LEFT, top };
    top += info.height + gaps[i];
    return layer;
  });
}

/** One card fills the picture and two split it; beside a number they take the left, stacked. */
export async function drawPicture(art: Buffer[], share: Picture['share']): Promise<Buffer> {
  const space = GAP * (art.length - 1);
  const width = share ? ART_WIDTH : (WIDTH - space) / art.length;
  const height = share ? (HEIGHT - space) / art.length : HEIGHT;
  const cards = await Promise.all(art.map(card => cardTop(card, width, height)));
  const layers = cards.map((input, i) => ({
    input,
    left: share ? 0 : i * (width + GAP),
    top: share ? i * (height + GAP) : 0
  }));
  return sharp({ create: { width: WIDTH, height: HEIGHT, channels: 3, background: GROUND } })
    .composite([...layers, ...(share ? await shareLayers(share) : [])])
    .jpeg({ quality: 82, mozjpeg: true, chromaSubsampling: share ? '4:4:4' : '4:2:0' })
    .toBuffer();
}
