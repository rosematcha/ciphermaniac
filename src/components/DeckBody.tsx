import '../styles/deck-views.css';
import { A } from '@solidjs/router';
import { createMemo, createSignal, For, Match, Show, Switch } from 'solid-js';
import { CardHoverPreview } from './CardHoverPreview';
import { DeckCards } from './deck/DeckCards';
import { createHand, DeckHand } from './deck/DeckHand';
import { DeckFanTranslationCredit } from './FanTranslationCredit';
import { Segmented } from '@ciphermaniac/design/components/Segmented';
import type { DeckBodyCard } from '../lib/deckHand';
import { groupDeckByCategory } from '../lib/deckGrouping';
import { capitalize } from '../lib/format';

export type { DeckBodyCard };
export type DeckView = 'list' | 'cards' | 'odds';

/** The ways to look at a decklist. */
export const DECK_VIEWS: { value: DeckView; label: string }[] = [
  { value: 'list', label: 'List' },
  { value: 'cards', label: 'Cards' },
  { value: 'odds', label: 'Odds' }
];

interface DeckBodyProps {
  cards: DeckBodyCard[];
  /** Marks the lines the reader came for: on a card page, the card itself. */
  highlight?: (card: DeckBodyCard) => boolean;
  /** The view a switch outside picked; without it the deck has its own. */
  view?: DeckView;
}

/** A decklist, as its list, as cards, or as an opening hand and its odds. */
export function DeckBody(props: DeckBodyProps) {
  const [picked, setView] = createSignal<DeckView>('list');
  const view = () => props.view ?? picked();
  const hand = createHand(
    () => props.cards,
    () => view() === 'odds'
  );
  // Laid out in the order the list reads.
  const ordered = createMemo(() => groupDeckByCategory(props.cards).flatMap(group => group.cards));

  return (
    <div class='deck-inline'>
      <Show when={!props.view}>
        <Segmented<DeckView>
          class='deck-view'
          options={DECK_VIEWS}
          selected={view()}
          onSelect={setView}
          ariaLabel='Decklist view'
        />
      </Show>
      <Switch fallback={<DeckList cards={props.cards} highlight={props.highlight} />}>
        <Match when={view() === 'cards'}>
          <DeckCards cards={ordered()} />
        </Match>
        <Match when={view() === 'odds'}>
          <DeckHand hand={hand} cards={ordered()} />
        </Match>
      </Switch>
      <DeckFanTranslationCredit cards={props.cards} />
    </div>
  );
}

/**
 * Three ruled columns (Pokémon, Trainer, Energy), each line a link to its card page with a hover
 * preview.
 */
function DeckList(props: DeckBodyProps) {
  const groups = createMemo(() => groupDeckByCategory(props.cards));
  return (
    <div class='deck-inline-groups'>
      <For each={groups()}>
        {group => (
          <div class='deck-inline-group'>
            <div class='deck-inline-group-head'>
              {capitalize(group.label)}
              <span class='deck-inline-group-count'>{group.total}</span>
            </div>
            <ul class='deck-inline-list'>
              <For each={group.cards}>
                {c => (
                  <li classList={{ 'is-marked': props.highlight?.(c) === true }}>
                    <Show
                      when={c.set && c.number}
                      fallback={
                        <span>
                          <b>{c.count}×</b> {c.name}
                        </span>
                      }
                    >
                      <CardHoverPreview set={c.set!} number={c.number!}>
                        <A href={`/cards/${c.set}/${c.number}`}>
                          <b>{c.count}×</b> {c.name}{' '}
                          <span class='muted-cell'>
                            {c.set}/{c.number}
                          </span>
                        </A>
                      </CardHoverPreview>
                    </Show>
                  </li>
                )}
              </For>
            </ul>
          </div>
        )}
      </For>
    </div>
  );
}
