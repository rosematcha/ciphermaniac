import { For, type JSX, Show } from 'solid-js';
import { InfoTip } from '@ciphermaniac/design/components/InfoTip';
import { ArchetypeIcons } from '../../components/ArchetypeIcon';
import { DECK_ID, type Market } from '../../../shared/draft/book';
import { type Selection, Slip } from './Slip';
import type { DraftStore } from './store';
import { change, changeSinceOpen, gateOf, picksOn, points, shownPrices } from './view';

export interface BoardProps {
  store: DraftStore;
  selected: Selection | null;
  /** Selects a pick, or clears it with null. */
  onPick: (sel: Selection | null) => void;
}

/** Whether this market's pick is selected, on this outcome when one is given. */
export function isSelected(props: BoardProps, market: string, outcome?: number): boolean {
  return props.selected?.market === market && (outcome === undefined || props.selected.outcome === outcome);
}

/** What you'd be paid on this outcome, if you hold any of it. */
export function Holding(props: { store: DraftStore; market: string; outcome: number; side?: string }) {
  const held = () => {
    const { wallet, event } = props.store.book();
    return picksOn(wallet, event?.slug ?? '', props.market, props.outcome).filter(p => !p.result);
  };
  const pays = () => held().reduce((sum, p) => sum + p.payout, 0);
  return (
    <Show when={held().length > 0}>
      <span class='dr-held'>
        {props.side ? `You, ${props.side}` : 'You'}: pays {points(pays())}
      </span>
    </Show>
  );
}

export function PickButton(props: BoardProps & { market: Market; outcome: number; label: string; aria: string }) {
  return (
    <button
      type='button'
      class='dr-buy'
      aria-expanded={isSelected(props, props.market.id, props.outcome)}
      aria-label={`${props.label}: ${props.aria}`}
      data-pick={`${props.market.id}:${props.outcome}`}
      onClick={() =>
        props.onPick(
          isSelected(props, props.market.id, props.outcome) ? null : { market: props.market.id, outcome: props.outcome }
        )
      }
    >
      {props.label}
    </button>
  );
}

function barLabel(store: DraftStore, market: Market | undefined): string {
  if (!market) {
    return 'Picks are closed';
  }
  if (market.kind === 'deck' && market.status === 'settled') {
    return `Settled: ${market.names[market.result ?? 0]} won`;
  }
  const g = gateOf(store, market);
  return g.open ? 'Picks open' : g.note;
}

/** Whether a board takes picks, and what it settles on. */
export function MarketBar(props: { store: DraftStore; market: Market | undefined; settles: string }) {
  return (
    <div class='dr-bar'>
      <b>{barLabel(props.store, props.market)}</b>
      <Show when={props.market?.status === 'open'}>
        <InfoTip label='About these picks'>{props.settles}</InfoTip>
      </Show>
    </div>
  );
}

/** The pick strip under a row, while one of that row's picks is selected; `cols` makes it a table row. */
export function PickStrip(props: BoardProps & { market: string; outcome?: number; cols?: number }) {
  const selection = () => (isSelected(props, props.market, props.outcome) ? props.selected : null);
  return (
    <Show when={selection()} keyed>
      {sel => {
        const slip = <Slip store={props.store} selection={sel} onClose={() => props.onPick(null)} />;
        return props.cols ? (
          <tr class='dr-strip'>
            <td class='dr-strip-cell' colspan={props.cols}>
              {slip}
            </td>
          </tr>
        ) : (
          <li class='dr-strip'>{slip}</li>
        );
      }}
    </Show>
  );
}

function resultTag(market: Market, outcome: number): JSX.Element {
  return (
    <Show when={market.status === 'settled'}>
      <span class='dr-tag'>{market.result === outcome ? 'Won' : ''}</span>
    </Show>
  );
}

/** The winning-deck board: one row per deck, the crowd's chance, and a pick button while picks are open. */
export function DecksBoard(props: BoardProps) {
  const market = () => props.store.book().markets.find(m => m.id === DECK_ID);
  const open = () => gateOf(props.store, market()).open;
  const rows = () => {
    const m = market();
    return m ? shownPrices(m).map((price, outcome) => ({ m, price, outcome })) : [];
  };
  return (
    <section class='dr-narrow' aria-labelledby='dr-decks-head'>
      <h2 id='dr-decks-head' class='sr-only'>
        Winning deck
      </h2>
      <MarketBar store={props.store} market={market()} settles='Which deck wins · settles when the lists post' />
      <ul class='dr-list' classList={{ 'is-closed': !open() }}>
        {/* Keyed by outcome, so a row and its open strip outlast the price moves that redraw the rest. */}
        <For each={rows().map(r => r.outcome)}>
          {outcome => {
            const row = () => rows()[outcome];
            return (
              <>
                <li
                  class='dr-row'
                  classList={{
                    'is-won': row().m.status === 'settled' && row().m.result === outcome,
                    'is-sel': isSelected(props, row().m.id, outcome)
                  }}
                >
                  <ArchetypeIcons slugs={row().m.icons?.[outcome] ?? []} reserveSlot />
                  <span class='dr-name'>
                    {row().m.names[outcome]}
                    <Holding store={props.store} market={row().m.id} outcome={outcome} />
                  </span>
                  <span class='dr-chance'>{row().price}%</span>
                  <span
                    class='dr-chg'
                    classList={{
                      up: changeSinceOpen(row().m, outcome) > 0,
                      down: changeSinceOpen(row().m, outcome) < 0
                    }}
                  >
                    {change(changeSinceOpen(row().m, outcome))}
                  </span>
                  <Show when={open()} fallback={resultTag(row().m, outcome)}>
                    <PickButton
                      {...props}
                      market={row().m}
                      outcome={outcome}
                      label={`Pick ${row().price}`}
                      aria={`${row().m.names[outcome]} wins`}
                    />
                  </Show>
                </li>
                <PickStrip {...props} market={row().m.id} outcome={outcome} />
              </>
            );
          }}
        </For>
      </ul>
    </section>
  );
}
