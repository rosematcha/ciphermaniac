import { createResource, createSignal, For, Show } from 'solid-js';
import { type Market, marketsOf } from '../../../shared/draft/book';
import { LIST_TIERS, type ListTier } from '../../../shared/draft/event';
import { ArchetypeIcons } from '../../components/ArchetypeIcon';
import { latestValue } from '../../lib/resource';
import { type BoardProps, Holding, isSelected, MarketBar, PickButton, regionOf, SeatLink, useProfiles } from './Boards';
import { fetchReportedDecks } from './data';
import { FINISHES } from './Slip';
import type { EventStore } from './store';
import { decksShown, gateOf, shownPrices } from './view';

/** How each finish reads once a player's pick on it settles. */
const ENDED: Record<ListTier, { made: string; missed: string }> = {
  day2: { made: 'Made day 2', missed: 'Missed day 2' },
  t128: { made: 'Made top 128', missed: 'Missed top 128' },
  cut: { made: 'Made top cut', missed: 'Missed top cut' }
};

/** The Chance column's head, for the finish the board shows. */
const CHANCE_OF: Record<ListTier, string> = { day2: 'Day 2 chance', t128: 'Top 128 chance', cut: 'Top cut chance' };

const marketOf = (store: EventStore, tier: ListTier, key: string): Market | undefined =>
  store.book().markets.find(m => m.id === `${tier}:${key}`);

/** The finishes a player can be picked for now. */
export const openFinishes = (store: EventStore, key: string): ListTier[] =>
  LIST_TIERS.filter(tier => {
    const m = marketOf(store, tier, key);
    return m !== undefined && gateOf(store, m).open;
  });

/** A market still to be decided: open, and not in its finish waiting for the final standings (book `Market.made`). */
const undecided = (m: Market | undefined): boolean => m?.status === 'open' && !m.made;

/** How a player's picks ended: the first finish they missed, or else the furthest they made. */
function ended(store: EventStore, key: string): string {
  const settled = LIST_TIERS.flatMap(tier => {
    const m = marketOf(store, tier, key);
    return m?.status === 'settled' || m?.made ? [{ tier, made: m.made === true || m.result === 0 }] : [];
  });
  const missed = settled.find(s => !s.made);
  const made = settled.filter(s => s.made).at(-1);
  return missed ? ENDED[missed.tier].missed : made ? ENDED[made.tier].made : '';
}

/** Featured players: will each make day 2, the top 128, or the top cut? The finish is chosen in the pick's dialog. */
export function PlayersBoard(props: BoardProps) {
  // One row per player, in the order they were featured, so rows keep their place as prices move.
  const players = () => marketsOf(props.store.book().markets, 'day2');
  const [query, setQuery] = createSignal('');
  const found = () => {
    const q = query().trim().toLowerCase();
    return players().filter(m => m.names[0]?.toLowerCase().includes(q));
  };
  // The board shows the first finish any player is still open on, so a paired round doesn't fall back to a settled one.
  const finish = () => LIST_TIERS.find(tier => marketsOf(props.store.book().markets, tier).some(undecided)) ?? 'day2';
  // Decks come from the live page's reports, where viewers have named one; icons from the card book's. Read only once they show.
  const showDecks = () => decksShown(props.store.book().event);
  const [reports] = createResource(() => showDecks() && props.store.book().event?.slug, fetchReportedDecks);
  // Read without suspending, so the page stays up and the deck cells fill in when the reports come.
  const deckOf = (key: string) => latestValue(reports)?.[key] ?? '';
  const iconsOf = (label: string) => props.store.book().decks.find(d => d.label === label)?.icons ?? [];
  const region = regionOf(props, 'players');
  const profileOf = useProfiles();
  const bar = () => {
    const shown = marketsOf(props.store.book().markets, finish());
    return shown.find(undecided) ?? shown[0];
  };
  return (
    <section class='dr-narrow' aria-labelledby={region.labelledby}>
      <h2 id={region.id} class='sr-only'>
        Players
      </h2>
      <Show when={players().length > 0} fallback={<p class='dr-empty'>Player picks open when round 1 pairs.</p>}>
        <MarketBar store={props.store} market={bar()} />
        {/* RK9 lists a player once their decklist is in, so the roster grows until round 1 pairs. */}
        <Show when={props.store.book().event?.round === 0}>
          <p class='dr-foot dr-top'>
            Players appear on the roster as they submit their decklist. Check back later to see more players if your
            favorites aren't here!
          </p>
        </Show>
        <input
          class='search dr-player-search'
          type='search'
          placeholder='Find a player'
          aria-label='Find a player'
          value={query()}
          onInput={e => setQuery(e.currentTarget.value)}
        />
        <div class='table-wrap dr-table'>
          <table class='data'>
            <thead>
              <tr>
                <th scope='col'>Player</th>
                <th scope='col' class='num'>
                  Record
                </th>
                <Show when={showDecks()}>
                  <th scope='col' class='col-secondary'>
                    Deck
                  </th>
                </Show>
                <th scope='col' class='num col-secondary'>
                  {CHANCE_OF[finish()]}
                </th>
                <th scope='col'>
                  <span class='sr-only'>Pick</span>
                </th>
              </tr>
            </thead>
            <tbody>
              <For each={found().map(m => m.keys?.[0] ?? '')}>
                {key => {
                  const m = () => marketOf(props.store, finish(), key) ?? marketOf(props.store, 'day2', key);
                  // A settled market keeps the record it settled on, so the record comes from one still open.
                  const record = () =>
                    (LIST_TIERS.map(tier => marketOf(props.store, tier, key)).find(o => o?.status === 'open') ?? m())
                      ?.records?.[0];
                  const chance = () => {
                    const shown = m();
                    return shown && undecided(shown) ? `${shownPrices(shown)[0]}%` : '';
                  };
                  return (
                    <tr classList={{ 'is-sel': isSelected(props, `player:${key}`) }}>
                      <td>
                        <Show when={m()}>
                          {shown => (
                            <b>
                              <SeatLink store={props.store} market={shown()} seat={0} profileOf={profileOf()} />
                            </b>
                          )}
                        </Show>
                        <For each={LIST_TIERS}>
                          {tier => (
                            <Holding store={props.store} market={`${tier}:${key}`} outcome={0} side={FINISHES[tier]} />
                          )}
                        </For>
                      </td>
                      <td class='num'>{record()}</td>
                      <Show when={showDecks()}>
                        <td class='col-secondary'>
                          <Show when={deckOf(key)}>
                            {deck => (
                              <span class='dr-deck'>
                                <ArchetypeIcons slugs={iconsOf(deck())} size={20} />
                                {deck()}
                              </span>
                            )}
                          </Show>
                        </td>
                      </Show>
                      <td class='num col-secondary'>{chance()}</td>
                      <td class='dr-picks'>
                        <Show
                          when={openFinishes(props.store, key).length > 0}
                          fallback={<span class='dr-tag'>{ended(props.store, key)}</span>}
                        >
                          <PickButton
                            {...props}
                            market={`player:${key}`}
                            outcome={0}
                            label='Pick'
                            aria={m()?.names[0] ?? ''}
                            dialog
                          />
                        </Show>
                      </td>
                    </tr>
                  );
                }}
              </For>
            </tbody>
          </table>
        </div>
      </Show>
    </section>
  );
}
