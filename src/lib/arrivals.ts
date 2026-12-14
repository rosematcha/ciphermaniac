/**
 * A new page shows at once; whatever it adds afterwards (its data sections, rows) fades in during
 * an arrival window instead of popping. Reduced motion gets no fades.
 * @module src/lib/arrivals
 */

/** The skeleton delay (components.css). After it, content replaces a skeleton already showing, so it swaps in. */
const ARRIVAL_MS = 400;

let arrivalUntil = 0;
/** Set from a page change until its first paint: whatever lands before then is part of the page. */
let drawing = false;
/** The path main last drew a page for; null before the first draw. */
let drawnPath: string | null = null;
/** The router's path, which turns before the new page draws; the address bar's turns after a click. */
let routePath: () => string;

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Skeletons and their frames, which wait to show (components.css) and must not fade. */
const SKELETON = "[class*='skeleton'], .table-wrap[aria-busy='true']";

// Real content leaving means a page change, a re-sort or a re-render; a skeleton leaving means data
// landed. The chunk fallback only stands in for the page's code, so its leaving is the page arriving.
const isReal = (node: Node) =>
  node instanceof Element &&
  (node.matches('.chunk-fallback') || !(node.matches(SKELETON) || node.querySelector(SKELETON)));

/** Whether a node is the outermost of this batch's insertions, so nested ones fade with it. */
function outermost(node: Element, batch: Set<Element>): boolean {
  for (let p = node.parentElement; p; p = p.parentElement) {
    if (batch.has(p)) {
      return false;
    }
  }
  return true;
}

// Card art keeps its decode-gated reveal and skeletons their delayed one; a fade would undo both.
const fades = (node: Node): node is HTMLElement =>
  node instanceof HTMLElement && !(node instanceof HTMLImageElement) && !node.matches(SKELETON);

function fadeInserted(records: MutationRecord[]): void {
  const replaced = records.filter(record => [...record.removedNodes].some(isReal));
  // A new path, or main's own content replaced, is a new page: shown at once, and it opens the window.
  if (routePath() !== drawnPath || replaced.some(record => (record.target as Element).tagName === 'MAIN')) {
    drawnPath = routePath();
    arrivalUntil = performance.now() + ARRIVAL_MS;
    // A hidden tab never paints, so there is no first paint to wait for.
    drawing = !document.hidden;
    if (drawing) {
      requestAnimationFrame(() => {
        drawing = false;
      });
    }
    return;
  }
  // Rows already on screen (re-sorted, or redrawn from a fuller list) never fade back in.
  if (drawing || replaced.length > 0 || performance.now() > arrivalUntil || reducedMotion()) {
    return;
  }
  const batch = new Set<HTMLElement>();
  for (const record of records) {
    record.addedNodes.forEach(node => fades(node) && batch.add(node));
  }
  for (const node of batch) {
    if (outermost(node, batch)) {
      // No end keyframe: each node fades up to its own opacity.
      node.animate([{ opacity: 0, offset: 0 }], { duration: 180, easing: 'cubic-bezier(0.2, 0, 0, 1)' });
    }
  }
}

/** Watches the page's main element: its first draw and every page change open an arrival window. */
export function watchArrivals(main: HTMLElement, path: () => string): void {
  routePath = path;
  new MutationObserver(fadeInserted).observe(main, { childList: true, subtree: true });
}
