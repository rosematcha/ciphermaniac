import { createMemo, createSignal, For, Show } from 'solid-js';
import { InfoTip } from '@ciphermaniac/design/components/InfoTip';
import { Skeleton } from '@ciphermaniac/design/components/Skeleton';
import { Segmented } from '@ciphermaniac/design/components/Segmented';
import { CardImage } from '../../components/CardImage';
import { cardSizes } from '../../../shared/draft/book';
import { type CardInfo, cardOdds, type CardTier, HIT_FLOOR, tierOf } from '../../../shared/draft/cards';
import type { BoardProps } from './Boards';
import { cardLabel, times } from './CardSlip';
import { cardGateOf, playRate, points, seasonIn } from './view';

const PAGE = 30;

interface TileProps {
  card: CardInfo;
  hit: number;
  staked: number;
  open: boolean;
  onPick: () => void;
}

/**
 * A card as /cards draws it: its expected play rate on the usage bar and what
 * a hit pays at the least beside it, the name and set number under the art.
 */
function CardPickTile(props: TileProps) {
  const rate = () => playRate(props.card.rate);
  return (
    <button
      type='button'
      class='card-tile dr-tile'
      aria-haspopup='dialog'
      aria-label={`Pick: ${cardLabel({ ...props.card, tier: tierOf(props.card) })}. In ${rate()} of lists, pays ${times(props.hit)} on a hit`}
      data-pick={`card:${props.card.uid}:0`}
      // Not `disabled`: a closed tile still takes focus from Show more, though Tab passes it by.
      aria-disabled={props.open ? undefined : 'true'}
      tabIndex={props.open ? undefined : -1}
      onClick={() => props.open && props.onPick()}
    >
      <span class='card-tile-card'>
        <CardImage
          set={props.card.set}
          number={props.card.number}
          size='sm'
          sizes='(max-width: 640px) 45vw, 164px'
          alt=''
        />
        <span class='card-tile-shade' aria-hidden='true' />
        <span class='card-tile-overlay dr-tile-overlay'>
          <span class='card-tile-usage dr-tile-usage' title={`In ${rate()} of lists`}>
            <span class='card-tile-usage-fill' style={{ width: `${Math.min(100, props.card.rate * 100)}%` }} />
            <span class='card-tile-usage-pct'>{rate()}</span>
          </span>
          <span class='dr-tile-x' title={tierOf(props.card) === 'cut' ? 'One deck in the cut' : 'One deck in day 2'}>
            {times(props.hit)}
          </span>
        </span>
      </span>
      <span class='card-tile-meta'>
        <span class='card-tile-name-row'>
          <span class='card-tile-name'>{props.card.name}</span>
          <span class='card-tile-set'>
            {props.card.set} {props.card.number}
          </span>
        </span>
        <Show when={props.staked > 0}>
          <span class='dr-held'>You: {points(props.staked)} staked</span>
        </Show>
      </span>
    </button>
  );
}

/**
 * Card picks: every card in the event's card book but basic energy, split into
 * top cut picks (played in 1% of lists or more) and day 2 picks (rarer),
 * searchable by name across both, as an art grid. A tile opens the pick. A card so sure
 * that a hit pays only the floor isn't offered: it can earn 2% at most.
 */
export function CardsBoard(props: BoardProps) {
  const [tier, setTier] = createSignal<CardTier>('cut');
  const [query, setQuery] = createSignal('');
  const [shown, setShown] = createSignal(PAGE);
  const event = () => props.store.book().event;
  const sizes = () => {
    const e = event();
    return e ? cardSizes(e) : { cut: 16, day2: 450 };
  };
  const open = () => cardGateOf(props.store);
  // A search finds cards in both groups, this one's first; a card from the other opens its own pick.
  const matching = createMemo(() => {
    const q = query().trim().toLowerCase();
    const found = props.store
      .book()
      .cards.filter(
        card =>
          (q === '' ? tierOf(card) === tier() : `${card.name} ${card.set} ${card.number}`.toLowerCase().includes(q)) &&
          cardOdds(card, sizes()).hit > HIT_FLOOR
      );
    return [...found.filter(card => tierOf(card) === tier()), ...found.filter(card => tierOf(card) !== tier())];
  });
  const staked = (uid: string) =>
    props.store
      .book()
      .wallet.cardPicks.filter(p => p.slug === event()?.slug && p.card === uid && !p.result)
      .reduce((sum, p) => sum + p.stake, 0);
  const pick = (uid: string) => props.onPick({ market: `card:${uid}`, outcome: 0 });
  let grid: HTMLDivElement | undefined;
  // Focus moves to the first new card, so Tab carries on through the new results.
  const more = () => {
    const first = shown();
    setShown(first + PAGE);
    grid?.querySelectorAll<HTMLElement>('.dr-tile')[first]?.focus();
  };

  return (
    <section aria-labelledby='dr-cards-head'>
      <h2 id='dr-cards-head' class='sr-only'>
        Cards
      </h2>
      <div class='dr-narrow'>
        <div class='dr-bar'>
          <Show when={seasonIn(props.store)} fallback={<Skeleton inline width='7em' height='1em' />}>
            <b>{open().open ? 'Picks open' : open().note}</b>
            <Show when={open().open}>
              <InfoTip label='About these picks'>
                {tier() === 'cut'
                  ? 'Does it make the top cut? More pays for more decks and a better finish'
                  : 'Rare cards: does it make day 2? More pays for more decks and a better finish'}
              </InfoTip>
            </Show>
          </Show>
        </div>
        <div class='dr-card-tools'>
          <Segmented
            options={[
              { value: 'cut', label: 'Top cut' },
              { value: 'day2', label: 'Day 2' }
            ]}
            selected={tier()}
            onSelect={value => {
              setTier(value);
              setShown(PAGE);
            }}
            ariaLabel='Which pick'
          />
          <input
            class='search dr-card-search'
            type='search'
            placeholder='Find a card'
            aria-label='Find a card'
            value={query()}
            onInput={e => {
              setQuery(e.currentTarget.value);
              setShown(PAGE);
            }}
          />
        </div>
      </div>
      <Show
        when={matching().length > 0}
        fallback={
          <Show when={props.store.book().cards.length > 0}>
            <p class='dr-empty dr-narrow'>No card by that name.</p>
          </Show>
        }
      >
        <div ref={grid} class='cards-grid'>
          <For each={matching().slice(0, shown())}>
            {card => (
              <CardPickTile
                card={card}
                hit={cardOdds(card, sizes()).hit}
                staked={staked(card.uid)}
                open={open().open}
                onPick={() => pick(card.uid)}
              />
            )}
          </For>
        </div>
        <Show when={matching().length > shown()}>
          <div class='cards-grid-more'>
            <button type='button' class='btn btn-secondary' onClick={more}>
              Show {Math.min(PAGE, matching().length - shown())} more of {matching().length}
            </button>
          </div>
        </Show>
      </Show>
    </section>
  );
}
