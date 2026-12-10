import { createEffect, createMemo, createSignal, onCleanup, onMount, Show } from 'solid-js';
import { createStore } from 'solid-js/store';
import { prettySlugName } from '../components/PokemonPicker';
import { defaultConfig, type LabelConfig } from '../lib/labelmaker/types';
import { renderLabel } from '../lib/labelmaker/renderLabel';
import { type LabelDims } from '../lib/labelmaker/printers';
import { buildPdf, rgbaToRgb } from '../lib/labelmaker/pdf';
import { type Contact } from '../lib/labelmaker/contact';
import { renderReturnLabel } from '../lib/labelmaker/returnLabel';
import {
  buildPrintDocument,
  loadQueue,
  parseQueue,
  type PrintJob,
  type QueuedLabel,
  resolveDims,
  saveQueue
} from '../lib/labelmaker/queue';
import { LayoutGroup, PokemonGroup, TextGroup } from './labelMaker/DesignControls';
import { createOutputState, OutputControls } from './labelMaker/OutputControls';
import { ContactGroup, createContactState } from './labelMaker/ContactControls';
import { QueueRail } from './labelMaker/QueueRail';
import '../styles/pages/label-maker.css';

type LabelJob = Pick<QueuedLabel, 'config' | 'size'>;

/** Draw a label off-screen at full print resolution. */
/**
 * Draw labels off-screen at full print resolution, each followed by its return
 * label when one is going out, at the same size so the pair shares a sheet.
 */
async function renderJobs(items: LabelJob[], contact: Contact | null) {
  const pages = await Promise.all(
    items.map(async item => {
      const dims = resolveDims(item.size);
      const deck = document.createElement('canvas');
      await renderLabel(deck, item.config, dims);
      if (!contact) {
        return [{ canvas: deck, dims }];
      }
      const back = document.createElement('canvas');
      await renderReturnLabel(back, contact, dims);
      return [
        { canvas: deck, dims },
        { canvas: back, dims }
      ];
    })
  );
  return pages.flat();
}

function saveFile(href: string, name: string) {
  const a = document.createElement('a');
  a.download = name;
  a.href = href;
  a.click();
}

/** One PDF page per label, each at the label's physical size. */
async function savePdf(items: LabelJob[], name: string, contact: Contact | null) {
  const rendered = await renderJobs(items, contact);
  const pages = rendered.map(({ canvas, dims: d }) => {
    const pixels = canvas.getContext('2d')!.getImageData(0, 0, d.wDots, d.hDots);
    return { rgb: rgbaToRgb(pixels.data), w: d.wDots, h: d.hDots, wMm: d.wMm, hMm: d.hMm };
  });
  const url = URL.createObjectURL(new Blob([await buildPdf(pages)], { type: 'application/pdf' }));
  saveFile(url, `${name}.pdf`);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** The queue exactly as stored, so it reads straight back through parseQueue. Contact details stay out. */
function exportQueueFile(items: QueuedLabel[]) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(items, null, 2)], { type: 'application/json' }));
  saveFile(url, 'deck-box-labels.json');
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Asks for an exported list and hands back its labels, or reports a file with none in it. */
function pickQueueFile(onRead: (items: QueuedLabel[]) => void, onEmpty: () => void) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'application/json,.json';
  input.addEventListener('change', () => {
    void input.files?.[0]?.text().then(text => {
      const items = parseQueue(text);
      if (items.length > 0) {
        onRead(items);
      } else {
        onEmpty();
      }
    });
  });
  input.click();
}

function newId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `label-${String(Date.now())}-${String(Math.round(Math.random() * 1e6))}`;
}

/**
 * Desktop tool. The preview needs to be read at print scale to judge whether
 * the dither and the fitted title actually work, and a thermal label goes to a
 * printer on a computer anyway. Same call as Social Graphics.
 */
function createIsNarrow() {
  const narrowQuery = typeof window !== 'undefined' ? window.matchMedia('(max-width: 899px)') : null;
  const [isNarrow, setIsNarrow] = createSignal(narrowQuery?.matches ?? false);
  onMount(() => {
    const onChange = (e: MediaQueryListEvent) => setIsNarrow(e.matches);
    narrowQuery?.addEventListener('change', onChange);
    onCleanup(() => narrowQuery?.removeEventListener('change', onChange));
  });
  return isNarrow;
}

export function LabelMakerPage() {
  const [config, setConfig] = createStore<LabelConfig>({ ...defaultConfig });
  // The title auto-follows the Pokémon selection until the user types over it,
  // at which point it's theirs and we stop touching it.
  const [titleEdited, setTitleEdited] = createSignal(false);
  const output = createOutputState();
  const contact = createContactState();
  const [error, setError] = createSignal<string | null>(null);
  const [queue, setQueue] = createSignal<QueuedLabel[]>([]);
  // Set while the editor is standing in for a queued label rather than a new
  // one, so saving updates that row instead of appending a near-duplicate.
  const [editingId, setEditingId] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  const isNarrow = createIsNarrow();

  let canvasRef: HTMLCanvasElement | undefined;

  onMount(() => {
    document.title = 'Deck Box Label Maker — Tools — Ciphermaniac';
    setQueue(loadQueue(localStorage));
  });

  const dims = createMemo<LabelDims>(() => resolveDims(output.spec()));

  const autoTitle = () => {
    if (!config.pokemon1) {
      return '';
    }
    return config.pokemon2
      ? `${prettySlugName(config.pokemon1)} ${prettySlugName(config.pokemon2)}`
      : prettySlugName(config.pokemon1);
  };
  const effectiveTitle = () => (titleEdited() ? config.title : autoTitle());
  // The auto-title is what the canvas draws, so it's what gets stored and
  // exported — otherwise a queued label re-renders blank once it leaves the editor.
  const snapshot = (): LabelConfig => ({ ...config, title: effectiveTitle() });

  const isEmpty = () => !config.pokemon1 && !effectiveTitle().trim() && !config.subtitle.trim();

  // Renders land offscreen and only the newest one is copied in, so a slow
  // render (sprites, the QR encoder) can't paint over a newer label.
  let renderSeq = 0;
  createEffect(() => {
    const canvas = canvasRef;
    if (!canvas) {
      return;
    }
    const seq = ++renderSeq;
    const off = document.createElement('canvas');
    // Reading every field keeps this effect subscribed to the whole store.
    void renderLabel(off, snapshot(), dims()).then(() => {
      if (seq !== renderSeq) {
        return;
      }
      canvas.width = off.width;
      canvas.height = off.height;
      canvas.getContext('2d')?.drawImage(off, 0, 0);
    });
  });

  function fileSlug(): string {
    return effectiveTitle().trim().replace(/\s+/g, '-').toLowerCase() || 'label';
  }

  /** Canvas → PNG, with the taint failure spelled out rather than swallowed. */
  function download() {
    try {
      saveFile(canvasRef?.toDataURL('image/png') ?? '', `${fileSlug()}.png`);
      setError(null);
    } catch {
      setError('Could not read the label image. Reload the page and try again.');
    }
  }

  /** Run an export with the buttons held, reporting a failure instead of swallowing it. */
  async function exporting(work: () => Promise<void>, failure: string) {
    setBusy(true);
    try {
      await work();
      setError(null);
    } catch {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  const PDF_FAILED = 'Could not build the PDF. Reload the page and try again.';

  /** Hand a finished document to a new tab and let it print itself. */
  function openPrintWindow(jobs: PrintJob[], title: string) {
    const win = window.open('', '_blank');
    if (!win) {
      setError('Your browser blocked the print window. Allow pop-ups for this site, or download the PNG instead.');
      return;
    }
    win.document.write(buildPrintDocument(jobs, title));
    win.document.close();
  }

  /**
   * Render off-screen, then send the whole batch as one print job. Rendering
   * here rather than reusing the preview or the row thumbnails keeps the output
   * at full print resolution and puts each return label right after its label.
   */
  function printJobs(items: LabelJob[], title: string) {
    const back = contact.forPrint();
    return exporting(async () => {
      const rendered = await renderJobs(items, back);
      const jobs = rendered.map(({ canvas, dims: d }) => ({ dataUrl: canvas.toDataURL('image/png'), dims: d }));
      openPrintWindow(jobs, title);
    }, 'Could not render the labels. Reload the page and try again.');
  }

  const currentJob = (): LabelJob => ({ config: snapshot(), size: output.spec() });

  // ---------- queue ----------

  function commitQueue(next: QueuedLabel[]) {
    setQueue(next);
    saveQueue(localStorage, next);
  }

  /** Back to a blank label, keeping the printer and size you're working at. */
  function resetEditor() {
    setConfig({ ...defaultConfig });
    setTitleEdited(false);
    setEditingId(null);
  }

  function saveToQueue() {
    const entry: QueuedLabel = { id: editingId() ?? newId(), config: snapshot(), size: output.spec() };
    const current = queue();
    const at = current.findIndex(item => item.id === entry.id);
    commitQueue(at === -1 ? [...current, entry] : current.map((item, i) => (i === at ? entry : item)));
    resetEditor();
  }

  function editQueued(item: QueuedLabel) {
    setConfig({ ...item.config });
    setTitleEdited(true);
    setEditingId(item.id);
    output.load(item.size);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function removeQueued(id: string) {
    commitQueue(queue().filter(item => item.id !== id));
    if (editingId() === id) {
      resetEditor();
    }
  }

  function printQueue() {
    const items = queue();
    return printJobs(items, `labels-${String(items.length)}`);
  }

  function downloadPdf() {
    const items = [currentJob()];
    const name = fileSlug();
    const back = contact.forPrint();
    return exporting(() => savePdf(items, name, back), PDF_FAILED);
  }

  function downloadQueuePdf() {
    const items = queue();
    const back = contact.forPrint();
    return exporting(() => savePdf(items, `labels-${String(items.length)}`, back), PDF_FAILED);
  }

  /** Replaces the queue with an exported list. The rail asks first when that would drop labels. */
  function importQueue() {
    pickQueueFile(
      items => {
        commitQueue(items);
        resetEditor();
        setError(null);
      },
      () => setError('That file has no labels in it.')
    );
  }

  return (
    <div class='lm-page'>
      <section class='hero'>
        <h1>Deck Box Label Maker</h1>
      </section>

      <Show when={isNarrow()}>
        <div class='lm-warning' role='note'>
          <strong>This tool is built for desktop.</strong>
          <span>
            The label preview needs a wide screen to read at print scale, and the finished label goes to a thermal
            printer on a computer anyway. Open this page on a desktop browser to design and print one.
          </span>
        </div>
      </Show>

      <Show when={!isNarrow()}>
        <div class='lm-shell' classList={{ 'has-queue': queue().length > 0 }}>
          <div class='lm-main'>
            <div class='lm-stage'>
              <div class='lm-stage-media'>
                <div class='lm-paper'>
                  <canvas
                    ref={canvasRef}
                    width={dims().wDots}
                    height={dims().hDots}
                    aria-label='Label preview'
                    role='img'
                  />
                </div>
              </div>
              <div class='lm-stage-foot'>
                <div class='lm-actions'>
                  <button type='button' class='btn btn-primary' onClick={saveToQueue} disabled={isEmpty()}>
                    {editingId() ? 'Save changes' : 'Add to queue'}
                  </button>
                  <Show when={editingId()}>
                    <button type='button' class='btn btn-secondary' onClick={resetEditor}>
                      Cancel edit
                    </button>
                  </Show>
                  {/* Quieter than Add to queue: printing or saving a single label
                is the exception now that the batch is the main path. */}
                  <button
                    type='button'
                    class='btn btn-ghost'
                    onClick={() => void printJobs([currentJob()], fileSlug())}
                    disabled={isEmpty() || busy()}
                  >
                    Print this one
                  </button>
                  <button type='button' class='btn btn-ghost' onClick={download} disabled={isEmpty()}>
                    Download PNG
                  </button>
                  <button
                    type='button'
                    class='btn btn-ghost'
                    onClick={() => void downloadPdf()}
                    disabled={isEmpty() || busy()}
                  >
                    Download PDF
                  </button>
                  <Show when={queue().length === 0}>
                    <button type='button' class='btn btn-ghost' onClick={importQueue}>
                      Import list
                    </button>
                  </Show>
                </div>
                <span class='lm-dims num'>
                  {dims().wDots} × {dims().hDots} dots · {dims().wMm} × {dims().hMm} mm at {dims().dpi} dpi ·{' '}
                  {dims().color ? 'color' : '1-bit'}
                </span>
              </div>
              <Show when={error()}>
                <p class='lm-error' role='alert'>
                  {error()}
                </p>
              </Show>
            </div>

            <div class='lm-controls'>
              <PokemonGroup config={config} setConfig={setConfig} />
              <TextGroup
                config={config}
                setConfig={setConfig}
                title={effectiveTitle()}
                onTitleInput={v => {
                  setTitleEdited(true);
                  setConfig('title', v);
                }}
              />
              <LayoutGroup config={config} setConfig={setConfig} />
              {/* Printer last on purpose: it's a set-once decision, and putting it
            first made every visitor scroll past it to reach the actual design. */}
              <ContactGroup state={contact} dims={dims()} />
              <OutputControls output={output} />
            </div>
          </div>

          {/* The rail only exists once there's something in it, so an empty
            queue costs no space and its arrival is the feedback for adding. */}
          <Show when={queue().length > 0}>
            <QueueRail
              items={queue()}
              editingId={editingId()}
              busy={busy()}
              onPrintAll={() => void printQueue()}
              onDownloadPdf={() => void downloadQueuePdf()}
              onExport={() => exportQueueFile(queue())}
              onImport={importQueue}
              onEdit={editQueued}
              onRemove={removeQueued}
              onClear={() => {
                commitQueue([]);
                setEditingId(null);
              }}
            />
          </Show>
        </div>
      </Show>
    </div>
  );
}
