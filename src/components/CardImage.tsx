import { createEffect, createMemo, createSignal, For, on, onMount, Show, untrack } from 'solid-js';
import { checkAvif, createReadinessProbe, preloadImage } from './cardImage/loading';
import { type ArtSource, buildAttempts, buildSrcset, type CardImageSize, printOnR2From } from './cardImage/sources';
import { isJapanOnlySet } from '../../shared/data/japanOnlyCards';

/**
 * Our R2 bucket serves the same art re-encoded as AVIF at about a quarter of
 * the PNG weight (scripts/convert-card-images.ts). Used once this browser is
 * known to decode AVIF, unless the bucket's `_ready` marker is missing or stale.
 * Nothing waits for the marker: a new tab often drew its cards first, and they
 * all went to the PNG proxy. The marker's answer is cached per session.
 */
const [markerReady, setMarkerReady] = createSignal(true);
// Undefined until the decode check answers, which only a first visit waits for.
const [avifDecodes, setAvifDecodes] = createSignal<boolean | undefined>(undefined);
// Whether every printing is mirrored too, not only the cards tournaments played, and the cards
// no source had, which R2 therefore lacks.
const [printsReady, setPrintsReady] = createSignal(true);
const [unmirrored, setUnmirrored] = createSignal<ReadonlySet<string>>(new Set());

/** Whether this printing's art is on R2, so the printings strip may load it from there. */
export function printOnR2(set: string, number: string | number): boolean {
  return printOnR2From({ prints: printsReady(), unmirrored: unmirrored() }, set, number);
}

const probeMarker = createReadinessProbe(readiness => {
  setMarkerReady(readiness !== null);
  setUnmirrored(new Set(readiness?.unmirrored));
  setPrintsReady(readiness?.prints ?? false);
});

/**
 * Kicks off the R2 readiness probe and the AVIF decode check. Called once from
 * app startup (main.tsx) so both are resolved (or at least in flight) before
 * the first `CardImage` mounts — probing lazily on first mount instead delayed
 * first paint of card art on cold loads. The marker request fires only when
 * nothing is cached yet.
 */
export function probeR2Ready(): void {
  probeMarker();
  checkAvif(setAvifDecodes);
}

interface CardImageProps {
  set: string;
  number: string | number;
  size?: CardImageSize;
  alt?: string;
  /** Optional class added to the root element. */
  class?: string;
  /** Optional inline style on the root element. */
  style?: string;
  /** Whether to lazy-load (default true). Set false for above-the-fold images. */
  lazy?: boolean;
  /**
   * Skip the R2 AVIF tier and go straight to the same-origin proxy.
   *
   * The conversion pipeline only re-encodes cards it has SEEN in a recent
   * tournament, so any printing outside that set is absent from R2 and its
   * first request 404s before the proxy retry succeeds. That is fine for a
   * report row (the card was played, so its art was converted) but not for the
   * card page's printings filmstrip, which renders every printing in a reprint
   * cluster including long-rotated ones: measured at 10 wasted round trips on
   * one card page, on a throttled connection.
   *
   * Set this where most images are expected to be outside the converted set.
   * The proxy costs a Function call and a file about four times the size.
   */
  skipR2?: boolean;
  /**
   * Load straight from Limitless's CDN, with the proxy as the fallback.
   *
   * For surfaces that put hundreds of unplayed cards on screen at once — the
   * pack opener's bulk pile — where our R2 copies don't exist and every proxy
   * miss would be a Function invocation we pay for. Implies `skipR2`.
   */
  hotlink?: boolean;
  /**
   * Rendered-width hint (standard img `sizes` syntax). When set, the browser
   * picks the cheapest sufficient tier from a srcset capped at the preferred
   * `size` — so a phone grid never downloads LG, and 1x screens drop to XS.
   * Tier widths: xs 136w (~17KB), sm 274w (~52KB), lg 460w (~118KB).
   */
  sizes?: string;
  /** Lets an export redraw the art through a canvas, which refuses other origins' images without it. */
  crossorigin?: 'anonymous';
}

// Art decoded this soon after mount skips the fade. Cached art took up to 405 ms at 6x CPU throttling.
const FADE_AFTER_MS = 450;

/** The props that pick where art is loaded from, shared with the preloaders. */
type SourceOptions = Pick<CardImageProps, 'skipR2' | 'hotlink'>;

/** What the boot checks had answered when an image was asked for. */
interface Checks {
  marker: boolean;
  avif: boolean | undefined;
}

const checks = (): Checks => ({ marker: markerReady(), avif: avifDecodes() });

/**
 * Hotlink when asked, R2 once AVIF decodes unless the marker says no or the caller skips it, else
 * the proxy. Fan translations of Japanese-only cards exist only on R2, outside the marker's
 * pipeline, so decoding alone gates them.
 */
function artSource(set: string, checked: Checks, options: SourceOptions): ArtSource {
  if (isJapanOnlySet(set)) {
    return checked.avif ? 'r2' : 'proxy';
  }
  return options.hotlink ? 'hotlink' : checked.marker && checked.avif && !options.skipR2 ? 'r2' : 'proxy';
}

/**
 * Renders a Pokémon TCG card image. Source preference, most to least:
 *   1. Our R2 AVIF bucket (when the conversion pipeline has run) — our domain,
 *      ~25% of the PNG weight.
 *   2. The same-origin `/thumbnails/{size}/{set}/{number}` Pages Function, which
 *      proxies the LimitlessTCG CDN server-side.
 *
 * Why not hotlink the CDN directly: LimitlessTCG's CDN sits behind Cloudflare
 * bot-management, which sets a `__cf_bm` cookie scoped to the public suffix
 * `digitaloceanspaces.com`. Browsers reject that cookie, and without the
 * session it establishes, concurrent image loads get 403-challenged — so a
 * page full of card art shows placeholders. The same-origin proxy sidesteps it
 * entirely (the browser talks to us; we fetch the CDN), at the cost of a
 * Function call per picture. There is deliberately no direct-CDN fallback
 * tier — those requests are doomed in real browsers.
 *
 * Falls through the size tiers (lg → sm → xs) before finally rendering a
 * styled placeholder.
 *
 * Cards with no English print yet (set codes `JP-…`) start at our R2 copy of
 * their fan-translated image and fall back to Limitless's Japanese scan; see
 * `jpAttempts` in cardImage/sources.
 */
/**
 * Warms the browser cache for one card's art at a given tier, using the same
 * source preference the component itself would pick — so the subsequent
 * `<CardImage>` render is a cache hit rather than a fresh round trip. Settles
 * like {@link preloadImage}.
 * @param set - Card set code.
 * @param number - Collector number.
 * @param size - Tier to warm; must match what the eventual render requests.
 * @param options - The eventual render's `skipR2` and `hotlink`.
 * @returns Resolves when the art is decoded, or when it has definitively failed.
 */
export function preloadCardImage(
  set: string,
  number: string | number,
  size: CardImageSize,
  options: SourceOptions = {}
): Promise<void> {
  // Must mirror CardImage's source choice, or the preload warms a URL the
  // render never requests and the "cache hit" is a second round trip. Before
  // the decode check answers, the render may still pick either, so warm nothing.
  const checked = checks();
  if (checked.avif === undefined) {
    return Promise.resolve();
  }
  const url = buildAttempts(set, number, size, artSource(set, checked, options))[0];
  return url ? preloadImage(url) : Promise.resolve();
}

export function CardImage(props: CardImageProps) {
  // Capture the R2 decision once per requested image: an async probe flipping
  // the global signal mid-session must not re-source already-rendered images
  // (double download + flicker). Future mounts, and this instance's next card,
  // pick up the new value.
  //
  // `skipR2` DOES track, unlike the probe: it changes with the previewed
  // printing on the card page, and that already re-sources the image (set and
  // number change with it), so honoring it costs no extra churn — whereas
  // ignoring it would 404 the hero at `lg` on every hover over an unconverted
  // print.

  // Read again only when the image asked for changes (a new card, or the previewed printing), so a
  // marker that answers after mount reaches the next request without re-sourcing loaded art.
  const checked = createMemo(
    on(
      () => [props.set, props.number],
      () => untrack(checks)
    )
  );
  const source = createMemo(() => artSource(props.set, checked(), props));
  const attempts = createMemo(() => buildAttempts(props.set, props.number, props.size ?? 'sm', source()));
  const [attemptIndex, setAttemptIndex] = createSignal(0);
  const [errored, setErrored] = createSignal(false);
  const [loaded, setLoaded] = createSignal(false);
  let img!: HTMLImageElement;
  let mountedAt = Infinity;

  // Art already in the memory cache is complete before first paint: reveal it
  // now instead of leaving it blank until its load event and decode land.
  onMount(() => {
    mountedAt = performance.now();
    setLoaded(img.complete && img.naturalWidth > 0);
  });

  // Reset retries when the card, preferred size, or source changes.
  // `loaded` survives the swap: the browser keeps painting A until B is ready,
  // so hiding the element meanwhile would blink the card page's hero on every
  // printing hover. A failed attempt hides it again (see onError).
  createEffect(() => {
    attempts();
    setAttemptIndex(0);
    setErrored(false);
  });

  // `load` means downloaded, not decoded: revealing then can still fade in an
  // empty frame on large art. Never rejects, so a decode failure still reveals.
  function onLoad() {
    const loadedSrc = src();
    void img
      .decode()
      .catch(() => {})
      .then(() => {
        if (src() === loadedSrc) {
          img.toggleAttribute('data-fade', performance.now() - mountedAt > FADE_AFTER_MS);
          setLoaded(true);
        }
      });
  }

  const src = () => attempts()[attemptIndex()];
  const alt = () => props.alt ?? `${props.set}/${props.number} card image`;

  function onError() {
    // A failed source replaces whatever was painted, broken icon and alt text
    // included, so hide it again until the next attempt lands.
    setLoaded(false);
    if (attemptIndex() < attempts().length - 1) {
      setAttemptIndex(attemptIndex() + 1);
    } else {
      setErrored(true);
    }
  }

  return (
    <Show
      when={!errored()}
      fallback={
        <div class={`card-image-fallback ${props.class ?? ''}`} style={props.style} role='img' aria-label={alt()}>
          <div class='card-image-fallback-inner'>
            <div class='set'>{String(props.set).toUpperCase()}</div>
            <div class='number'>#{String(props.number)}</div>
          </div>
        </div>
      }
    >
      <img
        ref={img}
        // Before src, or the first request goes out without it.
        crossorigin={props.crossorigin}
        src={src()}
        srcset={
          props.sizes && attemptIndex() === 0
            ? buildSrcset(props.set, props.number, props.size ?? 'sm', source())
            : undefined
        }
        sizes={props.sizes && attemptIndex() === 0 ? props.sizes : undefined}
        alt={alt()}
        width='274'
        height='381'
        loading={props.lazy === false ? undefined : 'lazy'}
        // Above-the-fold art should not queue behind thumbnails further down.
        fetchpriority={props.lazy === false ? 'high' : undefined}
        decoding='async'
        class={`card-img ${props.class ?? ''}`}
        style={props.style}
        // The attribute is the loading contract callers style against: absent
        // until the bitmap is decoded. `.card-img` stays hidden until then, so
        // a slow image never paints half a card and a failed attempt never
        // flashes its alt text on the way to the next source.
        data-loaded={loaded() ? '' : undefined}
        onLoad={onLoad}
        onError={onError}
        referrerpolicy='no-referrer'
      />
    </Show>
  );
}

/**
 * Stack of up to three card images, fanned slightly, used for archetype thumbnails.
 * Accepts a thumbnails array in the format `["SET/NUMBER", "SET/NUMBER", ...]`.
 */
export function CardStack(props: { thumbnails: string[]; size?: CardImageSize; sizes?: string; lazy?: boolean }) {
  const cards = createMemo(() =>
    props.thumbnails
      .map(t => {
        const [set, number] = t.split('/');
        if (!set || number === undefined) {
          return null;
        }
        return { set, number };
      })
      .filter((c): c is { set: string; number: string } => c !== null)
      .slice(0, 3)
  );

  return (
    <div
      class='card-stack'
      classList={{
        'card-stack-1': cards().length === 1,
        'card-stack-2': cards().length === 2,
        'card-stack-3': cards().length >= 3
      }}
    >
      <Show when={cards().length === 0}>
        <div class='card-stack-empty'>—</div>
      </Show>
      <For each={cards()}>
        {c => (
          <div class='card-stack-slot'>
            <CardImage set={c.set} number={c.number} size={props.size ?? 'xs'} sizes={props.sizes} lazy={props.lazy} />
          </div>
        )}
      </For>
    </div>
  );
}
