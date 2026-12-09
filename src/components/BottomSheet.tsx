import { createEffect, createSignal, type JSX, onCleanup, type ParentComponent, Show } from 'solid-js';
import { Portal } from 'solid-js/web';
import { focusableIn, keepTabIn } from '../lib/focusTrap';

interface BottomSheetProps {
  open: boolean;
  onClose: () => void;
  /** Header title, also the default accessible name. */
  title: string;
  ariaLabel?: string;
  /** Sticky footer row (e.g. Clear + primary action). */
  footer?: JSX.Element;
  /** No header row: the body carries its own title and close button. */
  bare?: boolean;
  /** Another class beside `sheet`. */
  class?: string;
  /** Focus the sheet itself on open, not its first control, so a search box doesn't raise the keyboard. */
  focusSheet?: boolean;
}

/**
 * Mobile bottom sheet: a scrim + a panel that slides up from the bottom edge.
 * Portalled to <body> so its `position: fixed` layer escapes the page's
 * stacking/transform context. Purely presentational — callers own the open
 * signal and the body content; visibility on desktop is a CSS concern (the
 * only trigger that opens it lives in a mobile-only control row).
 */
export const BottomSheet: ParentComponent<BottomSheetProps> = props => {
  let dialogRef: HTMLDivElement | undefined;

  // Mount/animation split: `mounted` keeps the DOM alive through both
  // transitions; `shown` drives the .open classes. Opening mounts closed and
  // flips .open a frame later so the slide-up/scrim-fade actually plays
  // (mounting with .open already applied paints directly in the end state);
  // closing removes .open first and unmounts after the transition finishes.
  const [mounted, setMounted] = createSignal(false);
  const [shown, setShown] = createSignal(false);
  const UNMOUNT_DELAY_MS = 220; // just past --ms-base (180ms)

  createEffect(() => {
    if (props.open) {
      setMounted(true);
      const raf = requestAnimationFrame(() => requestAnimationFrame(() => setShown(true)));
      onCleanup(() => cancelAnimationFrame(raf));
    } else if (mounted()) {
      setShown(false);
      const timer = setTimeout(() => setMounted(false), UNMOUNT_DELAY_MS);
      onCleanup(() => clearTimeout(timer));
    }
  });

  createEffect(() => {
    if (!props.open) {
      return;
    }

    const previouslyFocused = document.activeElement as HTMLElement | null;

    const onKey = (e: KeyboardEvent) => {
      const dialog = dialogRef;
      if (!dialog) {
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        props.onClose();
        return;
      }
      keepTabIn(dialog, e);
    };

    document.addEventListener('keydown', onKey);
    // The page stays put under an open sheet, so closing it lands where the reader left off.
    const root = document.documentElement;
    const { overflow } = root.style;
    root.style.overflow = 'hidden';

    queueMicrotask(() => {
      const dialog = dialogRef;
      if (!dialog) {
        return;
      }
      const first = props.focusSheet ? undefined : focusableIn(dialog)[0];
      (first ?? dialog).focus();
    });

    onCleanup(() => {
      document.removeEventListener('keydown', onKey);
      root.style.overflow = overflow;
      previouslyFocused?.focus?.();
    });
  });

  return (
    <Show when={mounted()}>
      <Portal>
        <div class='sheet-scrim' classList={{ open: shown() }} aria-hidden='true' onClick={() => props.onClose()} />
        <div
          ref={dialogRef}
          class={props.class ? `sheet ${props.class}` : 'sheet'}
          classList={{ open: shown() }}
          role='dialog'
          tabIndex={-1}
          aria-modal='true'
          aria-label={props.ariaLabel ?? props.title}
        >
          <div class='sheet-grip' aria-hidden='true' />
          <Show when={!props.bare}>
            <div class='sheet-head'>
              <h2>{props.title}</h2>
              <button class='sheet-close' type='button' onClick={() => props.onClose()}>
                Close
              </button>
            </div>
          </Show>
          <div class='sheet-body'>{props.children}</div>
          <Show when={props.footer}>
            <div class='sheet-foot'>{props.footer}</div>
          </Show>
        </div>
      </Portal>
    </Show>
  );
};
