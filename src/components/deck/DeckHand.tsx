import { createEffect, createMemo, createSignal, For, Index, on, Show } from 'solid-js';
import { preloadCardImage } from '../CardImage';
import { EmptyState } from '../EmptyState';
import { fetchEvolutionMap } from '../../lib/data/evolution';
import { canStart, type CardFacts, type DeckBodyCard, openingHand } from '../../lib/deckHand';
import { groupDeckByCategory } from '../../lib/deckGrouping';
import { getSynonymDatabase } from '../../utils/cardSynonyms';
import { cardOdds, HAND, mulliganOdds, PRIZES } from '../../../shared/decklist/odds';
import { DeckArt } from './DeckCards';

type Hand = ReturnType<typeof createHand>;

/** A list's opening hand, kept while the reader looks at its other views. */
export function createHand(cards: () => DeckBodyCard[], wanted: () => boolean) {
  const [deals, setDeals] = createSignal(0);
  /** Null when the card data didn't load: nothing can be said about a hand. */
  const [facts, setFacts] = createSignal<CardFacts | null>();
  createEffect(
    on(wanted, now => {
      if (!now || facts()) {
        return;
      }
      // Every picture up front, so a new hand is there at once.
      cards().forEach(({ set, number }) => set && number && void preloadCardImage(set, number, 'sm'));
      void Promise.all([fetchEvolutionMap(), getSynonymDatabase()]).then(([evolvesFrom, { canonicals }]) =>
        setFacts(evolvesFrom.size > 0 && Object.keys(canonicals).length > 0 ? { evolvesFrom, canonicals } : null)
      );
    })
  );
  const starts = (card: DeckBodyCard) => canStart(card, facts()!);
  /** The hand on the table, once the card data says which can be kept. */
  const dealt = createMemo(on([cards, facts, deals], ([list, known]) => (known ? openingHand(list, starts) : null)));
  return { starts, dealt, failed: () => facts() === null, again: () => setDeals(n => n + 1) };
}

/** Seven cards and six prizes, with the list's chances beside them. */
export function DeckHand(props: { hand: Hand; cards: DeckBodyCard[] }) {
  const mulligans = () => props.hand.dealt()?.mulligans ?? 0;
  return (
    <Show
      when={!props.hand.failed()}
      fallback={<EmptyState title="The hand didn't load." description='Try again in a moment.' />}
    >
      <div class='deck-hand'>
        <section class='deck-hand-dealt'>
          <div class='deck-hand-head'>
            <h4>Hand</h4>
            <span role='status'>{mulligans() === 1 ? '1 mulligan' : `${mulligans()} mulligans`}</span>
            <button
              type='button'
              class='btn btn-secondary'
              disabled={!props.hand.dealt()}
              onClick={() => props.hand.again()}
            >
              New hand
            </button>
          </div>
          <Row cards={props.hand.dealt()?.hand} size={HAND} />
          <h4>Prizes</h4>
          <Row cards={props.hand.dealt()?.prizes} size={PRIZES} />
        </section>
        <Show when={props.hand.dealt()}>
          <OddsTable cards={props.cards} starts={props.hand.starts} />
        </Show>
      </div>
    </Show>
  );
}

/** Dealt cards, holding their places until there are some. */
function Row(props: { cards: DeckBodyCard[] | undefined; size: number }) {
  return (
    <ul style={{ '--across': props.size === HAND ? 4 : PRIZES }}>
      <For each={props.cards} fallback={<Index each={Array(props.size)}>{() => <li class='deck-art' />}</Index>}>
        {card => (
          <li>
            <DeckArt card={card} alt={card.name} />
          </li>
        )}
      </For>
    </ul>
  );
}

/** A chance to one decimal, never rounded to a certainty it isn't. */
function chance(value: number): string {
  if (value === 0 || value === 1) {
    return `${value * 100}%`;
  }
  const percent = value * 100;
  return percent < 0.1 ? '<0.1%' : percent > 99.9 ? '>99.9%' : `${percent.toFixed(1)}%`;
}

/** A chance too small for a percent: 1/32,509. */
const oneIn = (value: number): string => (value === 0 ? '0' : `1/${Math.round(1 / value).toLocaleString('en-US')}`);

function OddsTable(props: { cards: DeckBodyCard[]; starts: (card: DeckBodyCard) => boolean }) {
  // Printings of one card are the same draw, unless only one of them can start.
  const merged = createMemo(() => {
    const byName = new Map<string, DeckBodyCard>();
    for (const card of props.cards) {
      const key = `${card.name}::${props.starts(card)}`;
      byName.set(key, { ...card, count: card.count + (byName.get(key)?.count ?? 0) });
    }
    return [...byName.values()];
  });
  const total = (cards: DeckBodyCard[]) => cards.reduce((sum, card) => sum + card.count, 0);
  const deck = createMemo(() => total(props.cards));
  const starters = createMemo(() => total(props.cards.filter(props.starts)));
  const odds = (card: DeckBodyCard) => cardOdds(deck(), starters(), card.count, props.starts(card));
  // Roles rather than a table: this sits in a cell of one, whose phone layout would take it over.
  return (
    <section class='deck-odds'>
      <p title='An opening hand with no Basic Pokémon'>
        Mulligan <b>{chance(mulliganOdds(deck(), starters()))}</b>
      </p>
      <div role='table' aria-label='Odds'>
        <div class='deck-odds-head' role='row'>
          <span role='columnheader'>Card</span>
          <span role='columnheader' title='At least one copy in an opening hand you keep'>
            Opening
          </span>
          <span role='columnheader' title='Every copy in the prizes'>
            All prized
          </span>
        </div>
        <For each={groupDeckByCategory(merged())}>
          {group => (
            <div class='deck-odds-group' role='rowgroup'>
              <For each={group.cards}>
                {card => {
                  const found = odds(card);
                  return (
                    <div role='row'>
                      <span role='rowheader'>
                        <b>{card.count}×</b> {card.name}
                      </span>
                      <span role='cell'>{found ? chance(found.opened) : '—'}</span>
                      <span role='cell'>{found ? oneIn(found.prized) : '—'}</span>
                    </div>
                  );
                }}
              </For>
            </div>
          )}
        </For>
      </div>
    </section>
  );
}
