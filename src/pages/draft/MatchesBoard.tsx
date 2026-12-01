import { For, Show } from 'solid-js';
import { latestMatches, type Market } from '../../../shared/draft/book';
import { type BoardProps, Holding, isSelected, MarketBar, PickButton, PickStrip, regionOf, SeatLink } from './Boards';
import { gateOf, shownPrices } from './view';

/** What a round's match picks settle on: a top cut round by its name, a Swiss one with its tie rule. */
function settlesOn(market: Market | undefined): string {
  return market?.stage ?? `Round ${market?.round ?? ''} · a tie refunds`;
}

function seatResult(market: Market, seat: number): string {
  if (market.status === 'void') {
    return 'Tie, refunded';
  }
  return market.status === 'settled' && market.result === seat ? 'Won' : '';
}

/** The latest round's top tables: who wins each one. */
export function MatchesBoard(props: BoardProps) {
  const markets = () => latestMatches(props.store.book().markets);
  const region = regionOf(props, 'matches');
  return (
    <section class='dr-narrow' aria-labelledby={region.labelledby}>
      <h2 id={region.id} class='sr-only'>
        Matches
      </h2>
      <Show when={markets().length > 0} fallback={<p class='dr-empty'>Match picks open when a round pairs.</p>}>
        <MarketBar store={props.store} market={markets()[0]} settles={settlesOn(markets()[0])} />
        <ul class='dr-list'>
          {/* Keyed by market, so a row and its open strip outlast the price moves that redraw the rest. */}
          <For each={markets().map(m => m.id)}>
            {(_, i) => {
              const m = () => markets()[i()];
              const price = (outcome: number) => shownPrices(m())[outcome];
              return (
                <>
                  <li class='dr-match' classList={{ 'is-sel': isSelected(props, m().id) }}>
                    <span class='dr-table-no'>Table {m().table}</span>
                    {/* By outcome, so a pick elsewhere redraws names and records but not the focused button. */}
                    <For each={[0, 1]}>
                      {i => {
                        const who = () => ({ name: m().names[i], record: m().records?.[i] ?? '' });
                        return (
                          <div class='dr-seat' classList={{ 'is-won': m().status === 'settled' && m().result === i }}>
                            <span class='dr-seat-who'>
                              <b>
                                <SeatLink store={props.store} market={m()} seat={i} />
                              </b>
                              <span class='dr-sub'>{who().record}</span>
                              <Holding store={props.store} market={m().id} outcome={i} />
                            </span>
                            <Show
                              when={gateOf(props.store, m()).open}
                              fallback={<span class='dr-tag'>{seatResult(m(), i)}</span>}
                            >
                              <PickButton
                                {...props}
                                market={m().id}
                                outcome={i}
                                label={`Pick ${price(i)}`}
                                aria={`${who().name} wins table ${m().table}`}
                              />
                            </Show>
                          </div>
                        );
                      }}
                    </For>
                  </li>
                  <PickStrip {...props} market={m().id} />
                </>
              );
            }}
          </For>
        </ul>
      </Show>
    </section>
  );
}
