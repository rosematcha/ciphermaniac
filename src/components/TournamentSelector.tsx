import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  type JSX,
  onCleanup,
  onMount,
  Show
} from 'solid-js';
import { fetchFormatsList, fetchTournamentsList, prettyTournamentName, shortTournamentName } from '../lib/data';
import { useTournament } from '../lib/tournamentContext';
import { ONLINE_META_DATE_LABEL, ONLINE_META_LABEL, ONLINE_META_NAME } from '../lib/constants';
import { selectorGroups } from './tournamentSelector/model';
import { dateFormatter } from '../../shared/data/dateFormat';
import { formatIdFromKey, formatLabel, formatScopeKey } from '../../shared/formats/registry';

/**
 * Sticky dropdown in the topnav that switches the global tournament scope.
 */
export function TournamentSelector() {
  const { tournament, setTournament } = useTournament();
  const [tournaments] = createResource(fetchTournamentsList);
  const [formats] = createResource(fetchFormatsList);
  const [open, setOpen] = createSignal(false);
  const [query, setQuery] = createSignal('');
  const [expanded, setExpanded] = createSignal(false);
  let containerRef: HTMLDivElement | undefined;
  let triggerRef: HTMLButtonElement | undefined;

  const groups = createMemo(() =>
    selectorGroups({
      keys: tournaments() ?? [ONLINE_META_NAME],
      formats: formats() ?? [],
      query: query(),
      expanded: expanded(),
      label: shortLabel
    })
  );

  // Reconcile a stale localStorage selection: if the persisted tournament is no
  // longer in the published list (renamed / removed), every report fetch would
  // 404. Once the list loads, fall back to the online-meta default and rewrite
  // storage. Only the value hydrated at mount is checked — a later programmatic
  // selection (e.g. a ?tour= deep link on ArchetypePage) can legitimately name
  // a fresh tournament that the edge-cached tournaments.json doesn't list yet,
  // and must not be clobbered.
  const hydratedSelection = tournament();
  createEffect(() => {
    const list = tournaments();
    const published = formats();
    if (!list || list.length === 0 || !published) {
      return;
    }
    const keys = [...list, ...published.map(format => formatScopeKey(format.id))];
    const current = tournament();
    if (current !== ONLINE_META_NAME && current === hydratedSelection && !keys.includes(current)) {
      setTournament(ONLINE_META_NAME);
    }
  });

  function close() {
    // Focus inside the panel would fall to <body> when it unmounts; hand it back.
    if (containerRef?.contains(document.activeElement)) {
      triggerRef?.focus();
    }
    setOpen(false);
    setQuery('');
    setExpanded(false);
  }

  function pick(t: string) {
    setTournament(t, { history: 'push' });
    close();
  }

  function onDocClick(e: MouseEvent) {
    if (!containerRef) {
      return;
    }
    // The path, not the target: "More..." removes itself before the click
    // reaches the document, and a detached target would read as outside.
    if (!e.composedPath().includes(containerRef)) {
      close();
    }
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape' && open()) {
      close();
    }
  }

  onMount(() => {
    document.addEventListener('click', onDocClick);
    document.addEventListener('keydown', onKey);
  });
  onCleanup(() => {
    document.removeEventListener('click', onDocClick);
    document.removeEventListener('keydown', onKey);
  });

  return (
    <div class='t-selector' ref={containerRef}>
      <button
        ref={triggerRef}
        class='select t-selector-trigger'
        type='button'
        aria-haspopup='dialog'
        aria-expanded={open() ? 'true' : 'false'}
        onClick={() => setOpen(!open())}
        title={prettyTournamentName(tournament())}
      >
        <span class='t-selector-label'>{shortLabel(tournament())}</span>
      </button>
      <Show when={open()}>
        {/* A search field over a list of buttons, walked with Tab: a small
            dialog, not a listbox, which would promise arrow keys. */}
        <div class='menu t-selector-pop' role='dialog' aria-label='Tournament'>
          <input
            class='search'
            type='search'
            placeholder='Search tournaments'
            aria-label='Search tournaments'
            value={query()}
            onInput={e => setQuery(e.currentTarget.value)}
          />
          <div class='t-selector-list' ref={showCurrent}>
            <Show when={groups().online}>
              <SelectorItem active={tournament() === ONLINE_META_NAME} onPick={() => pick(ONLINE_META_NAME)}>
                <span class='primary'>{ONLINE_META_LABEL}</span>
                <span class='secondary'>{ONLINE_META_DATE_LABEL}</span>
              </SelectorItem>
            </Show>
            <Show when={groups().standard.length > 0}>
              <SelectorGroup heading='Standard'>
                <For each={groups().standard}>
                  {t => (
                    <SelectorItem active={t === tournament()} onPick={() => pick(t)}>
                      <span class='primary'>{shortLabel(t)}</span>
                      <span class='secondary'>{datePart(t)}</span>
                    </SelectorItem>
                  )}
                </For>
                <Show when={groups().hasMore}>
                  <button type='button' class='t-selector-more' onClick={() => setExpanded(true)}>
                    More...
                  </button>
                </Show>
              </SelectorGroup>
            </Show>
            <For each={groups().formats}>
              {group => (
                <SelectorGroup heading={group.heading}>
                  <For each={group.entries}>
                    {format => (
                      <SelectorItem
                        active={formatScopeKey(format.id) === tournament()}
                        onPick={() => pick(formatScopeKey(format.id))}
                      >
                        <span class='primary'>{format.label}</span>
                        <Show when={format.window}>
                          <span class='secondary'>{format.window}</span>
                        </Show>
                      </SelectorItem>
                    )}
                  </For>
                </SelectorGroup>
              )}
            </For>
            <Show when={!groups().online && groups().standard.length === 0 && groups().formats.length === 0}>
              <div class='t-selector-empty'>No tournaments match.</div>
            </Show>
          </div>
        </div>
      </Show>
    </div>
  );
}

/** Open with the current row in view, however far down the list it is. */
function showCurrent(list: HTMLElement) {
  queueMicrotask(() => list.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' }));
}

function SelectorGroup(props: { heading: string; children: JSX.Element }) {
  const id = () => `t-selector-${props.heading}`;
  return (
    <div class='t-selector-group' role='group' aria-labelledby={id()}>
      <div class='menu-group' id={id()}>
        {props.heading}
      </div>
      {props.children}
    </div>
  );
}

function SelectorItem(props: { active: boolean; onPick: () => void; children: JSX.Element }) {
  return (
    <button
      type='button'
      class='menu-item t-selector-item'
      aria-current={props.active ? 'true' : undefined}
      onClick={() => props.onPick()}
    >
      {props.children}
    </button>
  );
}

function shortLabel(key: string): string {
  if (key === ONLINE_META_NAME) {
    return ONLINE_META_LABEL;
  }
  const format = formatIdFromKey(key);
  if (format) {
    return formatLabel(format);
  }
  const m = key.match(/^\d{4}-\d{2}-\d{2},\s*(.+)$/);
  return shortTournamentName(m ? m[1] : key);
}

function datePart(key: string): string {
  const m = key.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) {
    return '';
  }
  const [, y, mo, d] = m;
  const date = new Date(Number(y), Number(mo) - 1, Number(d));
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  return dateFormatter({ month: 'short', day: 'numeric', year: 'numeric' }).format(date);
}
