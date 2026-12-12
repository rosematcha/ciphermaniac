import { createSignal, For, Show } from 'solid-js';
import { createStore } from 'solid-js/store';
import { Segmented } from '@ciphermaniac/design/components/Segmented';
import { PRINTERS, STICKER_SIZES } from '../../lib/labelmaker/printers';
import type { LabelSizeSpec } from '../../lib/labelmaker/queue';

const OUTPUT_OPTIONS = [
  { value: 'thermal' as const, label: 'Thermal printer' },
  { value: 'color' as const, label: 'Color stickers' }
];

const CUSTOM = 'custom';

/**
 * Where the label is headed and at what size. Thermal and sticker sizes are
 * remembered separately, so flipping between them doesn't lose either pick.
 */
export function createOutputState() {
  const [printerId, setPrinterId] = createSignal('ql800');
  const [labelId, setLabelId] = createSignal('dk1209');
  const [color, setColor] = createSignal(false);
  const [stickerId, setStickerId] = createSignal(STICKER_SIZES[0].id);
  const [custom, setCustom] = createStore({ enabled: false, dpi: 300, wMm: 62, hMm: 29 });

  const spec = (): LabelSizeSpec => ({
    printerId: printerId(),
    labelId: color() ? stickerId() : labelId(),
    custom: custom.enabled ? { wMm: custom.wMm, hMm: custom.hMm, dpi: custom.dpi } : null,
    color: color()
  });

  /** Restore the size a queued label was made at. */
  function load(size: LabelSizeSpec) {
    setColor(size.color);
    setCustom(size.custom ? { enabled: true, ...size.custom } : { enabled: false });
    if (size.custom) {
      return;
    }
    if (size.color) {
      setStickerId(size.labelId);
    } else {
      setPrinterId(size.printerId);
      setLabelId(size.labelId);
    }
  }

  return {
    printerId,
    setPrinterId,
    labelId,
    setLabelId,
    color,
    setColor,
    stickerId,
    setStickerId,
    custom,
    setCustom,
    spec,
    load
  };
}

type OutputState = ReturnType<typeof createOutputState>;

function ThermalFields(props: { output: OutputState }) {
  const currentPrinter = () => PRINTERS.find(p => p.id === props.output.printerId()) ?? PRINTERS[0];
  function selectPrinter(v: string) {
    if (v === CUSTOM) {
      props.output.setCustom('enabled', true);
      return;
    }
    props.output.setCustom('enabled', false);
    props.output.setPrinterId(v);
    const p = PRINTERS.find(x => x.id === v);
    if (p && !p.labels.some(l => l.id === props.output.labelId())) {
      props.output.setLabelId(p.labels[0].id);
    }
  }
  return (
    <>
      <div class='lm-field'>
        <label for='lm-printer'>Model</label>
        <select
          id='lm-printer'
          class='select'
          value={props.output.custom.enabled ? CUSTOM : props.output.printerId()}
          onChange={e => selectPrinter(e.currentTarget.value)}
        >
          <For each={PRINTERS}>{p => <option value={p.id}>{p.name}</option>}</For>
          <option value={CUSTOM}>Custom…</option>
        </select>
      </div>
      <Show when={!props.output.custom.enabled}>
        <div class='lm-field'>
          <label for='lm-label-size'>Label size</label>
          <select
            id='lm-label-size'
            class='select'
            value={props.output.labelId()}
            onChange={e => props.output.setLabelId(e.currentTarget.value)}
          >
            <For each={currentPrinter().labels}>{l => <option value={l.id}>{l.name}</option>}</For>
          </select>
        </div>
      </Show>
    </>
  );
}

/** Sticker sizes aren't tied to a printer, so color mode lists them directly. */
function StickerSizeField(props: { output: OutputState }) {
  function select(v: string) {
    props.output.setCustom('enabled', v === CUSTOM);
    if (v !== CUSTOM) {
      props.output.setStickerId(v);
    }
  }
  return (
    <div class='lm-field'>
      <label for='lm-sticker-size'>Sticker size</label>
      <select
        id='lm-sticker-size'
        class='select'
        value={props.output.custom.enabled ? CUSTOM : props.output.stickerId()}
        onChange={e => select(e.currentTarget.value)}
      >
        <For each={STICKER_SIZES}>{l => <option value={l.id}>{l.name}</option>}</For>
        <option value={CUSTOM}>Custom…</option>
      </select>
    </div>
  );
}

/** Color stickers always go out at 300 dpi, so only thermal asks for one. */
function CustomSizeField(props: { output: OutputState }) {
  return (
    <div class='lm-field'>
      <span class='lm-field-label'>Label size</span>
      <div class='lm-pair'>
        <input
          type='number'
          min={10}
          aria-label='Width in mm'
          value={props.output.custom.wMm}
          onInput={e => props.output.setCustom('wMm', Number(e.currentTarget.value))}
        />
        <span aria-hidden='true'>×</span>
        <input
          type='number'
          min={10}
          aria-label='Height in mm'
          value={props.output.custom.hMm}
          onInput={e => props.output.setCustom('hMm', Number(e.currentTarget.value))}
        />
        <span aria-hidden='true'>mm</span>
        <Show when={!props.output.color()}>
          <span aria-hidden='true'>@</span>
          <input
            type='number'
            min={72}
            aria-label='Dots per inch'
            value={props.output.custom.dpi}
            onInput={e => props.output.setCustom('dpi', Number(e.currentTarget.value))}
          />
          <span aria-hidden='true'>dpi</span>
        </Show>
      </div>
    </div>
  );
}

export function OutputControls(props: { output: OutputState }) {
  return (
    <section class='lm-group' aria-label='Printer'>
      <div class='lm-field'>
        <span class='lm-field-label'>Print on</span>
        <Segmented
          ariaLabel='Print on'
          options={OUTPUT_OPTIONS}
          selected={props.output.color() ? 'color' : 'thermal'}
          onSelect={v => props.output.setColor(v === 'color')}
        />
      </div>
      <Show when={props.output.color()} fallback={<ThermalFields output={props.output} />}>
        <StickerSizeField output={props.output} />
      </Show>
      <Show when={props.output.custom.enabled}>
        <CustomSizeField output={props.output} />
      </Show>
      <Show when={!props.output.color()}>
        <p class='lm-note'>
          Thermal printers lay down pure black or nothing, so the label dithers sprite shading into a dot pattern.
        </p>
      </Show>
    </section>
  );
}
