import { R2_CARD_IMAGES } from './sources';
import { isRecord } from '../../../shared/data/validate';

/**
 * The marker's answer: R2 holds the art, whether it holds every printing too, and which cards
 * (`SET_NUM`, as image keys spell them) no source had.
 */
export interface R2Readiness {
  prints: boolean;
  unmirrored: readonly string[];
}

const CARDS_ONLY: R2Readiness = { prints: false, unmirrored: [] };

/** Null for a marker that does not say AVIF: a WebP run wrote it, and the AVIF art may not exist. */
function readinessOf(marker: unknown): R2Readiness | null {
  if (!isRecord(marker) || marker.avif !== true) {
    return null;
  }
  if (marker.prints !== true) {
    return CARDS_ONLY;
  }
  const unmirrored = Array.isArray(marker.unmirrored) ? marker.unmirrored.filter(key => typeof key === 'string') : [];
  return { prints: true, unmirrored };
}

/** Session values: '0' not ready, '1' cards only, or the printings marker as JSON. */
function fromSession(cached: string | null): R2Readiness | null {
  if (cached === '1') {
    return CARDS_ONLY;
  }
  if (!cached?.startsWith('{')) {
    return null;
  }
  try {
    return readinessOf(JSON.parse(cached));
  } catch {
    return null;
  }
}

function toSession(readiness: R2Readiness): string {
  return readiness.prints ? JSON.stringify({ avif: true, prints: true, unmirrored: readiness.unmirrored }) : '1';
}

// Named apart from the WebP era's key, whose stored answers describe art that may not exist as AVIF.
const READY_KEY = 'cm:r2CardImagesAvif';

type Store = 'localStorage' | 'sessionStorage';

function readStored(store: Store, key: string): string | null {
  try {
    return globalThis[store].getItem(key);
  } catch {
    return null;
  }
}

function writeStored(store: Store, key: string, value: string): void {
  try {
    globalThis[store].setItem(key, value);
  } catch {
    /* storage unavailable */
  }
}

/**
 * One storage read and at most one readiness request per page, including failures.
 * @param onAnswer - Called with null when the bucket is not ready, and not at all when it can't be asked
 */
export function createReadinessProbe(onAnswer: (readiness: R2Readiness | null) => void): () => void {
  let started = false;
  return () => {
    if (typeof window === 'undefined' || started) {
      return;
    }
    started = true;
    const cached = readStored('sessionStorage', READY_KEY);
    const known = fromSession(cached);
    if (known || cached === '0') {
      onAnswer(known);
      return;
    }
    // Nothing stored, or a value this code cannot read: ask the bucket.
    // Revalidated, so a copy this browser cached before the bucket changed cannot answer for it.
    void fetch(`${R2_CARD_IMAGES}/_ready`, { cache: 'no-cache' })
      .then(async res => {
        // A body without the AVIF flag is a WebP-era copy still in a cache: the next page asks again.
        const readiness = res.ok ? readinessOf(await res.json().catch(() => null)) : null;
        if (readiness || !res.ok) {
          writeStored('sessionStorage', READY_KEY, readiness ? toSession(readiness) : '0');
        }
        onAnswer(readiness);
      })
      .catch(() => {
        /* no answer: art that fails to load still falls back to the proxy */
      });
  };
}

const preloads = new Map<string, Promise<void>>();

/** Share concurrent downloads and decodes; leave settled caching to the browser. */
export function preloadImage(url: string): Promise<void> {
  if (typeof window === 'undefined') {
    return Promise.resolve();
  }
  const cached = preloads.get(url);
  if (cached) {
    return cached;
  }
  const img = new Image();
  img.referrerPolicy = 'no-referrer';
  img.src = url;
  const pending = img
    .decode()
    .catch(() => undefined)
    .finally(() => preloads.delete(url));
  preloads.set(url, pending);
  return pending;
}

/**
 * One pixel encoded the way the mirror encodes card art: 4:4:4 color, which needs the AV1 high
 * profile, plus an alpha plane. A browser that decodes this decodes the art.
 */
const AVIF_PIXEL =
  'data:image/avif;base64,AAAAHGZ0eXBhdmlmAAAAAG1pZjFhdmlmbWlhZgAAAXBtZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAAAAAAAAAAAAAAADRpbG9jAAAAAERAAAIAAQAAAAABlAABAAAAAAAAACYAAgAAAAABugABAAAAAAAAABAAAAA4aWluZgAAAAAAAgAAABVpbmZlAgAAAAABAABhdjAxAAAAABVpbmZlAgAAAAACAABhdjAxAAAAAA5waXRtAAAAAAABAAAAr2lwcnAAAACKaXBjbwAAAAxhdjFDgSACAAAAABRpc3BlAAAAAAAAAAEAAAABAAAAEHBpeGkAAAAAAwgICAAAAAxhdjFDgQAcAAAAAA5waXhpAAAAAAEIAAAAOGF1eEMAAAAAdXJuOm1wZWc6bXBlZ0I6Y2ljcDpzeXN0ZW1zOmF1eGlsaWFyeTphbHBoYQAAAAAdaXBtYQAAAAAAAAACAAEDgQIDAAIEhAIFhgAAABppcmVmAAAAAAAAAA5hdXhsAAIAAQABAAAAPm1kYXQSAAoHOAAGkBDQaTIZGIJjBMAANIAAAABIVM2GMKHO1NrEAq4/xBIACgQYAAYVMgYXAAABQA8=';

/** Whether this browser can decode the mirror's AVIF; without it, art stays on the PNG proxy. */
export function decodesAvif(): Promise<boolean> {
  if (typeof Image === 'undefined') {
    return Promise.resolve(false);
  }
  const img = new Image();
  img.src = AVIF_PIXEL;
  return img.decode().then(
    () => true,
    () => false
  );
}

const AVIF_KEY = 'cm:avif';

/**
 * Reports {@link decodesAvif}, from storage once known, so a later visit decides before the first
 * card mounts and a hover preload never samples a different answer than the card it warms. A yes
 * is kept for new tabs too; a no lasts the session, because browsers get updated.
 * @param onResult - Called once, synchronously when the answer is stored
 */
export function checkAvif(onResult: (decodes: boolean) => void): void {
  const cached = readStored('localStorage', AVIF_KEY) ?? readStored('sessionStorage', AVIF_KEY);
  if (cached === '1' || cached === '0') {
    onResult(cached === '1');
    return;
  }
  void decodesAvif().then(decodes => {
    writeStored(decodes ? 'localStorage' : 'sessionStorage', AVIF_KEY, decodes ? '1' : '0');
    onResult(decodes);
  });
}
