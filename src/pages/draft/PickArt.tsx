import { Show } from 'solid-js';
import { ArchetypeIcons } from '../../components/ArchetypeIcon';
import { CardImage } from '../../components/CardImage';

/** What a pick row leads with: a card's cropped art, or a deck's icons. */
export interface Art {
  card?: { name: string; set: string; number: string };
  icons?: string[];
}

/**
 * A pick's art in a fixed slot: a card's cropped art, a deck's icons on a
 * tile, or nothing, so names line up down the table. The text beside it names
 * the pick, so the art is decoration.
 */
export function PickArt(props: { art?: Art }) {
  const icons = () => props.art?.icons ?? [];
  return (
    <span class='dr-art' classList={{ 'is-tile': icons().length > 0 }}>
      <Show
        when={props.art?.card}
        fallback={
          <Show when={icons().length > 0}>
            <ArchetypeIcons slugs={icons()} size={30} />
          </Show>
        }
      >
        {card => (
          // cropFrame's test for a card known only by name, kept here so the page shares no chunk for it.
          <span class='card-crop-art' classList={{ 'is-pokemon-ex': / ex$/.test(card().name) }}>
            <CardImage set={card().set} number={card().number} size='xs' sizes='80px' alt='' />
          </span>
        )}
      </Show>
    </span>
  );
}
