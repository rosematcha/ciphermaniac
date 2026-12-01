import { createEffect, createSignal, For, onCleanup, Show } from 'solid-js';
import { Icon } from '@ciphermaniac/design/components/Icon';
import {
  cardLeast,
  DECK_ID,
  HOUSE_CARD,
  HOUSE_STAKE,
  houseOffered,
  riding,
  settledNet
} from '../../../shared/draft/book';
import { CardImage } from '../../components/CardImage';
import { AccountLine, type OpenSignIn } from './Account';
import { outcomeText, pickedCard } from './CardSlip';
import { aboutLabel } from './Slip';
import type { DraftStore } from './store';
import { eventStatus, points, signed } from './view';

/** A short message for screen readers when an action takes away the control that was focused. */
const [notice, setNotice] = createSignal('');

/** Event name, where it stands, the wallet, and the house offer when it's up. */
export function DraftHeader(props: { store: DraftStore; quiet: boolean }) {
  onCleanup(() => setNotice(''));
  const book = () => props.store.book();
  return (
    <header class='dr-head dr-narrow'>
      <h1 class='dr-event'>{book().event?.name ?? book().upcoming?.name ?? 'Draft'}</h1>
      <p class='dr-status' aria-live='polite'>
        {eventStatus(book().event, book().upcoming?.firstDay, props.store.now())}
      </p>
      <p class='dr-balance'>
        <b>{points(book().wallet.balance)}</b> points
      </p>
      <HouseOffer store={props.store} quiet={props.quiet} />
      <p class='sr-only' aria-live='polite'>
        {notice()}
      </p>
    </header>
  );
}

/** Closes the house offer on Escape or a press outside it, while it's open. */
function dismissOn(root: () => HTMLElement | undefined, close: () => void): void {
  const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
  const onPointer = (e: PointerEvent) => {
    if (e.target instanceof Node && !root()?.contains(e.target)) {
      close();
    }
  };
  document.addEventListener('keydown', onKey);
  document.addEventListener('pointerdown', onPointer);
  onCleanup(() => {
    document.removeEventListener('keydown', onKey);
    document.removeEventListener('pointerdown', onPointer);
  });
}

/** Whether the house offer is up for this wallet at this event. */
function offered(store: DraftStore): boolean {
  const { wallet, event, markets, cards } = store.book();
  const deck = markets.find(m => m.id === DECK_ID);
  return cards.some(c => c.name === HOUSE_CARD) && houseOffered(wallet, event, deck, store.now());
}

/** The pity pick: offered only when you're nearly out and the winner market still trades, behind a disclosure. */
function HouseOffer(props: { store: DraftStore; quiet: boolean }) {
  const [open, setOpen] = createSignal(false);
  let root: HTMLDivElement | undefined;
  let toggle: HTMLButtonElement | undefined;
  // Focus inside the panel goes back to its button, so closing it never drops the keyboard to the page.
  const close = () => {
    const inside = root?.contains(document.activeElement);
    setOpen(false);
    if (inside) {
      toggle?.focus();
    }
  };
  createEffect(() => {
    if (open()) {
      dismissOn(() => root, close);
    }
  });
  // Closed once the offer is taken or goes away, so the next one starts closed.
  createEffect(() => {
    if (!offered(props.store)) {
      setOpen(false);
    }
  });
  const take = () => {
    void props.store.claimHouse().then(taken => {
      if (!taken) {
        return;
      }
      // Cleared first so a repeat claim on a later event is announced again.
      setNotice('');
      queueMicrotask(() =>
        setNotice(`House offer taken. It pays ${HOUSE_STAKE} if Boss's Orders is in a top cut list.`)
      );
      document.querySelector<HTMLElement>('.dr-tabs [role="tab"][aria-selected="true"]')?.focus();
    });
  };
  return (
    <Show when={offered(props.store)}>
      <div ref={root} class='dr-offer'>
        <button
          ref={toggle}
          type='button'
          class='btn btn-secondary dr-offer-toggle'
          aria-expanded={open()}
          aria-controls='dr-house'
          onClick={() => setOpen(!open())}
        >
          House offer
          <Icon name={open() ? 'chevron-up' : 'chevron-down'} />
        </button>
        <Show when={open()}>
          <section id='dr-house' class='dr-house' aria-labelledby='dr-house-head'>
            <Show when={props.store.book().cards.find(c => c.name === HOUSE_CARD)}>
              {card => (
                <CardImage
                  set={card().set}
                  number={card().number}
                  size='sm'
                  alt={HOUSE_CARD}
                  class='dr-house-card'
                  lazy={false}
                />
              )}
            </Show>
            <div>
              <h2 id='dr-house-head'>You're nearly out of points</h2>
              <p>The house puts up {HOUSE_STAKE} points that Boss's Orders is in a top cut list. You put up nothing.</p>
              <dl class='dr-facts'>
                <div>
                  <dt>Pays if it's in a top cut list, when the lists post</dt>
                  <dd>{HOUSE_STAKE}</dd>
                </div>
              </dl>
              <button type='button' class={props.quiet ? 'btn btn-secondary' : 'btn btn-primary'} onClick={take}>
                Take it
              </button>
            </div>
          </section>
        </Show>
      </div>
    </Show>
  );
}

interface Row {
  key: string;
  label: string;
  stake: number;
  /** Open rows: the average price, or a dash for house-priced picks. */
  average?: string;
  /** Open rows: what it pays. */
  pays?: string;
  /** Settled rows: the net result, and which way it went. */
  result?: string;
  tone?: 'up' | 'down';
}

const HOUSE_LABEL = "House offer: Boss's Orders in a top cut list";

function netText(net: number, refunded: boolean): { result: string; tone?: Row['tone'] } {
  if (refunded) {
    return { result: 'Refunded' };
  }
  return { result: signed(net), tone: net > 0 ? 'up' : net < 0 ? 'down' : undefined };
}

/** Every pick as a row, market picks, card picks and the house offer alike, split into open and settled. */
function rowsOf(store: DraftStore): { open: Row[]; settled: Row[] } {
  const { wallet } = store.book();
  const open: Row[] = [];
  const settled: Row[] = [];
  for (const p of wallet.picks) {
    const label = aboutLabel(p.about, p.outcome);
    const key = `m${p.id}`;
    if (p.result) {
      const net = p.result === 'won' ? p.payout - p.charge : -p.charge;
      settled.push({ key, label, stake: p.charge, ...netText(net, p.result === 'refunded') });
    } else {
      open.push({ key, label, stake: p.charge, average: p.average.toFixed(1), pays: points(p.payout) });
    }
  }
  for (const p of wallet.cardPicks) {
    const label = pickedCard(p);
    const key = `c${p.id}`;
    if (p.result) {
      const found = p.outcome ? `${label}: ${outcomeText(p.outcome, p.exact?.copies)}` : label;
      settled.push({ key, label: found, stake: p.stake, ...netText((p.paid ?? 0) - p.stake, false) });
    } else {
      open.push({ key, label, stake: p.stake, average: '–', pays: `${points(cardLeast(p))}+` });
    }
  }
  for (const h of wallet.house) {
    const key = `h${h.slug}`;
    if (h.result) {
      settled.push({ key, label: HOUSE_LABEL, stake: 0, ...netText(h.result === 'won' ? HOUSE_STAKE : 0, false) });
    } else {
      open.push({ key, label: HOUSE_LABEL, stake: 0, average: '–', pays: points(HOUSE_STAKE) });
    }
  }
  return { open, settled };
}

function RowsTable(props: { rows: Row[]; settled: boolean }) {
  return (
    <div class='dr-table'>
      <table class='data'>
        <thead>
          <tr>
            <th scope='col'>Pick</th>
            <th scope='col' class='num'>
              Stake
            </th>
            <Show
              when={props.settled}
              fallback={
                <>
                  <th scope='col' class='num dr-hide-s'>
                    Average
                  </th>
                  <th scope='col' class='num'>
                    Pays
                  </th>
                </>
              }
            >
              <th scope='col' class='num'>
                Result
              </th>
            </Show>
          </tr>
        </thead>
        <tbody>
          <For each={props.rows}>
            {r => (
              <tr>
                <td>{r.label}</td>
                <td class='num'>{points(r.stake)}</td>
                <Show
                  when={props.settled}
                  fallback={
                    <>
                      <td class='num dr-hide-s'>{r.average}</td>
                      <td class='num'>{r.pays}</td>
                    </>
                  }
                >
                  <td class='num' classList={{ 'is-up': r.tone === 'up', 'is-down': r.tone === 'down' }}>
                    {r.result}
                  </td>
                </Show>
              </tr>
            )}
          </For>
        </tbody>
      </table>
    </div>
  );
}

/** Your wallet, open picks and settled picks, and who the season belongs to. */
export function MyPicks(props: { store: DraftStore; onSignIn: OpenSignIn }) {
  const wallet = () => props.store.book().wallet;
  const rows = () => rowsOf(props.store);
  return (
    <section class='dr-narrow' aria-labelledby='dr-mine-head'>
      <h2 id='dr-mine-head' class='sr-only'>
        My picks
      </h2>
      <dl class='dr-stats'>
        <div>
          <dt>Points</dt>
          <dd>{points(wallet().balance)}</dd>
        </div>
        <div>
          <dt>Riding</dt>
          <dd>{points(riding(wallet()))}</dd>
        </div>
        <div>
          <dt>Settled</dt>
          <dd>{signed(settledNet(wallet()))}</dd>
        </div>
      </dl>
      <Show when={rows().open.length > 0 || rows().settled.length > 0} fallback={<p class='dr-empty'>No picks yet.</p>}>
        <Show when={rows().open.length > 0}>
          <h3 class='dr-h3'>Open</h3>
          <RowsTable rows={rows().open} settled={false} />
        </Show>
        <Show when={rows().settled.length > 0}>
          <h3 class='dr-h3'>Settled</h3>
          <RowsTable rows={rows().settled} settled />
        </Show>
      </Show>
      <AccountLine store={props.store} onSignIn={props.onSignIn} />
    </section>
  );
}
