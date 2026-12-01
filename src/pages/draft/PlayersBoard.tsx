import { createResource, createSignal, For, Show } from 'solid-js';
import { Segmented } from '@ciphermaniac/design/components/Segmented';
import { DECK_ID, type Market, marketsOf } from '../../../shared/draft/book';
import { ArchetypeIcons } from '../../components/ArchetypeIcon';
import { type BoardProps, Holding, isSelected, MarketBar, PickButton, PickStrip } from './Boards';
import { fetchReportedDecks } from './data';
import { gateOf, shownPrices } from './view';

type Target = 'player' | 'day2';

/** What each pick asks, and how it reads once settled. */
const ASKS: Record<Target, { settles: string; yes: string; no: string; made: string; missed: string }> = {
  player: {
    settles: 'Makes the top 8 · settles when the top 8 pairs, or as soon as a player is out',
    yes: 'makes the top 8',
    no: 'misses the top 8',
    made: 'Made top 8',
    missed: 'Missed top 8'
  },
  day2: {
    settles: 'Makes day 2 · settles as soon as a player is in or out',
    yes: 'makes day 2',
    no: 'misses day 2',
    made: 'Made day 2',
    missed: 'Missed day 2'
  }
};

function playerResult(market: Market, target: Target): string {
  if (market.status !== 'settled') {
    return '';
  }
  return market.result === 0 ? ASKS[target].made : ASKS[target].missed;
}

/** Featured players: will each make the top 8, or day 2? */
export function PlayersBoard(props: BoardProps) {
  const [target, setTarget] = createSignal<Target>('player');
  // Ordered by top 8 opener, so rows keep their place as prices move and across both picks.
  const markets = () => marketsOf(props.store.book().markets, target());
  // Decks come from the live page's reports, where viewers have named one; icons from the deck market's.
  const [reports] = createResource(() => props.store.book().event?.slug, fetchReportedDecks);
  const deckOf = (m: Market) => reports()?.[m.keys?.[0] ?? ''] ?? '';
  const iconsOf = (label: string) => {
    const deck = props.store.book().markets.find(m => m.id === DECK_ID);
    return deck?.icons?.[deck.names.indexOf(label)] ?? [];
  };
  return (
    <section class='dr-narrow' aria-labelledby='dr-players-head'>
      <h2 id='dr-players-head' class='sr-only'>
        Players
      </h2>
      <MarketBar
        store={props.store}
        market={markets().find(m => m.status === 'open') ?? markets()[0]}
        settles={ASKS[target()].settles}
      />
      <div class='dr-card-tools'>
        <Segmented
          options={[
            { value: 'player', label: 'Top 8' },
            { value: 'day2', label: 'Day 2' }
          ]}
          selected={target()}
          onSelect={value => {
            setTarget(value);
            props.onPick(null);
          }}
          ariaLabel='Which pick'
        />
      </div>
      <div class='dr-table'>
        <table class='data'>
          <thead>
            <tr>
              <th scope='col'>Player</th>
              <th scope='col' class='num'>
                Record
              </th>
              <th scope='col' class='dr-hide-s'>
                Deck
              </th>
              <th scope='col' class='num dr-hide-s'>
                Chance
              </th>
              <th scope='col'>
                <span class='sr-only'>Pick</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {/* Keyed by market, so a row and its open strip outlast the price moves that redraw the rest. */}
            <For each={markets().map(m => m.id)}>
              {(_, i) => {
                const m = () => markets()[i()];
                const name = () => m().names[0];
                const price = (outcome: number) => shownPrices(m())[outcome];
                return (
                  <>
                    <tr classList={{ 'is-sel': isSelected(props, m().id) }}>
                      <td>
                        <b>{name()}</b>
                        <Holding store={props.store} market={m().id} outcome={0} side='yes' />
                        <Holding store={props.store} market={m().id} outcome={1} side='no' />
                      </td>
                      <td class='num'>{m().records?.[0]}</td>
                      <td class='dr-hide-s'>
                        <Show when={deckOf(m())}>
                          {deck => (
                            <span class='dr-deck'>
                              <ArchetypeIcons slugs={iconsOf(deck())} size={20} />
                              {deck()}
                            </span>
                          )}
                        </Show>
                      </td>
                      <td class='num dr-hide-s'>{price(0)}%</td>
                      <td class='dr-picks'>
                        <Show
                          when={gateOf(props.store, m()).open}
                          fallback={<span class='dr-tag'>{playerResult(m(), target())}</span>}
                        >
                          <PickButton
                            {...props}
                            market={m()}
                            outcome={0}
                            label={`Yes ${price(0)}`}
                            aria={`${name()} ${ASKS[target()].yes}`}
                          />
                          <PickButton
                            {...props}
                            market={m()}
                            outcome={1}
                            label={`No ${price(1)}`}
                            aria={`${name()} ${ASKS[target()].no}`}
                          />
                        </Show>
                      </td>
                    </tr>
                    <PickStrip {...props} market={m().id} cols={5} />
                  </>
                );
              }}
            </For>
          </tbody>
        </table>
      </div>
    </section>
  );
}
