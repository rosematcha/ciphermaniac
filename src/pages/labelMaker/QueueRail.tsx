import { createEffect, createSignal, For, onCleanup } from 'solid-js';
import { renderLabel } from '../../lib/labelmaker/renderLabel';
import { describeSize, type QueuedLabel, queueLabelName, resolveDims } from '../../lib/labelmaker/queue';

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
      aria-label={`Preview of ${queueLabelName(props.item)}`}
      role='img'
    />
  );
}

interface QueueRailProps {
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

export function QueueRail(props: QueueRailProps) {
  const clear = createArmed(() => props.onClear());
  // Importing replaces the queue, so it asks the same way Clear does.
  const replace = createArmed(() => props.onImport());

  return (
    <section class='lm-queue'>
      <div class='lm-queue-head'>
        <h2>
          Print queue <span class='num'>({props.items.length})</span>
        </h2>
        <div class='lm-actions'>
          <button type='button' class='btn btn-primary' onClick={() => props.onPrintAll()} disabled={props.busy}>
            {props.busy ? 'Rendering…' : 'Print all'}
          </button>
          <button type='button' class='btn btn-secondary' onClick={() => props.onDownloadPdf()} disabled={props.busy}>
            Download PDF
          </button>
          <button type='button' class='btn btn-secondary' onClick={() => props.onExport()}>
            Export list
          </button>
          <button
            type='button'
            class='btn btn-secondary'
            classList={{ 'lm-danger': replace.armed() }}
            onClick={() => replace.click()}
          >
            {replace.armed() ? 'Replace queue?' : 'Import list'}
          </button>
          <button
            type='button'
            class='btn btn-secondary'
            classList={{ 'lm-danger': clear.armed() }}
            onClick={() => clear.click()}
          >
            {clear.armed() ? 'Click again to clear' : 'Clear queue'}
          </button>
        </div>
      </div>

      <ul class='lm-queue-list'>
        <For each={props.items}>
          {item => (
            <li class='lm-queue-item' classList={{ 'is-editing': props.editingId === item.id }}>
              <QueueThumb item={item} />
              <div class='lm-queue-meta'>
                <span class='lm-queue-name'>{queueLabelName(item)}</span>
                <span class='lm-queue-size num'>{describeSize(resolveDims(item.size))}</span>
              </div>
              <div class='lm-queue-row-actions'>
                <button type='button' class='btn btn-ghost' onClick={() => props.onEdit(item)}>
                  Edit
                </button>
                <button type='button' class='btn btn-ghost' onClick={() => props.onRemove(item.id)}>
                  Remove
                </button>
              </div>
            </li>
          )}
        </For>
      </ul>
    </section>
  );
}
