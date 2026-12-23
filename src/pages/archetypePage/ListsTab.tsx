import { A } from '@solidjs/router';
import { createMemo, createResource, createSignal, For, type JSX, Show } from 'solid-js';
import { CardImage } from '../../components/CardImage';
import { CopyDeckButton } from '../../components/CopyDeckButton';
import { DeckBody, type DeckBodyCard } from '../../components/DeckBody';
import { Skeleton } from '@ciphermaniac/design/components/Skeleton';
import { ordinal, shortDate } from '../../lib/format';
import type { ListRecord } from '../../lib/data/lists';
import { fetchStandardLists } from '../../lib/data/standardLists';
import { resolved } from '../../lib/resource';
import type { ListsState } from './listsControls';
import {
  type ArchetypeList,
  collapseSame60,
  creditGroup,
  isSame60,
  markedCards,
  type OddSlot,
  oddSlots,
  type Same60Group,
  slotStats,
  type SlotStats,
  standardGroups
} from './listsModel';
import { type FilterPool, isFiltered, isNone, subset } from './filterModel';
import '../../styles/deck-lists.css';
import '../../styles/pages/archetype-lists.css';

/** Builds shown before "Show more", and how many each press adds. */
const FIRST_PAGE = 25;
const PAGE_STEP = 50;
/** Marked slots shown as art in a row before "+N". */
const ROW_TECHS = 3;
/** Same-60 pilots listed under an opened deck before their own "Show more". */
const SAME60_FIRST = 3;

interface ListsTabProps {
  label: string;
  /** Every list of the archetype; undefined while loading. */
  lists: ArchetypeList[] | undefined;
  pool: FilterPool | undefined;
  state: ListsState;
  /** The live Standard scope, whose standard lists take the pipeline's earliest-top-8 credits. */
  credited: boolean;
}

/**
 * The Lists tab: every published list of the archetype, identical 60s folded
 * together, best finish first. Each row marks the slots that are unusual for
 * this archetype and opens to the decklist, with the pilots who ran the same
 * 60 listed under it.
 */
// Default export for the page's lazy import.
export default function ListsTab(props: ListsTabProps) {
  const stats = createMemo(() => slotStats(props.lists ?? []));
  const shown = createMemo(() => (props.pool ? subset(props.pool, props.state.spec()).map(p => p.list) : []));
  const groups = createMemo(() => collapseSame60(shown()));
  // A credit can lead with another event, so the credited scope always shows the Event column.
  const oneEvent = createMemo(
    () => !props.credited && new Set((props.lists ?? []).map(l => l.record.event?.id ?? '')).size <= 1
  );
  // Real 60s from every list sit first as the standard lists, until a filter narrows the table.
  const standard = createMemo(() => (isFiltered(props.state.spec()) ? [] : standardGroups(props.lists ?? [])));
  // Credits come from Standard majors, so other scopes and single events keep their own pilots.
  const [credits] = createResource(
    () => props.credited,
    () => fetchStandardLists()
  );
  const pinned = createMemo(() => {
    const known = props.credited ? resolved(credits)?.credits : undefined;
    return known ? standard().map(group => creditGroup(group, known)) : standard();
  });
  const rest = createMemo(() =>
    groups().filter(group => !standard().some(pick => isSame60(pick.face.record, group.face.record)))
  );
  // Cards a filter asks lists to run are marked in each opened list.
  const picked = createMemo<ReadonlySet<string>>(
    () =>
      new Set(
        props.state
          .rules()
          .filter(r => !isNone(r))
          .map(r => r.key)
      )
  );

  return (
    <Show when={props.lists} fallback={<Skeleton height='320px' />}>
      <div class='lists-head'>
        <h2>
          Lists{' '}
          <span class='count'>
            {shown().length.toLocaleString()}
            <Show when={isFiltered(props.state.spec())}> of {props.lists!.length.toLocaleString()}</Show>
            <Show when={groups().length < shown().length}> · {groups().length.toLocaleString()} distinct 60s</Show>
          </span>
        </h2>
        <span class='lists-note'>
          Marked: a card at a count, or a missing card, in under {stats().bar}% of {props.label} lists.
        </span>
      </div>
      <Show
        when={groups().length > 0}
        fallback={<p class='lists-empty'>{emptyMessage(props.lists!.length, props.state)}</p>}
      >
        <ListsTable groups={rest()} pinned={pinned()} stats={stats()} oneEvent={oneEvent()} techs={picked()} />
      </Show>
    </Show>
  );
}

function emptyMessage(total: number, state: ListsState): string {
  if (total === 0) {
    return 'No published lists for this archetype in this scope.';
  }
  return state.rules().length > 0 ? 'No lists match these filters.' : 'No lists in this finish tier.';
}

interface ListsTableProps {
  groups: Same60Group[];
  pinned: Same60Group[];
  stats: SlotStats;
  oneEvent: boolean;
  techs: ReadonlySet<string>;
}

function ListsTable(props: ListsTableProps) {
  const [limit, setLimit] = createSignal(FIRST_PAGE);
  const [open, setOpen] = createSignal<ReadonlySet<string>>(new Set());
  const toggle = (key: string) =>
    setOpen(prev => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  const columns = () => (props.oneEvent ? 3 : 4);
  return (
    <div class='table-wrap lists-table' classList={{ 'is-one-event': props.oneEvent }}>
      <table class='data'>
        <thead>
          <tr>
            <th class='lists-col-finish'>Finish</th>
            <th class='lists-col-pilot'>Pilot</th>
            <Show when={!props.oneEvent}>
              <th class='lists-col-event'>Event</th>
            </Show>
            <th class='lists-col-techs'>Techs</th>
          </tr>
        </thead>
        <tbody>
          <For each={props.pinned}>
            {group => (
              <GroupRows
                group={group}
                stats={props.stats}
                oneEvent={props.oneEvent}
                techs={props.techs}
                columns={columns()}
                open={open().has(group.face.key)}
                onToggle={() => toggle(group.face.key)}
                pinned
              />
            )}
          </For>
          <For each={props.groups.slice(0, limit())}>
            {group => (
              <GroupRows
                group={group}
                stats={props.stats}
                oneEvent={props.oneEvent}
                techs={props.techs}
                columns={columns()}
                open={open().has(group.face.key)}
                onToggle={() => toggle(group.face.key)}
              />
            )}
          </For>
          <Show when={props.groups.length > limit()}>
            <tr class='lists-foot'>
              <td colSpan={columns()}>
                <button type='button' class='link-btn' onClick={() => setLimit(n => n + PAGE_STEP)}>
                  Show more
                </button>{' '}
                <span class='lists-showing'>
                  {limit().toLocaleString()} of {props.groups.length.toLocaleString()}
                </span>
              </td>
            </tr>
          </Show>
        </tbody>
      </table>
    </div>
  );
}

interface GroupRowsProps {
  group: Same60Group;
  stats: SlotStats;
  oneEvent: boolean;
  techs: ReadonlySet<string>;
  columns: number;
  open: boolean;
  onToggle: () => void;
  /** A standard list: shown unmarked. */
  pinned?: boolean;
}

function GroupRows(props: GroupRowsProps) {
  const record = () => props.group.face.record;
  const odd = createMemo(() => (props.pinned ? [] : oddSlots(record(), props.stats)));
  const detailId = () => `lists-detail-${props.group.face.key.replace(':', '-')}`;
  const onKey: JSX.EventHandler<HTMLTableRowElement, KeyboardEvent> = e => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      props.onToggle();
    }
  };
  return (
    <>
      <tr
        class='is-link lists-row'
        classList={{ 'is-open': props.open }}
        tabIndex={0}
        aria-expanded={props.open}
        aria-controls={detailId()}
        onClick={() => props.onToggle()}
        onKeyDown={onKey}
      >
        <td class='lists-finish'>
          <Finish record={record()} />
        </td>
        <td class='lists-pilot'>{record().player}</td>
        <Show when={!props.oneEvent}>
          <td class='lists-event'>
            <EventCell record={record()} />
          </td>
        </Show>
        <td class='lists-techs-cell'>
          <Show when={props.pinned} fallback={<OddArt slots={odd()} />}>
            <span class='lists-standard'>Standard list</span>
          </Show>
        </td>
      </tr>
      <Show when={props.open}>
        <tr class='lists-detail' id={detailId()}>
          <td colSpan={props.columns}>
            <ListDetail group={props.group} odd={odd()} techs={props.techs} oneEvent={props.oneEvent} />
          </td>
        </tr>
      </Show>
    </>
  );
}

function Finish(props: { record: ListRecord }) {
  return (
    <Show when={props.record.placement > 0} fallback={<span class='lists-of'>Unplaced</span>}>
      <b>{ordinal(props.record.placement)}</b>
      <Show when={props.record.event?.players}>
        {players => <span class='lists-of'> of {players().toLocaleString()}</span>}
      </Show>
    </Show>
  );
}

function EventCell(props: { record: ListRecord }) {
  return (
    <Show when={props.record.event}>
      {ev => (
        <>
          <span class='lists-event-name'>{ev().name}</span>
          <span class='lists-date'>{shortDate(ev().date ? new Date(`${ev().date}T12:00:00Z`) : null)}</span>
        </>
      )}
    </Show>
  );
}

/** The row's marked slots as small art, each with its count; a dash for a stock list. */
function OddArt(props: { slots: OddSlot[] }) {
  const hidden = () => props.slots.length - ROW_TECHS;
  return (
    <Show when={props.slots.length > 0} fallback={<span class='lists-none'>—</span>}>
      <span class='lists-odd'>
        <For each={props.slots.slice(0, ROW_TECHS)}>
          {slot => (
            <span
              class='lists-odd-card'
              classList={{ 'is-absent': slot.absent }}
              title={`${slot.card.count}× ${slot.card.name} · in ${Math.round(slot.share)}% of lists`}
            >
              <CardImage set={slot.card.set} number={slot.card.number} size='xs' alt={slot.card.name} />
              <b class='copies lists-odd-count'>{slot.card.count}×</b>
            </span>
          )}
        </For>
        <Show when={hidden() > 0}>
          <span class='lists-odd-more'>+{hidden()}</span>
        </Show>
      </span>
    </Show>
  );
}

function ListDetail(props: { group: Same60Group; odd: OddSlot[]; techs: ReadonlySet<string>; oneEvent: boolean }) {
  const record = () => props.group.face.record;
  const marked = createMemo<ReadonlySet<DeckBodyCard>>(() => markedCards(record(), props.odd, props.techs));
  const highlight = (c: DeckBodyCard) => marked().has(c);
  const skipped = createMemo(() => props.odd.filter(slot => slot.absent));
  return (
    <div class='lists-body'>
      <DeckBody cards={record().cards} highlight={highlight} />
      <Show when={skipped().length > 0}>
        <p class='lists-skipped'>
          Not running{' '}
          <For each={skipped()}>
            {(slot, i) => (
              <>
                {i() > 0 && ', '}
                <A href={`/cards/${slot.card.set}/${slot.card.number}`}>
                  {slot.card.name}{' '}
                  <span class='muted-cell'>
                    {slot.card.set}/{slot.card.number}
                  </span>
                </A>
              </>
            )}
          </For>
        </p>
      </Show>
      <div class='deck-list-foot'>
        <CopyDeckButton cards={record().cards} />
        <Show when={props.group.face.venue === 'online' && record().event}>
          {ev => (
            <a href={`https://play.limitlesstcg.com/tournament/${ev().id}/standings`} target='_blank' rel='noopener'>
              Standings ↗
            </a>
          )}
        </Show>
      </div>
      <Show when={props.group.others.length > 0}>
        <Same60 others={props.group.others} oneEvent={props.oneEvent} />
      </Show>
    </div>
  );
}

/** Everyone else who ran this exact 60, one row each, best finish first. */
function Same60(props: { others: ArchetypeList[]; oneEvent: boolean }) {
  const [all, setAll] = createSignal(false);
  const shown = () => (all() ? props.others : props.others.slice(0, SAME60_FIRST));
  return (
    <div class='lists-same'>
      <h3>
        Same 60 <span class='count'>{props.others.length.toLocaleString()} more pilots</span>
      </h3>
      <For each={shown()}>
        {list => (
          <div class='lists-same-row'>
            <span class='lists-finish'>
              <Finish record={list.record} />
            </span>
            <span class='lists-pilot'>{list.record.player}</span>
            <Show when={!props.oneEvent}>
              <span class='lists-event'>
                <EventCell record={list.record} />
              </span>
            </Show>
          </div>
        )}
      </For>
      <Show when={props.others.length > SAME60_FIRST}>
        <button type='button' class='link-btn' onClick={() => setAll(v => !v)}>
          {all() ? 'Show fewer' : `Show ${(props.others.length - SAME60_FIRST).toLocaleString()} more`}
        </button>
      </Show>
    </div>
  );
}
