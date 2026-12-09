import { createEffect, createSignal, For, onMount, Show } from 'solid-js';
import { createStore } from 'solid-js/store';
import { type Contact, emptyContact, hasContact, loadContact, saveContact } from '../../lib/labelmaker/contact';
import { type LabelDims } from '../../lib/labelmaker/printers';
import { renderReturnLabel } from '../../lib/labelmaker/returnLabel';

const FIELDS: { key: keyof Contact; label: string; inputmode: 'text' | 'tel' | 'email'; autocomplete: string }[] = [
  { key: 'name', label: 'Name', inputmode: 'text', autocomplete: 'name' },
  { key: 'phone', label: 'Phone', inputmode: 'tel', autocomplete: 'tel' },
  { key: 'email', label: 'Email', inputmode: 'email', autocomplete: 'email' },
  { key: 'discord', label: 'Discord', inputmode: 'text', autocomplete: 'off' }
];

/** Owner details, kept in this browser, for the return label printed with each deck label. */
export function createContactState() {
  const [contact, setContact] = createStore<Contact>({ ...emptyContact });
  const [withEach, setWithEach] = createSignal(false);
  onMount(() => setContact(loadContact(localStorage)));
  function update(key: keyof Contact, value: string) {
    setContact(key, value);
    saveContact(localStorage, { ...contact });
  }
  /** The details to print a return label from, or null when none goes out. */
  const forPrint = () => (withEach() && hasContact(contact) ? { ...contact } : null);
  return { contact, update, withEach, setWithEach, forPrint };
}

type ContactState = ReturnType<typeof createContactState>;

function ReturnPreview(props: { contact: Contact; dims: LabelDims }) {
  let ref: HTMLCanvasElement | undefined;
  createEffect(() => {
    const canvas = ref;
    if (canvas) {
      void renderReturnLabel(canvas, { ...props.contact }, props.dims);
    }
  });
  return (
    <canvas
      ref={ref}
      class='lm-return-preview'
      width={props.dims.wDots}
      height={props.dims.hDots}
      aria-label='Return label preview'
      role='img'
    />
  );
}

/** Off by default: the return label only exists once someone asks for it. */
export function ContactGroup(props: { state: ContactState; dims: LabelDims }) {
  return (
    <section class='lm-group'>
      <h2>If found</h2>
      <label class='lm-check'>
        <input
          type='checkbox'
          checked={props.state.withEach()}
          onChange={e => props.state.setWithEach(e.currentTarget.checked)}
        />
        Print a return label with each label
      </label>
      <Show when={props.state.withEach()}>
        <For each={FIELDS}>
          {field => (
            <div class='lm-field'>
              <label for={`lm-contact-${field.key}`}>{field.label}</label>
              <input
                id={`lm-contact-${field.key}`}
                type='text'
                inputmode={field.inputmode}
                autocomplete={field.autocomplete}
                value={props.state.contact[field.key]}
                onInput={e => props.state.update(field.key, e.currentTarget.value)}
              />
            </div>
          )}
        </For>
        <ReturnPreview contact={props.state.contact} dims={props.dims} />
      </Show>
    </section>
  );
}
