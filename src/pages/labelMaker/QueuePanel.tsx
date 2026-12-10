import { createEffect, createSignal, For, onCleanup, Show } from 'solid-js';
import { renderLabel } from '../../lib/labelmaker/renderLabel';
import { type QueuedLabel, queueLabelName, resolveDims } from '../../lib/labelmaker/queue';

/** A queued label drawn at its own geometry, scaled down by CSS to a row thumb. */
function QueueThumb(props: { item: QueuedLabel }) {
  let ref: HTMLCanvasElement | undefined;
  const dims = () => resolveDims(props.item.size);
  createEffect(() => {
    const canvas = ref;
    if (canvas) {
      void renderLabel(canvas, props.item.config, dims());
    }
  });
  return (
    <canvas
      ref={ref}
      class='lm-queue-thumb'
      width={dims().wDots}
      height={dims().hDots}
      style={{ 'aspect-ratio': `${dims().wDots} / ${dims().hDots}` }}
      // Decorative: the row's own text names the label.
      aria-hidden='true'
    />
  );
}

interface QueuePanelProps {
  items: QueuedLabel[];
  editingId: string | null;
  busy: boolean;
  onPrintAll: () => void;
  onDownloadPdf: () => void;
  onExport: () => void;
  onImport: () => void;
  onEdit: (item: QueuedLabel) => void;
  onRemove: (id: string) => void;
  onClear: () => void;
}

/**
 * Two-step rather than a confirm dialog: twelve queued labels is real work to
 * lose, and the second click re-arms itself after a few seconds so a stray
 * first click doesn't leave a loaded gun on the page.
 */
function createArmed(onFire: () => void) {
  const [armed, setArmed] = createSignal(false);
  let timer = 0;
  onCleanup(() => window.clearTimeout(timer));
  function click() {
    window.clearTimeout(timer);
    setArmed(!armed());
    if (armed()) {
      timer = window.setTimeout(() => setArmed(false), 4000);
    } else {
      onFire();
    }
  }
  return { armed, click };
}

/** The print queue, as the editor's last tab. Empty, it offers the one way to fill it in bulk. */
export function QueuePanel(props: QueuePanelProps) {
  const clear = createArmed(() => props.onClear());
  // Importing replaces the queue, so it asks the same way Clear does.
  const replace = createArmed(() => props.onImport());

  return (
    <Show
      when={props.items.length > 0}
      fallback={
        <div class='lm-queue-empty'>
          <p>Labels you add to the queue show up here.</p>
          <button type='button' class='btn btn-secondary' onClick={() => props.onImport()}>
            Import list
          </button>
        </div>
      }
    >
      <section class='lm-queue' aria-label='Print queue'>
        <div class='lm-queue-bar'>
          <button type='button' class='btn btn-secondary' onClick={() => props.onPrintAll()} disabled={props.busy}>
            {props.busy ? 'Rendering…' : 'Print all'}
          </button>
          <button type='button' class='btn btn-secondary' onClick={() => props.onDownloadPdf()} disabled={props.busy}>
            Download PDF
          </button>
          <span class='lm-queue-bar-gap' />
          <button
            type='button'
            class='btn btn-ghost'
            classList={{ 'lm-danger': replace.armed() }}
            onClick={() => replace.click()}
          >
            {replace.armed() ? 'Replace queue?' : 'Import'}
          </button>
          <button type='button' class='btn btn-ghost' onClick={() => props.onExport()}>
            Export
          </button>
          <button
            type='button'
            class='btn btn-ghost'
            classList={{ 'lm-danger': clear.armed() }}
            onClick={() => clear.click()}
          >
            {clear.armed() ? 'Click again to clear' : 'Clear'}
          </button>
        </div>

        <ul class='lm-queue-list'>
          <For each={props.items}>
            {item => (
              <li class='lm-queue-item' classList={{ 'is-editing': props.editingId === item.id }}>
                <button type='button' class='lm-queue-open' onClick={() => props.onEdit(item)}>
                  <QueueThumb item={item} />
                  <span class='lm-queue-meta'>
                    <span class='lm-queue-name'>{queueLabelName(item)}</span>
                    <span class='lm-queue-sub'>{item.config.title.trim() ? item.config.subtitle : ''}</span>
                  </span>
                </button>
                <button
                  type='button'
                  class='btn btn-ghost lm-queue-remove'
                  aria-label={`Remove ${queueLabelName(item)}`}
                  onClick={() => props.onRemove(item.id)}
                >
                  Remove
                </button>
              </li>
            )}
          </For>
        </ul>
      </section>
    </Show>
  );
}
