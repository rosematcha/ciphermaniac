import { createMemo, createSignal, For, Index, type JSX, Match, onCleanup, onMount, Show, Switch } from 'solid-js';
import { Portal } from 'solid-js/web';
import { CardImage } from '../../components/CardImage';
import { BottomSheet } from '../../components/BottomSheet';
import type { ListsState } from './listsControls';
import {
  type CardRule,
  type FilterPool,
  isFiltered,
  isNone,
  menuRows,
  partners,
  ruleBadge,
  ruleTag,
  ruleText,
  searchGroups,
  type SearchRow,
  sharesFor,
  stripCards,
  subset
} from './filterModel';
import '../../styles/deck-lists.css';
import '../../styles/pages/archetype-lists.css';
import '../../styles/pages/archetype-filters.css';

/** Where a phone takes the menus as bottom sheets; matches the CSS. */
const PHONE_QUERY = '(max-width: 760px)';
const CARD_MENU_WIDTH = 440;
const SEARCH_MENU_WIDTH = 400;
const MENU_GAP = 8;

type Menu =
  | {
      kind: 'card';
      key: string;
      /** Cards stepped through to get here (via Often with), oldest first. */
      trail: string[];
      fromSearch: boolean;
      x: number;
      y: number;
    }
  | { kind: 'search'; x: number; y: number };

const pct = (n: number): string => `${Math.round(n)}%`;

function usePhone(): () => boolean {
  const query = typeof matchMedia === 'function' ? matchMedia(PHONE_QUERY) : null;
  const [phone, setPhone] = createSignal(query?.matches ?? false);
  const onChange = (e: MediaQueryListEvent) => setPhone(e.matches);
  query?.addEventListener('change', onChange);
  onCleanup(() => query?.removeEventListener('change', onChange));
  return phone;
}

interface FilterStripProps {
  pool: FilterPool | undefined;
  state: ListsState;
  label: string;
  onMenu: () => void;
}

/**
 * The card filter shared by All cards and Lists: a strip of card art (a search, the filtered
 * cards, the techs, then the staples whose count splits), the filters as chips under it, and a
 * menu for the tapped card. A phone takes the menus as bottom sheets.
 */
export function FilterStrip(props: FilterStripProps) {
  const phone = usePhone();
  const [menu, setMenu] = createSignal<Menu | null>(null);
  const [query, setQuery] = createSignal('');
  let lastQuery = '';
  let searchScroll = 0;
  let stripEl: HTMLDivElement | undefined;
  let popEl: HTMLDivElement | undefined;

  const strip = createMemo(() => (props.pool ? stripCards(props.pool, props.state.spec()) : { main: [], split: [] }));
  const byKey = createMemo(() => new Map([...strip().main, ...strip().split].map(t => [t.key, t])));
  const mainKeys = createMemo(() => strip().main.map(t => t.key));
  const splitKeys = createMemo(() => strip().split.map(t => t.key));
  const count = createMemo(() => (props.pool ? subset(props.pool, props.state.spec()).length : 0));
  const ruleFor = (key: string) => props.state.rules().find(r => r.key === key);
  const label = (key: string) => props.pool?.labels.get(key) ?? props.pool?.faces.get(key)?.name ?? '';

  /** Centred under what opened it, kept inside the strip's edges. */
  const placeUnder = (el: Element, width: number) => {
    const b = el.getBoundingClientRect();
    const edge = (stripEl ?? el).getBoundingClientRect();
    const left = Math.max(edge.left, Math.min(b.left + b.width / 2 - width / 2, edge.right - width));
    return { x: left + scrollX, y: b.bottom + scrollY + MENU_GAP };
  };
  const close = () => {
    setMenu(null);
    setQuery('');
    lastQuery = '';
    searchScroll = 0;
  };
  const openCard = (key: string, el: Element) => {
    const open = menu();
    if (open?.kind === 'card' && open.key === key) {
      close();
      return;
    }
    setQuery('');
    setMenu({ kind: 'card', key, trail: [], fromSearch: false, ...placeUnder(el, CARD_MENU_WIDTH) });
    props.onMenu();
  };
  const openSearch = (el: Element) => {
    if (menu()?.kind === 'search') {
      close();
      return;
    }
    close();
    setMenu({ kind: 'search', ...placeUnder(el, SEARCH_MENU_WIDTH) });
    props.onMenu();
  };
  /** Move within an open menu, keeping its place on the page. */
  const nav = {
    /** A card picked in the search; Back returns to the search as it was. */
    fromSearch: (key: string) => {
      const open = menu();
      if (open) {
        lastQuery = query();
        setQuery('');
        setMenu({ kind: 'card', key, trail: [], fromSearch: true, x: open.x, y: open.y });
      }
    },
    /** An Often with card; Back returns to this one. */
    partner: (key: string) => {
      const open = menu();
      if (open?.kind === 'card') {
        setMenu({ ...open, key, trail: [...open.trail, open.key] });
      }
    },
    back: () => {
      const open = menu();
      if (open?.kind !== 'card') {
        return;
      }
      if (open.trail.length > 0) {
        setMenu({ ...open, key: open.trail[open.trail.length - 1], trail: open.trail.slice(0, -1) });
        return;
      }
      setQuery(lastQuery);
      setMenu({ kind: 'search', x: open.x, y: open.y });
    }
  };
  /** Where Back goes from a card menu, if anywhere. */
  const backLabel = (open: Extract<Menu, { kind: 'card' }>): string | null => {
    const prev = open.trail[open.trail.length - 1];
    if (prev) {
      return props.pool?.faces.get(prev)?.name ?? null;
    }
    return open.fromSearch ? 'Search' : null;
  };

  onMount(() => {
    const onDown = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (!menu() || phone() || !target) {
        return;
      }
      if (popEl?.contains(target) || target.closest('.arche-strip, .arche-chips')) {
        return;
      }
      close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && menu() && !phone()) {
        close();
      }
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    onCleanup(() => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    });
  });

  const focused = (key: string) => {
    const open = menu();
    return open?.kind === 'card' && open.key === key;
  };
  const frame = (key: string) => (
    <Show when={byKey().get(key)}>
      {t => (
        <button
          type='button'
          class='lists-frame arche-frame'
          classList={{
            'is-picked': Boolean(ruleFor(key)) && !isNone(ruleFor(key)!),
            'is-out': Boolean(ruleFor(key)) && isNone(ruleFor(key)!),
            'is-focus': focused(key)
          }}
          title={`${label(key)} · in ${pct(t().share)} of lists`}
          aria-label={label(key)}
          aria-haspopup='dialog'
          onClick={e => openCard(key, e.currentTarget)}
        >
          <CardImage set={t().card.set} number={t().card.number} size='xs' alt={t().card.name} />
          <Show when={ruleFor(key)}>{rule => <b class='arche-frame-badge'>{ruleBadge(rule())}</b>}</Show>
        </button>
      )}
    </Show>
  );

  const body = (): JSX.Element => (
    <Show when={props.pool && menu()}>
      <Switch>
        <Match when={menu()?.kind === 'card' && (menu() as Extract<Menu, { kind: 'card' }>)}>
          {open => (
            <CardMenu
              pool={props.pool!}
              state={props.state}
              cardKey={open().key}
              backLabel={backLabel(open())}
              phone={phone()}
              count={count()}
              nav={nav}
              onClose={close}
            />
          )}
        </Match>
        <Match when={menu()?.kind === 'search'}>
          <SearchMenu
            pool={props.pool!}
            state={props.state}
            label={props.label}
            phone={phone()}
            count={count()}
            query={query()}
            onQuery={setQuery}
            scrollTop={searchScroll}
            onScrolled={top => (searchScroll = top)}
            onPick={nav.fromSearch}
            onClose={close}
          />
        </Match>
      </Switch>
    </Show>
  );

  return (
    <>
      <div class='lists-techs arche-strip' ref={stripEl}>
        <div class='lists-frames' role='group' aria-label='Filter by card'>
          <button
            type='button'
            class='lists-frame arche-strip-add'
            classList={{ 'is-focus': menu()?.kind === 'search' }}
            disabled={!props.pool}
            aria-label='Find a card'
            aria-haspopup='dialog'
            title='Find a card'
            onClick={e => openSearch(e.currentTarget)}
          >
            +
          </button>
          <For each={mainKeys()}>{frame}</For>
          <Show when={splitKeys().length > 0}>
            <span class='arche-strip-gap' aria-hidden='true' />
            <For each={splitKeys()}>{frame}</For>
          </Show>
        </div>
      </div>
      <Chips state={props.state} pool={props.pool} count={count()} onOpen={openCard} />
      <Show
        when={phone()}
        fallback={
          <Show when={menu()}>
            {open => (
              <Portal>
                <div
                  ref={popEl}
                  class='arche-menu'
                  classList={{ 'is-search': open().kind === 'search' }}
                  role='dialog'
                  aria-label={open().kind === 'search' ? 'Find a card' : 'Filter by this card'}
                  style={{ top: `${open().y}px`, left: `${open().x}px` }}
                >
                  {body()}
                </div>
              </Portal>
            )}
          </Show>
        }
      >
        <BottomSheet
          open={menu() !== null}
          onClose={close}
          bare
          focusSheet={menu()?.kind === 'search'}
          class='arche-menu-sheet'
          title={menu()?.kind === 'search' ? 'Find a card' : 'Filter by this card'}
        >
          {body()}
        </BottomSheet>
      </Show>
    </>
  );
}

/** How many lists the filters leave, then the filters as chips: tap one to open its menu, × drops it. */
function Chips(props: {
  state: ListsState;
  pool: FilterPool | undefined;
  count: number;
  onOpen: (key: string, el: Element) => void;
}) {
  const text = (rule: CardRule) => ruleText(rule, props.pool?.labels.get(rule.key));
  return (
    <Show when={props.pool && isFiltered(props.state.spec())}>
      <div class='arche-chips'>
        <span class='arche-chips-count'>
          {props.count.toLocaleString()} of {props.pool!.lists.length.toLocaleString()} lists
        </span>
        <For each={props.state.rules()}>
          {rule => (
            <span class='arche-chip' classList={{ 'is-out': isNone(rule) }}>
              <button
                type='button'
                class='arche-chip-name'
                aria-haspopup='dialog'
                onClick={e => props.onOpen(rule.key, e.currentTarget)}
              >
                {text(rule)}
              </button>
              <button
                type='button'
                class='arche-chip-x'
                aria-label={`Remove ${text(rule)}`}
                onClick={() => props.state.dropRule(rule.key)}
              >
                ×
              </button>
            </span>
          )}
        </For>
        <Show when={props.state.rules().length > 1}>
          <button type='button' class='link-btn arche-chips-clear' onClick={() => props.state.clearRules()}>
            Clear
          </button>
        </Show>
      </div>
    </Show>
  );
}

function CloseButton(props: { onClose: () => void }) {
  return (
    <button type='button' class='arche-menu-x' aria-label='Close' onClick={() => props.onClose()}>
      ×
    </button>
  );
}

const Tick = (): JSX.Element => (
  <svg class='arche-tick' viewBox='0 0 16 16' aria-hidden='true'>
    <path
      d='M3 8.5l3.2 3L13 4.5'
      fill='none'
      stroke='currentColor'
      stroke-width='2'
      stroke-linecap='round'
      stroke-linejoin='round'
    />
  </svg>
);

interface Nav {
  partner: (key: string) => void;
  back: () => void;
}

interface CardMenuProps {
  pool: FilterPool;
  state: ListsState;
  cardKey: string;
  /** Where Back goes ("Search" or the previous card's name); none on a menu opened from the page. */
  backLabel: string | null;
  phone: boolean;
  count: number;
  nav: Nav;
  onClose: () => void;
}

/**
 * One card's menu: with it, each count it is run at, without it, and the cards most often run
 * beside it. The rows never change while it is open; tapping the ticked one clears the filter.
 */
function CardMenu(props: CardMenuProps) {
  const face = () => props.pool.faces.get(props.cardKey);
  const rows = createMemo(() => menuRows(props.pool, props.state.spec(), props.cardKey));
  const often = createMemo(() => partners(props.pool, props.state.spec(), props.cardKey));
  return (
    <Show when={face()}>
      {card => (
        <div class='arche-cmenu'>
          <div class='arche-cmenu-art'>
            <CardImage set={card().set} number={card().number} size='sm' alt={card().name} lazy={false} />
          </div>
          <div class='arche-menu-head'>
            <div class='arche-menu-title'>
              <Show when={props.backLabel}>
                {label => (
                  <button type='button' class='link-btn arche-menu-back' onClick={() => props.nav.back()}>
                    ‹ {label()}
                  </button>
                )}
              </Show>
              <h2 class='arche-cmenu-name'>{props.pool.labels.get(props.cardKey) ?? card().name}</h2>
              <Show when={props.phone}>
                <span class='arche-menu-count'>{props.count.toLocaleString()} lists</span>
              </Show>
            </div>
            <CloseButton onClose={props.onClose} />
          </div>
          <div class='arche-cmenu-rows' role='group' aria-label={`Lists by their ${card().name}`}>
            {/* By position, so a pick re-ticks the rows in place and focus stays on the one pressed;
                keyed by card, so another card's rows are new and a tick shows only for a pick. */}
            <Show when={props.cardKey} keyed>
              {key => (
                <Index each={rows()}>
                  {row => (
                    <button
                      type='button'
                      class='arche-cmenu-row'
                      classList={{ 'is-on': row().on, 'is-zero': row().lists === 0 }}
                      disabled={row().lists === 0 && !row().on}
                      aria-pressed={row().on}
                      onClick={() =>
                        row().on ? props.state.dropRule(key) : props.state.setRule(key, card(), row().allow)
                      }
                    >
                      <span class='arche-cmenu-tick'>
                        <Tick />
                      </span>
                      <span class='arche-cmenu-label'>{row().label}</span>
                      <span class='arche-cmenu-pct'>{pct(row().pct)}</span>
                    </button>
                  )}
                </Index>
              )}
            </Show>
          </div>
          <Show when={often().length > 0}>
            <p class='arche-cmenu-often'>
              Often with{' '}
              <For each={often()}>
                {(p, i) => (
                  <>
                    {i() > 0 ? ', ' : ''}
                    <span class='arche-cmenu-often-i'>
                      <button type='button' class='link-btn' onClick={() => props.nav.partner(p.key)}>
                        {props.pool.labels.get(p.key) ?? p.card.name}
                      </button>{' '}
                      {pct(p.inside * 100)}
                    </span>
                  </>
                )}
              </For>
            </p>
          </Show>
        </div>
      )}
    </Show>
  );
}

interface SearchMenuProps {
  pool: FilterPool;
  state: ListsState;
  label: string;
  phone: boolean;
  count: number;
  query: string;
  onQuery: (q: string) => void;
  /** Where the idle list was scrolled to, kept across a trip to a card and back. */
  scrollTop: number;
  onScrolled: (top: number) => void;
  onPick: (key: string) => void;
  onClose: () => void;
}

/** Search every card of the archetype; idle, the filtered cards and what the filters make common. */
function SearchMenu(props: SearchMenuProps) {
  let input: HTMLInputElement | undefined;
  let list: HTMLDivElement | undefined;
  // Shares hang on the filters alone, so typing only re-filters names.
  const shares = createMemo(() => sharesFor(props.pool, props.state.spec()));
  const groups = createMemo(() => searchGroups(props.pool, props.state.spec(), props.query, shares()));
  onMount(() => {
    if (!props.phone) {
      input?.focus();
    }
    if (list && !props.query) {
      list.scrollTop = props.scrollTop;
    }
  });
  const onKey = (e: KeyboardEvent) => {
    const first = groups()[0]?.rows[0];
    if (e.key === 'Enter' && first) {
      e.preventDefault();
      props.onPick(first.key);
    }
  };
  return (
    <div class='arche-smenu'>
      <div class='arche-smenu-head'>
        <input
          ref={input}
          type='search'
          class='search arche-smenu-input'
          placeholder='Search cards…'
          aria-label='Search cards'
          autocomplete='off'
          value={props.query}
          onInput={e => {
            props.onQuery(e.currentTarget.value);
            if (list) {
              list.scrollTop = 0;
            }
          }}
          onKeyDown={onKey}
        />
        <CloseButton onClose={props.onClose} />
      </div>
      <Show when={props.phone}>
        <p class='arche-menu-count'>{props.count.toLocaleString()} lists</p>
      </Show>
      <div
        ref={list}
        class='arche-smenu-list'
        onScroll={e => {
          if (!props.query) {
            props.onScrolled(e.currentTarget.scrollTop);
          }
        }}
      >
        <For
          each={groups()}
          fallback={
            <Show when={props.query.trim()}>
              <p class='arche-smenu-none'>
                No card called “{props.query.trim()}” in {props.label} lists.
              </p>
            </Show>
          }
        >
          {group => (
            <div class='arche-smenu-group'>
              <Show when={group.label}>
                <p class='arche-smenu-group-label'>{group.label}</p>
              </Show>
              <For each={group.rows}>
                {row => (
                  <SearchRowButton
                    row={row}
                    label={props.pool.labels.get(row.key) ?? row.card.name}
                    onPick={props.onPick}
                  />
                )}
              </For>
            </div>
          )}
        </For>
      </div>
    </div>
  );
}

function SearchRowButton(props: { row: SearchRow; label: string; onPick: (key: string) => void }) {
  const tag = () => {
    const { rule } = props.row;
    if (rule) {
      return ruleTag(rule);
    }
    return props.row.tag ?? '';
  };
  return (
    <button
      type='button'
      class='arche-srow'
      classList={{ 'is-set': Boolean(props.row.rule) }}
      onClick={() => props.onPick(props.row.key)}
    >
      <CardImage set={props.row.card.set} number={props.row.card.number} size='xs' alt='' />
      <span class='arche-srow-name'>{props.label}</span>
      <span class='arche-srow-tag'>{tag()}</span>
      <Show when={!props.row.rule}>
        <span class='arche-srow-pct'>{pct(props.row.share)}</span>
      </Show>
    </button>
  );
}
