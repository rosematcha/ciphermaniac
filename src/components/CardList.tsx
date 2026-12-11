import { createMemo, createSignal, Show } from 'solid-js';
import { Key } from '@solid-primitives/keyed';
import type { CardItem } from '../types';
import { EmptyState } from './EmptyState';
import { CardTile } from './CardTile';
import { cutCards } from './cardCut';

export type CardListItem = CardItem & {
  cardId?: string;
};

/** A tile's identity across re-filters, so a changed count updates the tile instead of rebuilding its art. */
const tileKey = (card: CardListItem): string => card.uid ?? `${card.name}|${card.set ?? ''}|${card.number ?? ''}`;

export function CardList(props: {
  title: string;
  items: CardListItem[];
  emptyMessage: string;
  rightSlot?: string;
  hideEmptyBuckets?: boolean;
  /** Keep cards under this inclusion % behind a cell that ends the grid until
   * the reader opens it. */
  cutPct?: number;
}) {
  const [open, setOpen] = createSignal(false);
  const cut = createMemo(() => cutCards(props.items, props.cutPct, open()));
  const visible = () => cut().shown;
  const cutLabel = () => {
    const count = cut().under;
    return open()
      ? `Hide cards under ${props.cutPct}%`
      : `Show ${count.toLocaleString()} card${count === 1 ? '' : 's'} under ${props.cutPct}%`;
  };
  return (
    <Show when={props.items.length > 0} fallback={<EmptyState title={props.emptyMessage} />}>
      <div class='section-head'>
        <h2>{props.title}</h2>
        <span class='right'>{props.rightSlot ?? `${props.items.length.toLocaleString()} cards`}</span>
      </div>
      <div class='cards-grid'>
        <Key each={visible()} by={tileKey}>
          {item => <CardTile card={item()} hideEmptyBuckets={props.hideEmptyBuckets} />}
        </Key>
        <Show when={cut().under > 0}>
          <button class='card-cut-cell' type='button' aria-expanded={open()} onClick={() => setOpen(!open())}>
            {cutLabel()}
          </button>
        </Show>
      </div>
    </Show>
  );
}
