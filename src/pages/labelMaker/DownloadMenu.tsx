import { For } from 'solid-js';

interface MenuItem {
  label: string;
  run: () => void;
}

/**
 * The one-label outputs, folded behind one button now that the queue is the
 * main path. A native popover gives light dismiss and Escape for free; it only
 * needs placing under its button, since anchor positioning isn't everywhere yet.
 * Placing it on beforetoggle means its first frame already sits there.
 */
export function DownloadMenu(props: { items: MenuItem[]; disabled: boolean }) {
  let button: HTMLButtonElement | undefined;
  let menu: HTMLDivElement | undefined;

  function place(e: ToggleEvent) {
    if (e.newState === 'open' && button && menu) {
      const r = button.getBoundingClientRect();
      menu.style.top = `${String(r.bottom + 4)}px`;
      menu.style.left = `${String(r.left)}px`;
    }
  }

  return (
    <>
      <button
        ref={button}
        type='button'
        class='btn btn-ghost'
        popovertarget='lm-download-menu'
        disabled={props.disabled}
      >
        Download…
      </button>
      <div ref={menu} id='lm-download-menu' class='menu lm-menu' popover='auto' on:beforetoggle={place}>
        <For each={props.items}>
          {item => (
            <button
              type='button'
              class='menu-item'
              onClick={() => {
                menu?.hidePopover();
                item.run();
              }}
            >
              {item.label}
            </button>
          )}
        </For>
      </div>
    </>
  );
}
