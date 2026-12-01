import { type Component, createMemo, For, Show } from 'solid-js';
import type { BoardProps } from './Boards';
import type { Selection } from './Slip';
import type { DraftStore } from './store';

/**
 * The picks each event keeps for itself, its featured players or its top
 * tables. On a weekend board (shared/draft/board) every event gets its own
 * board under its name, on a store of its own, and a pick names its event; off
 * a board it's the one board as before.
 */
export function EventBoards(props: {
  store: DraftStore;
  selected: Selection | null;
  onPick: (sel: Selection | null) => void;
  Board: Component<BoardProps>;
}) {
  const slugs = createMemo(() => props.store.book().parts.flatMap(p => (p.event ? [p.event.slug] : [])), [], {
    equals: (a, b) => a.join() === b.join()
  });
  return (
    <Show when={slugs().length > 1} fallback={<props.Board {...props} />}>
      <For each={slugs()}>
        {slug => {
          const store = props.store.scope(slug);
          const head = `dr-event-${slug}`;
          return (
            <>
              <h2 id={head} class='dr-narrow dr-h3 dr-board-event'>
                {store.book().event?.name}
              </h2>
              <props.Board
                store={store}
                head={head}
                selected={props.selected?.slug === slug ? props.selected : null}
                onPick={sel => props.onPick(sel && { ...sel, slug })}
              />
            </>
          );
        }}
      </For>
    </Show>
  );
}
