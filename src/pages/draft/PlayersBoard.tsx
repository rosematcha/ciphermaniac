import { createSignal, For, Show } from 'solid-js';
import { Segmented } from '@ciphermaniac/design/components/Segmented';
import { ArchetypeIcons } from '../../components/ArchetypeIcon';
import { type BoardProps, Holding, isSelected, MarketBar, PickButton, PickStrip } from './Boards';
import { gate, type Market, marketsOf, playersOf } from './book';
import { records } from './sim';
import { deckIcons, deckName, shownPrices } from './view';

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
  const markets = () => marketsOf(props.store.book(), target());
  const players = () => playersOf(props.store.book());
  const recs = () => records(players(), props.store.book().event.swiss);
  const record = (id: number) => {
    const r = recs()[id];
    return `${r.wins}-${r.losses}-${r.ties}`;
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
                const player = () => players()[m().subject];
                const price = (outcome: number) => shownPrices(m())[outcome];
                return (
                  <>
                    <tr classList={{ 'is-sel': isSelected(props, m().id) }}>
                      <td>
                        <b>{player().name}</b>
                        <Holding store={props.store} market={m().id} outcome={0} side='yes' />
                        <Holding store={props.store} market={m().id} outcome={1} side='no' />
                      </td>
                      <td class='num'>{record(player().id)}</td>
                      <td class='dr-hide-s'>
                        <span class='dr-deck'>
                          <ArchetypeIcons slugs={deckIcons(player().deck)} size={20} />
                          {deckName(player().deck)}
                        </span>
                      </td>
                      <td class='num dr-hide-s'>{price(0)}%</td>
                      <td class='dr-picks'>
                        <Show
                          when={gate(props.store.book(), m()).open}
                          fallback={<span class='dr-tag'>{playerResult(m(), target())}</span>}
                        >
                          <PickButton
                            {...props}
                            market={m()}
                            outcome={0}
                            label={`Yes ${price(0)}`}
                            aria={`${player().name} ${ASKS[target()].yes}`}
                          />
                          <PickButton
                            {...props}
                            market={m()}
                            outcome={1}
                            label={`No ${price(1)}`}
                            aria={`${player().name} ${ASKS[target()].no}`}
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
