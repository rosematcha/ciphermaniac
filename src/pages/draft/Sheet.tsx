import { type JSX, onCleanup, onMount } from 'solid-js';
import { Portal } from 'solid-js/web';
import { keepTabIn } from '../../lib/focusTrap';

/** Matches the stylesheet's phone breakpoint, where the card dialog is a bottom sheet. */
export const PHONE_QUERY = '(max-width: 640px)';

/** Puts focus back on the pick control with this `data-pick` key, or on the open tab if it's gone or closed. */
export function returnFocus(pickKey: string): void {
  // Boards redraw their rows as prices move, so find the control by its key rather than the element.
  const back = document.querySelector<HTMLElement>(`[data-pick="${pickKey}"]:not(:disabled, [aria-disabled='true'])`);
  (back ?? document.querySelector<HTMLElement>('.dr-tabs [role="tab"][aria-selected="true"]'))?.focus();
}

interface SheetProps {
  /** The dialog's name for screen readers. */
  label: string;
  /** Another class beside `dr-dialog`, for a dialog laid out its own way. */
  class?: string;
  /** Hands focus back to what opened it, on close. */
  back: () => void;
  onClose: () => void;
  /** The field to focus on desktop (on a phone that would raise the keyboard, so the dialog takes focus instead); the dialog without one. */
  field?: () => HTMLElement | undefined;
  children: JSX.Element;
}

/**
 * The frame of the card pick and of sign-in: a centered dialog on desktop and
 * a bottom sheet on phones, in its own layer over an inert page with a dimmed
 * backdrop that closes it. Tab stays inside, Escape closes it, and focus goes
 * back to what opened it.
 */
export function Sheet(props: SheetProps) {
  let root: HTMLDivElement | undefined;
  let scrim: HTMLDivElement | undefined;
  // Firefox for Android leaves what the keyboard covered unpainted once it closes; a layer of their own for a frame redraws them.
  const repaint = () => {
    const layers = [root, scrim].filter(el => el !== undefined);
    layers.forEach(el => (el.style.willChange = 'transform'));
    requestAnimationFrame(() => layers.forEach(el => (el.style.willChange = '')));
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      props.onClose();
    } else if (root) {
      keepTabIn(root, e);
    }
  };
  onMount(() => {
    document.documentElement.classList.add('dr-sheet-open');
    document.getElementById('root')?.setAttribute('inert', '');
    document.addEventListener('keydown', onKey);
    window.visualViewport?.addEventListener('resize', repaint);
    queueMicrotask(() => (window.matchMedia(PHONE_QUERY).matches ? root : (props.field?.() ?? root))?.focus());
  });
  onCleanup(() => {
    document.documentElement.classList.remove('dr-sheet-open');
    document.getElementById('root')?.removeAttribute('inert');
    document.removeEventListener('keydown', onKey);
    window.visualViewport?.removeEventListener('resize', repaint);
    props.back();
  });

  return (
    <Portal>
      <div ref={scrim} class='dr-scrim' aria-hidden='true' onClick={() => props.onClose()} />
      <div
        ref={root}
        tabindex='-1'
        class={`dr-dialog ${props.class ?? ''}`}
        role='dialog'
        aria-modal='true'
        aria-label={props.label}
      >
        {props.children}
      </div>
    </Portal>
  );
}

/** Closes a popover on Escape or a press outside it, while the calling scope lives. */
export function dismissOn(root: () => HTMLElement | undefined, close: () => void): void {
  const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
  const onPointer = (e: PointerEvent) => {
    if (e.target instanceof Node && !root()?.contains(e.target)) {
      close();
    }
  };
  document.addEventListener('keydown', onKey);
  document.addEventListener('pointerdown', onPointer);
  onCleanup(() => {
    document.removeEventListener('keydown', onKey);
    document.removeEventListener('pointerdown', onPointer);
  });
}
