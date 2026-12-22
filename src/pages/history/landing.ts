/**
 * Moving between reports from a History row. Choosing one opens the same card or
 * deck in that report and brings the part that answers "what do I play there" to
 * the top; Back returns to the row.
 */
import { useLocation, useNavigate } from '@solidjs/router';
import { type Accessor, createEffect, createMemo, createSignal, onCleanup } from 'solid-js';
import { isRecord } from '../../../shared/data/validate';

/** A report slower than this leaves the page where it is. */
const WAIT_MS = 10_000;
/** Space left above the landing spot, under the nav. */
const GAP = 12;

/** The nav's height, which everything sticky or landed on clears. */
export function navHeight(): number {
  return parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--topnav-h')) || 0;
}

/** Focuses an element, a heading included, without the browser's own scroll. */
function focusOn(element: HTMLElement): void {
  element.tabIndex = Math.max(-1, element.tabIndex);
  element.focus({ preventScroll: true });
}

function land(spot: HTMLElement): void {
  focusOn(spot);
  window.scrollTo({
    top: spot.getBoundingClientRect().top + window.scrollY - navHeight() - GAP,
    behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'
  });
}

/** Marks this history entry with the row, or the report landed on, that Back or Forward returns to. */
const mark = (key: string) => window.history.replaceState({ ...window.history.state, historyRow: key }, '');

const rowIn = (state: unknown): string | null =>
  isRecord(state) && typeof state.historyRow === 'string' ? state.historyRow : null;

export interface HistoryNavigation {
  /** Open another report from the row with this key. */
  go: (key: string, href: string) => void;
  /** The row the reader left from, once Back has returned to it. */
  left: Accessor<string | null>;
  /** Whether Forward has returned to a report a row opened. */
  landed: Accessor<boolean>;
  /** The report a row has chosen, until the page lands on it. */
  chosen: Accessor<string | null>;
}

/**
 * Wires a page's History rows to its landing spot.
 * @param page - The key of the report on screen, whether the page is still
 * loading, and the element a chosen row brings to the top and focuses
 */
export function createHistoryNavigation(page: {
  report: Accessor<string>;
  loading: Accessor<boolean>;
  spot: () => HTMLElement | null | undefined;
}): HistoryNavigation {
  const navigate = useNavigate();
  const location = useLocation();
  const [chosen, setChosen] = createSignal<string | null>(null);
  // The row is kept on its own history entry, so Back finds it however far it goes.
  const row = createMemo(() => rowIn(location.state));
  const landed = () => row() !== null && row() === page.report();
  const left = () => (landed() ? null : row());

  // A reader who moves on while the report loads keeps their place. Pressing a scrollbar is a
  // pointerdown; a scroll event would also count the page changing height by itself.
  // Capture, so the key press that chose the row isn't heard here as well.
  createEffect(() => {
    if (chosen()) {
      const ended = new AbortController();
      const stop = () => setChosen(null);
      const timer = setTimeout(stop, WAIT_MS);
      for (const event of ['wheel', 'touchmove', 'pointerdown', 'keydown']) {
        window.addEventListener(event, stop, { capture: true, passive: true, signal: ended.signal });
      }
      onCleanup(() => {
        clearTimeout(timer);
        ended.abort();
      });
    }
  });

  createEffect(() => {
    const key = chosen();
    const from = left();
    const returned = landed();
    if (page.loading()) {
      return;
    }
    if (key && key === page.report()) {
      setChosen(null);
      requestAnimationFrame(() => {
        const spot = page.spot();
        if (spot) {
          land(spot);
          mark(key);
        }
      });
    } else if (!key && (returned || from)) {
      // scrollRestore puts the page back where it was; focus is all that is missing.
      requestAnimationFrame(() => {
        const element = from
          ? document.querySelector<HTMLElement>(`[data-history-row="${CSS.escape(from)}"]`)
          : page.spot();
        if (element) {
          focusOn(element);
        }
      });
    }
  });

  const go = (key: string, href: string) => {
    mark(key);
    setChosen(key);
    navigate(href, { scroll: false });
  };
  return { go, left, landed, chosen };
}
