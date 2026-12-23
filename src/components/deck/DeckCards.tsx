import { A } from '@solidjs/router';
import { For, Show } from 'solid-js';
import { CardImage } from '../CardImage';
import type { DeckBodyCard } from '../../lib/deckHand';

/** A card's picture; its name shows in the picture's place if that never comes. */
export function DeckArt(props: { card: DeckBodyCard; alt: string; sizes?: string }) {
  return (
    <span class='deck-art' title={props.alt || undefined}>
      <CardImage
        set={props.card.set ?? ''}
        number={props.card.number ?? ''}
        alt={props.alt}
        size='sm'
        sizes={props.sizes}
      />
      <span class='deck-art-name' aria-hidden='true'>
        {props.card.name}
      </span>
    </span>
  );
}

/** The list as pictures, one to a card with how many it runs. */
export function DeckCards(props: { cards: DeckBodyCard[] }) {
  return (
    <div class='deck-cards'>
      <For each={props.cards}>
        {card => {
          const label = `${card.count} ${card.name}`;
          const picture = () => (
            <>
              <DeckArt card={card} alt='' sizes='(max-width: 720px) 19vw, 92px' />
              <b class='copies'>{card.count}×</b>
            </>
          );
          return (
            <Show
              when={card.set && card.number}
              fallback={
                <span role='img' aria-label={label} title={label}>
                  {picture()}
                </span>
              }
            >
              <A href={`/cards/${card.set}/${card.number}`} aria-label={label} title={label}>
                {picture()}
              </A>
            </Show>
          );
        }}
      </For>
    </div>
  );
}
