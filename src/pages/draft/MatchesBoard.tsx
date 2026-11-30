import { For, Show } from 'solid-js';
import { type BoardProps, Holding, isSelected, MarketBar, PickButton, PickStrip } from './Boards';
import { gate, type Market, matchMarkets, playersOf } from './book';
import type { EventState } from './event';
import { records, SWISS_ROUNDS } from './sim';
import { cutRoundName, shownPrices } from './view';

function roundName(event: EventState, round: number): string {
  return round > SWISS_ROUNDS ? cutRoundName(event) : `Round ${round} · a tie refunds`;
}

function seatResult(market: Market, seat: number): string {
  if (market.status === 'void') {
    return 'Tie, refunded';
  }
  return market.status === 'settled' && market.result === seat ? 'Won' : '';
}

/** The latest round's top tables: who wins each one. */
export function MatchesBoard(props: BoardProps) {
  const markets = () => matchMarkets(props.store.book());
  const players = () => playersOf(props.store.book());
  const recs = () => records(players(), props.store.book().event.swiss.slice(0, (markets()[0]?.round ?? 1) - 1));
  const seat = (id: number) => {
    const r = recs()[id];
    return { name: players()[id].name, record: `${r.wins}-${r.losses}-${r.ties}` };
  };
  return (
    <section class='dr-narrow' aria-labelledby='dr-matches-head'>
      <h2 id='dr-matches-head' class='sr-only'>
        Matches
      </h2>
      <Show when={markets().length > 0} fallback={<p class='dr-empty'>Match picks open when a round pairs.</p>}>
        <MarketBar
          store={props.store}
          market={markets()[0]}
          settles={roundName(props.store.book().event, markets()[0]?.round ?? 0)}
        />
        <ul class='dr-list'>
          {/* Keyed by market, so a row and its open strip outlast the price moves that redraw the rest. */}
          <For each={markets().map(m => m.id)}>
            {(_, i) => {
              const m = () => markets()[i()];
              const price = (outcome: number) => shownPrices(m())[outcome];
              return (
                <>
                  <li class='dr-match' classList={{ 'is-sel': isSelected(props, m().id) }}>
                    <span class='dr-table-no'>Table {m().subject}</span>
                    {/* By outcome, so a pick elsewhere redraws names and records but not the focused button. */}
                    <For each={[0, 1]}>
                      {i => {
                        const who = () => seat(m().seats?.[i] ?? 0);
                        return (
                          <div class='dr-seat' classList={{ 'is-won': m().status === 'settled' && m().result === i }}>
                            <span class='dr-seat-who'>
                              <b>{who().name}</b>
                              <span class='dr-sub'>{who().record}</span>
                              <Holding store={props.store} market={m().id} outcome={i} />
                            </span>
                            <Show
                              when={gate(props.store.book(), m()).open}
                              fallback={<span class='dr-tag'>{seatResult(m(), i)}</span>}
                            >
                              <PickButton
                                {...props}
                                market={m()}
                                outcome={i}
                                label={`Pick ${price(i)}`}
                                aria={`${who().name} wins table ${m().subject}`}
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
