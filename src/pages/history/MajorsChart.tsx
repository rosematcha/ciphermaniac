import { createEffect, createMemo, createSignal, For, type JSX, on, onCleanup, onMount, Show } from 'solid-js';
import type { Major, Place } from './model';
import { PlaceTitle } from './PlaceTitle';

/** Movement under this between press and release is a click, not a drag. */
const CLICK_PX = 5;

/**
 * A bar for every major that played it. Nothing is picked until the reader
 * hovers, drags or uses the arrow keys; then the header names that major and
 * opens it. One invisible slider over the bars takes every kind of input.
 */
export function MajorsChart(props: {
  majors: Major[];
  upTo: string;
  /** A major Back has returned to, picked again. */
  left: string | null;
  link: (place: Place, body: JSX.Element, className?: string) => JSX.Element;
}) {
  const [picked, setPicked] = createSignal<number | null>(null);
  const major = () => {
    const index = picked();
    return index === null ? null : (props.majors[index] ?? null);
  };
  createEffect(
    on(
      () => props.left,
      left => {
        const index = props.majors.findIndex(({ key }) => key === left);
        setPicked(index < 0 ? null : index);
      }
    )
  );
  const years = createMemo(() => {
    const groups: { year: string; first: number; majors: Major[] }[] = [];
    props.majors.forEach((entry, index) => {
      const open = groups.at(-1);
      if (open?.year === entry.year) {
        open.majors.push(entry);
      } else {
        groups.push({ year: entry.year, first: index, majors: [entry] });
      }
    });
    return groups;
  });

  let box!: HTMLDivElement;
  let pressedAt: number | null = null;
  const open = () => box.querySelector<HTMLAnchorElement>('a.hx-place')?.click();
  const pickNearest = (event: PointerEvent) => {
    const distance = (bar: Element) => {
      const { left, right } = bar.getBoundingClientRect();
      return Math.abs(event.clientX - (left + right) / 2);
    };
    const distances = [...box.querySelectorAll('.hx-bar')].map(distance);
    setPicked(distances.indexOf(Math.min(...distances)));
  };
  const move = (event: PointerEvent) => {
    if (event.pointerType === 'mouse' || pressedAt !== null) {
      pickNearest(event);
    }
  };
  const press = (event: PointerEvent) => {
    pressedAt = event.clientX;
    pickNearest(event);
  };
  const release = (event: PointerEvent) => {
    const still = pressedAt !== null && Math.abs(event.clientX - pressedAt) < CLICK_PX;
    pressedAt = null;
    // A finger picks first and opens from the header; a mouse has already seen the name.
    if (event.pointerType === 'mouse' && still) {
      open();
    }
  };
  const key = (event: KeyboardEvent & { currentTarget: HTMLInputElement }) => {
    if (event.key === 'Enter') {
      open();
    } else if (picked() === null && event.key.startsWith('Arrow')) {
      // The slider rests on the newest major, so the first arrow picks it instead of moving off it.
      event.preventDefault();
      setPicked(event.currentTarget.valueAsNumber);
    }
  };
  const leave = (event: PointerEvent) => {
    if (event.pointerType === 'mouse' && pressedAt === null && !box.contains(document.activeElement)) {
      setPicked(null);
    }
  };
  const outside = (event: PointerEvent) => {
    if (!box.contains(event.target as Node)) {
      setPicked(null);
    }
  };
  onMount(() => {
    document.addEventListener('pointerdown', outside);
    onCleanup(() => document.removeEventListener('pointerdown', outside));
  });

  return (
    <div
      ref={box}
      class='hx-majors'
      onPointerLeave={leave}
      onFocusOut={event => {
        if (event.relatedTarget && !box.contains(event.relatedTarget as Node)) {
          setPicked(null);
        }
      }}
    >
      <Show
        keyed
        when={major()}
        fallback={
          <div class='hx-place'>
            <PlaceTitle name='Majors' line={props.upTo} />
          </div>
        }
      >
        {entry => props.link(entry, <PlaceTitle name={entry.name} line={entry.line} />, 'hx-place')}
      </Show>
      <div class='hx-strip' classList={{ 'has-pick': picked() !== null }}>
        <div class='hx-years' aria-hidden='true'>
          <For each={years()}>
            {group => (
              <div class='hx-year' style={{ 'flex-grow': group.majors.length }}>
                <div class='hx-bars'>
                  <For each={group.majors}>
                    {(entry, index) => (
                      <i
                        class='hx-bar'
                        classList={{ 'is-on': picked() === group.first + index() }}
                        style={{ height: `${entry.height * 100}%` }}
                      />
                    )}
                  </For>
                </div>
                <span>{group.year}</span>
              </div>
            )}
          </For>
        </div>
        <input
          type='range'
          min='0'
          max={props.majors.length - 1}
          value={picked() ?? props.majors.length - 1}
          aria-label='Major'
          aria-valuetext={major() ? `${major()!.name}, ${major()!.line}` : 'None picked'}
          onPointerMove={move}
          onPointerDown={press}
          onPointerUp={release}
          onPointerCancel={() => (pressedAt = null)}
          onKeyDown={key}
          onInput={event => {
            if (pressedAt === null) {
              setPicked(event.currentTarget.valueAsNumber);
            }
          }}
        />
      </div>
    </div>
  );
}
