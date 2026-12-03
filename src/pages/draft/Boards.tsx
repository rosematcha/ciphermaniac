import { A } from '@solidjs/router';
import { type Accessor, createMemo, createResource, createSignal, For, Show } from 'solid-js';
import { Skeleton } from '@ciphermaniac/design/components/Skeleton';
import { ArchetypeIcons } from '../../components/ArchetypeIcon';
import {
  type DeckPick,
  type Gate,
  type Market,
  paysAt,
  perCopy,
  type Pick,
  pickPaid
} from '../../../shared/draft/book';
import { LIST_TIERS, type ListTier } from '../../../shared/draft/event';
import { seatHref } from '../live/links';
import { aliasedPlayerId } from '../../../shared/live/seatAliases';
import { createProfileLookup, type SeatProfile, type SeatRef } from '../../../shared/live/view';
import { fetchPlayerIndexSlim } from '../../lib/data';
import { resolved } from '../../lib/resource';
import { FINISHES, type Selection, Slip } from './Slip';
import type { EventStore } from './store';
import { copiesText, deckGateOf, gateOf, perCopyText, pickKey, picksOn, playRate, points, seasonIn } from './view';

export interface BoardProps {
  store: EventStore;
  selected: Selection | null;
  /** Selects a pick, or clears it with null. */
  onPick: (sel: Selection | null) => void;
  /** On a weekend board, the ID of the event's heading, which names its region. */
  head?: string;
}

/** A board region's heading ID and accessible name: on a weekend board, its event's heading first, and an ID of its own. */
export function regionOf(props: BoardProps, name: string): { id: string; labelledby: string } {
  const id = props.head ? `${props.head}-${name}` : `dr-${name}-head`;
  return { id, labelledby: props.head ? `${props.head} ${id}` : id };
}

/** Whether this market's pick is selected, on this outcome when one is given. */
export function isSelected(props: BoardProps, market: string, outcome?: number): boolean {
  return props.selected?.market === market && (outcome === undefined || props.selected.outcome === outcome);
}

/** How your settled picks on one outcome ended, which all ended the same way: what they won, lost, or that they came back. */
function ended(picks: readonly Pick[]): { text: string; tone?: 'up' | 'down' } {
  const result = picks[0]?.result;
  if (result === 'won') {
    return { text: `won ${points(picks.reduce((sum, p) => sum + pickPaid(p), 0))}`, tone: 'up' };
  }
  return result === 'lost'
    ? { text: `lost ${points(picks.reduce((sum, p) => sum + p.charge, 0))}`, tone: 'down' }
    : { text: 'refunded' };
}

/**
 * What you'd be paid on this outcome, if you hold any of it. Once it settles,
 * how it ended for you, in the tones My picks uses.
 */
export function Holding(props: { store: EventStore; market: string; outcome: number; side?: string }) {
  const mine = () => {
    const { wallet, event } = props.store.book();
    return picksOn(wallet, event?.slug ?? '', props.market, props.outcome);
  };
  const held = () => mine().filter(p => !p.result);
  const settled = () => mine().filter(p => p.result);
  const who = () => (props.side ? `You, ${props.side}` : 'You');
  return (
    <>
      <Show when={held().length > 0}>
        <span class='dr-held'>
          {who()}: pays {held().some(p => p.par) ? 'at least ' : ''}
          {points(held().reduce((sum, p) => sum + paysAt(p), 0))}
        </span>
      </Show>
      <Show when={settled().length > 0}>
        <span
          class='dr-held'
          classList={{ 'is-up': ended(settled()).tone === 'up', 'is-down': ended(settled()).tone === 'down' }}
        >
          {who()}: {ended(settled()).text}
        </span>
      </Show>
    </>
  );
}

/** A featured player's name, linked to their seat at the event from the `name|country` key the market keeps. */
/** Each seat's career from the player index, as the live pages find it; none while the index loads. */
export function useProfiles(): Accessor<(seat: SeatRef) => SeatProfile | null> {
  const [players] = createResource(fetchPlayerIndexSlim);
  return createMemo(() => createProfileLookup(resolved(players) ?? [], aliasedPlayerId));
}

export function SeatLink(props: {
  store: EventStore;
  market: Market;
  seat: number;
  profileOf: (seat: SeatRef) => SeatProfile | null;
}) {
  const name = () => props.market.names[props.seat];
  const href = () => {
    const key = props.market.keys?.[props.seat] ?? '';
    const seat = { name: name(), country: key.slice(key.lastIndexOf('|') + 1) };
    return seatHref(props.store.book().event?.slug ?? '', seat, props.profileOf(seat));
  };
  return (
    <A class='dr-seat-link' href={href()}>
      {name()}
    </A>
  );
}

/** A pick control: a market's outcome, opening under its row, or with `dialog` a deck or player's dialog. */
export function PickButton(
  props: BoardProps & { market: string; outcome: number; label: string; aria: string; dialog?: boolean }
) {
  return (
    <button
      type='button'
      class='btn btn-secondary dr-buy'
      aria-expanded={props.dialog ? undefined : isSelected(props, props.market, props.outcome)}
      aria-haspopup={props.dialog ? 'dialog' : undefined}
      aria-label={`${props.label}: ${props.aria}`}
      data-pick={pickKey(props.store.book().event, props.market, props.outcome)}
      onClick={() =>
        props.onPick(
          isSelected(props, props.market, props.outcome) ? null : { market: props.market, outcome: props.outcome }
        )
      }
    >
      {props.label}
    </button>
  );
}

/** Why a board doesn't take picks, while it doesn't. */
export function Bar(props: { store: EventStore; gate: Gate }) {
  return (
    <Show when={seasonIn(props.store) && !props.gate.open}>
      <div class='dr-bar'>
        <b>{props.gate.note}</b>
      </div>
    </Show>
  );
}

/** Why a market's board doesn't take picks, while it doesn't. */
export function MarketBar(props: { store: EventStore; market: Market | undefined }) {
  return <Bar store={props.store} gate={gateOf(props.store, props.market)} />;
}

/** The pick strip under a row, while one of that row's picks is selected; `cols` makes it a table row. */
export function PickStrip(props: BoardProps & { market: string; outcome?: number; cols?: number }) {
  const selection = () => (isSelected(props, props.market, props.outcome) ? props.selected : null);
  return (
    <Show when={selection()} keyed>
      {sel => {
        const slip = <Slip store={props.store} selection={sel} onClose={() => props.onPick(null)} />;
        return props.cols ? (
          <tr class='dr-strip'>
            <td class='dr-strip-cell' colspan={props.cols}>
              {slip}
            </td>
          </tr>
        ) : (
          <li class='dr-strip'>{slip}</li>
        );
      }}
    </Show>
  );
}

/**
 * Your picks on one finish of a deck: about what a copy pays at each event
 * while open, then what they paid and on how many copies, in My picks' tones.
 */
function finishLine(tier: ListTier, picks: readonly DeckPick[]): { text: string; tone?: 'up' | 'down' } {
  const who = `You, ${FINISHES[tier]}`;
  const names = picks[0]?.board ?? [];
  const open = picks.filter(p => !p.result);
  if (open.length > 0) {
    const rates = open.reduce<number[]>((sum, p) => perCopy(p).map((r, i) => r + (sum[i] ?? 0)), []);
    return { text: `${who}: pays ${perCopyText(rates, names)}` };
  }
  if (picks.every(p => p.result === 'refunded')) {
    return { text: `${who}: refunded` };
  }
  const [paid, stake] = picks.reduce(([a, b], p) => [a + (p.paid ?? 0), b + p.stake], [0, 0]);
  const made = picks.find(p => p.made)?.made;
  const on = made ? ` on ${copiesText(made, names)}` : '';
  return { text: `${who}: paid ${points(paid)}${on}`, tone: paid > stake ? 'up' : paid < stake ? 'down' : undefined };
}

/** Your picks on a deck, a line for each finish. */
function DeckHolding(props: { store: EventStore; deck: string }) {
  const lines = () => {
    const { wallet, event } = props.store.book();
    const mine = wallet.deckPicks.filter(p => p.slug === event?.slug && p.deck === props.deck);
    return LIST_TIERS.flatMap(tier => {
      const on = mine.filter(p => p.tier === tier);
      return on.length > 0 ? [finishLine(tier, on)] : [];
    });
  };
  return (
    <For each={lines()}>
      {line => (
        <span class='dr-held' classList={{ 'is-up': line.tone === 'up', 'is-down': line.tone === 'down' }}>
          {line.text}
        </span>
      )}
    </For>
  );
}

/**
 * The deck board: one row per tracked deck, its predicted share of the field,
 * and a pick button while picks are open. A search finds every deck in the
 * book, the unlisted ones too.
 */
export function DecksBoard(props: BoardProps) {
  const gate = () => deckGateOf(props.store);
  const [query, setQuery] = createSignal('');
  const shown = createMemo(() => {
    const q = query().trim().toLowerCase();
    return props.store.book().decks.filter(deck => (q === '' ? !deck.unlisted : deck.label.toLowerCase().includes(q)));
  });
  return (
    <section class='dr-narrow' aria-labelledby='dr-decks-head'>
      <h2 id='dr-decks-head' class='sr-only'>
        Decks
      </h2>
      <Bar store={props.store} gate={gate()} />
      <Show when={seasonIn(props.store)} fallback={<Skeleton height='240px' />}>
        <input
          class='search dr-deck-search'
          type='search'
          placeholder='Find a deck'
          aria-label='Find a deck'
          value={query()}
          onInput={e => setQuery(e.currentTarget.value)}
        />
        <Show
          when={shown().length > 0}
          fallback={
            <Show when={props.store.book().decks.length > 0}>
              <p class='dr-empty'>No deck by that name.</p>
            </Show>
          }
        >
          <ul class='dr-list' classList={{ 'is-closed': !gate().open }}>
            <For each={shown()}>
              {deck => (
                <li class='dr-row' classList={{ 'is-sel': isSelected(props, `deck:${deck.label}`) }}>
                  <ArchetypeIcons slugs={deck.icons} reserveSlot />
                  <span class='dr-name'>
                    {deck.label}
                    <DeckHolding store={props.store} deck={deck.label} />
                  </span>
                  <span class='dr-chance'>{playRate(deck.share)}</span>
                  <Show when={gate().open} fallback={<span class='dr-tag' />}>
                    <PickButton
                      {...props}
                      market={`deck:${deck.label}`}
                      outcome={0}
                      label='Pick'
                      aria={deck.label}
                      dialog
                    />
                  </Show>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </Show>
    </section>
  );
}
