import { createMemo, createResource, createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { A, useSearchParams } from '@solidjs/router';
import { fetchSetImpact } from '../lib/data/setImpact';
import { resolved } from '../lib/resource';
import { Section } from '../components/Section';
import { Segmented } from '@ciphermaniac/design/components/Segmented';
import { SortTh } from '@ciphermaniac/design/components/SortTh';
import { TableSkeleton } from '@ciphermaniac/design/components/TableSkeleton';
import { EmptyState } from '../components/EmptyState';
import { CardImage } from '../components/CardImage';
import { SetPanel } from './setImpact/SetPanel';
import { Note, NOTES } from './setImpact/notes';
import type { SetImpactAttribution } from '../../shared/setImpact/types';
import {
  defaultDirection,
  formatShare,
  MIN_MAJORS,
  type SetImpactRow,
  setImpactRows,
  type SetImpactSortColumn,
  type SortDirection,
  sortSetImpactRows
} from '../utils/setImpactRows';
import '../styles/pages/set-impact.css';

const ATTRIBUTION_OPTIONS: { value: SetImpactAttribution; label: string }[] = [
  { value: 'new', label: 'New to Standard' },
  { value: 'legal', label: 'Keeps it legal' }
];
const THUMBNAILS = 4;
// The detail sits beside the table on desktop. Inline, it spans only the visible columns.
function createInlineSpan() {
  const phone = window.matchMedia('(max-width: 640px)');
  const inline = window.matchMedia('(max-width: 900px)');
  const columns = () => (inline.matches ? COLUMNS.length + 1 - (phone.matches ? 2 : 0) : 0);
  const [span, setSpan] = createSignal(columns());
  const update = () => setSpan(columns());
  for (const query of [phone, inline]) {
    query.addEventListener('change', update);
    onCleanup(() => query.removeEventListener('change', update));
  }
  return span;
}

export function SetImpactPage() {
  const [payload] = createResource(fetchSetImpact);
  const data = () => resolved(payload);

  // The toggle lives in the URL so a shared link lands on the same view; the
  // default is omitted to keep the bare path canonical.
  const [params, setParams] = useSearchParams<{ attr?: string }>();
  const attribution = (): SetImpactAttribution => (params.attr === 'legal' ? 'legal' : 'new');

  const [sortColumn, setSortColumn] = createSignal<SetImpactSortColumn>('lifetime');
  const [sortDirection, setSortDirection] = createSignal<SortDirection>('descending');
  const toggleSort = (column: SetImpactSortColumn) => {
    if (sortColumn() === column) {
      setSortDirection(direction => (direction === 'ascending' ? 'descending' : 'ascending'));
      return;
    }
    setSortColumn(column);
    setSortDirection(defaultDirection(column));
  };

  const span = createInlineSpan();
  const derived = createMemo(() => {
    const loaded = data();
    return loaded ? setImpactRows(loaded, attribution()) : [];
  });

  const rows = createMemo(() => sortSetImpactRows(derived(), sortColumn(), sortDirection()));

  // The panel shows the picked set, or the table's first row until one is picked.
  const [picked, setPicked] = createSignal<string | null>(null);
  const selected = () => rows().find(row => row.code === picked()) ?? rows()[0];

  onMount(() => {
    document.title = 'Pokémon TCG set impact | Ciphermaniac';
  });

  return (
    <>
      <section class='hero'>
        <h1>Set Impact</h1>
      </section>

      <Section>
        <div class='set-impact-controls'>
          <div class='set-impact-control'>
            <Segmented<SetImpactAttribution>
              options={ATTRIBUTION_OPTIONS}
              selected={attribution()}
              onSelect={next => setParams({ attr: next === 'new' ? undefined : next }, { replace: true })}
              ariaLabel='Credit reprints to'
            />
            <Note text={NOTES.attribution} />
          </div>
        </div>
      </Section>

      <Section>
        <Show
          when={data()}
          fallback={
            <Show
              when={payload.error}
              fallback={<TableSkeleton class='set-impact-table' columns={[...COLUMNS, ART_COLUMN]} />}
            >
              <EmptyState title='Set Impact data unavailable' description="The data file didn't load." />
            </Show>
          }
        >
          <div class='set-impact-layout'>
            <div>
              <ImpactTable
                rows={rows()}
                span={span()}
                sortColumn={sortColumn()}
                sortDirection={sortDirection()}
                onSort={toggleSort}
                selected={selected()?.code ?? null}
                onSelect={setPicked}
              />
              <p class='set-impact-note'>* Predicted. Greyed sets were seen at fewer than {MIN_MAJORS} majors.</p>
            </div>
            <Show when={!span() && selected()}>
              {row => (
                <aside class='set-impact-panel'>
                  <SetPanel row={row()} />
                </aside>
              )}
            </Show>
          </div>
        </Show>
      </Section>
    </>
  );
}

const COLUMNS: { column: SetImpactSortColumn; label: string; class: string; note?: string; width: string }[] = [
  { column: 'name', label: 'Set', class: 'col-name', width: '55%' },
  { column: 'majors', label: 'Majors', class: 'num col-secondary', note: NOTES.majors, width: '36px' },
  { column: 'perMajor', label: 'Cards per deck', class: 'num', note: NOTES.perMajor, width: '36px' },
  { column: 'lifetime', label: 'Lifetime', class: 'num set-impact-lifetime', note: NOTES.lifetime, width: '100%' }
];
const ART_COLUMN = { label: 'Most played', class: 'col-secondary set-impact-art', width: '110px' };

function ImpactTable(props: {
  rows: SetImpactRow[];
  span: number;
  sortColumn: SetImpactSortColumn;
  sortDirection: SortDirection;
  onSort: (column: SetImpactSortColumn) => void;
  selected: string | null;
  onSelect: (code: string) => void;
}) {
  const maxLifetime = createMemo(() => Math.max(0, ...props.rows.filter(row => row.ranked).map(row => row.lifetime)));
  return (
    <div class='table-wrap set-impact-table'>
      <table class='data' aria-label='Set impact'>
        <thead>
          <tr>
            <For each={COLUMNS}>
              {col => (
                <SortTh
                  class={col.class}
                  sort={props.sortColumn === col.column ? props.sortDirection : 'none'}
                  onSort={() => props.onSort(col.column)}
                  note={col.note ? <Note text={col.note} /> : undefined}
                >
                  {col.label}
                </SortTh>
              )}
            </For>
            <th class={ART_COLUMN.class}>
              {ART_COLUMN.label} <Note text={NOTES.mostPlayed} />
            </th>
          </tr>
        </thead>
        <tbody>
          <For each={props.rows}>
            {row => (
              <ImpactRow
                row={row}
                maxLifetime={maxLifetime()}
                span={props.span}
                selected={props.selected === row.code}
                onSelect={() => props.onSelect(row.code)}
              />
            )}
          </For>
        </tbody>
      </table>
    </div>
  );
}

/**
 * One set. The whole row picks it for the panel; the name is also a button so
 * the pick is reachable from the keyboard. On a phone the panel opens as a row
 * under the set instead of beside the table.
 */
function ImpactRow(props: {
  row: SetImpactRow;
  maxLifetime: number;
  span: number;
  selected: boolean;
  onSelect: () => void;
}) {
  const width = () => (props.maxLifetime > 0 ? Math.min(100, (props.row.lifetime / props.maxLifetime) * 100) : 0);
  return (
    <>
      <tr
        class='is-link'
        classList={{ 'is-selected': props.selected, 'is-unranked': !props.row.ranked }}
        onClick={() => props.onSelect()}
      >
        <th scope='row' class='col-name'>
          <button type='button' class='set-impact-pick' aria-pressed={props.selected}>
            {props.row.name} <span class='set-impact-code'>{props.row.code}</span>
          </button>
        </th>
        <td class='num col-secondary'>{props.row.majors}</td>
        <td class='num'>{props.row.perMajor.toFixed(1)}</td>
        <td class='num set-impact-lifetime'>
          <div class='set-impact-bar'>
            <div class='set-impact-track'>
              <div class='set-impact-fill' style={{ width: `${width()}%` }} />
            </div>
            <span class='set-impact-value'>{props.row.lifetime.toFixed(1)}</span>
          </div>
        </td>
        <td class={ART_COLUMN.class}>
          <Show when={props.span === COLUMNS.length + 1}>
            <div class='set-impact-thumbs'>
              <For each={props.row.cards.slice(0, THUMBNAILS)}>
                {card => (
                  <A
                    href={`/cards/${card.set}/${card.number}`}
                    title={`${card.name} · ${formatShare(card.share)}`}
                    onClick={e => e.stopPropagation()}
                  >
                    <CardImage set={card.set} number={card.number} size='xs' alt={card.name} />
                  </A>
                )}
              </For>
            </div>
          </Show>
        </td>
      </tr>
      <Show when={props.selected && props.span}>
        <tr class='set-impact-inline'>
          <td colspan={props.span}>
            <SetPanel row={props.row} />
          </td>
        </tr>
      </Show>
    </>
  );
}
