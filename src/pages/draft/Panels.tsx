import { createEffect, createSignal, For, onCleanup, Show } from 'solid-js';
import { Icon } from '@ciphermaniac/design/components/Icon';
import { InfoTip } from '@ciphermaniac/design/components/InfoTip';
import { CardImage } from '../../components/CardImage';
import { cardLeast, HOUSE_STAKE, houseOffered, riding, START_BALANCE } from './book';
import { cardLabel, outcomeText } from './CardSlip';
import { pickLabel } from './Slip';
import type { DraftStore } from './store';
import { EVENT_NAME, eventStatus, nextStepLabel, points, settledNet, signed } from './view';

/** A short message for screen readers when an action takes away the control that was focused. */
const [notice, setNotice] = createSignal('');

/** Start over wipes the season, so it asks first and says what goes. */
function StartOver(props: { store: DraftStore }) {
  const [asking, setAsking] = createSignal(false);
  let keep: HTMLButtonElement | undefined;
  let start: HTMLButtonElement | undefined;
  const cancel = () => {
    setAsking(false);
    queueMicrotask(() => start?.focus());
  };
  const ask = () => {
    setAsking(true);
    queueMicrotask(() => keep?.focus());
  };
  return (
    <Show
      when={asking()}
      fallback={
        <button ref={start} type='button' class='btn btn-ghost' onClick={ask}>
          Start over
        </button>
      }
    >
      <span class='dr-confirm' role='group' aria-label='Start over?'>
        <span>Clear every pick and reset to {points(START_BALANCE)} points?</span>
        <button ref={keep} type='button' class='btn btn-ghost' onClick={cancel}>
          Keep playing
        </button>
        <button
          type='button'
          class='btn btn-secondary'
          onClick={() => {
            cancel();
            props.store.startOver();
          }}
        >
          Clear season
        </button>
      </span>
    </Show>
  );
}

/** How long the replay button waits after a step before it takes another press. */
const SETTLE_MS = 350;

/** The prototype's step button: the made-up event moves one step per press. */
function StepButton(props: { store: DraftStore }) {
  const over = () => props.store.book().event.phase === 'done';
  // A press waits for the one before it to land and then a moment more, so quick clicks can't run past the
  // final's results or a pick window before anyone sees the new state.
  let busy = false;
  let readyAt = 0;
  return (
    // One button for every step, the next event included, so keyboard focus stays on it.
    <button
      type='button'
      class='btn btn-secondary'
      onClick={e => {
        // The second click of a double-click is ignored, so a habit can't skip a pick window or the final's results.
        if (e.detail > 1 || busy || performance.now() < readyAt) {
          return;
        }
        busy = true;
        void (over() ? props.store.nextEvent() : props.store.step()).finally(() => {
          busy = false;
          readyAt = performance.now() + SETTLE_MS;
        });
      }}
    >
      {over() ? 'Next event' : nextStepLabel(props.store.book())}
    </button>
  );
}

/** Event name, where it stands with the replay controls, the wallet, and the house offer when it's up. */
export function DraftHeader(props: { store: DraftStore; quiet: boolean }) {
  onCleanup(() => setNotice(''));
  return (
    <header class='dr-head dr-narrow'>
      <h1 class='dr-event'>{EVENT_NAME}</h1>
      <p class='dr-status' aria-live='polite'>
        {eventStatus(props.store.book())}
      </p>
      <div class='dr-replay' role='group' aria-label='Prototype replay'>
        <StepButton store={props.store} />
        <StartOver store={props.store} />
        <InfoTip label='About the prototype'>
          <b>Prototype.</b> A made-up regional with invented players, on the deck shares the card odds use. Each press
          moves it one step.
        </InfoTip>
      </div>
      <p class='dr-balance'>
        <b>{points(props.store.book().balance)}</b> points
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
    if (!houseOffered(props.store.book())) {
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
    <Show when={houseOffered(props.store.book())}>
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
            <CardImage set='MEG' number='114' size='sm' alt="Boss's Orders" class='dr-house-card' lazy={false} />
            <div>
              <h2 id='dr-house-head'>You're nearly out of points</h2>
              <p>The house puts up {HOUSE_STAKE} points that Boss's Orders is in a top cut list. You put up nothing.</p>
              <dl class='dr-facts'>
                <div>
                  <dt>Played in São Paulo</dt>
                  <dd>90% of lists</dd>
                </div>
                <div>
                  <dt>Played in Buenos Aires</dt>
                  <dd>96% of lists</dd>
                </div>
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
  const book = store.book();
  const open: Row[] = [];
  const settled: Row[] = [];
  for (const p of book.picks) {
    const label = pickLabel(store, { market: p.market, outcome: p.outcome });
    const key = `m${p.id}`;
    if (p.result) {
      const net = p.result === 'won' ? p.payout - p.charge : -p.charge;
      settled.push({ key, label, stake: p.charge, ...netText(net, p.result === 'refunded') });
    } else {
      open.push({ key, label, stake: p.charge, average: p.average.toFixed(1), pays: points(p.payout) });
    }
  }
  for (const p of book.cardPicks) {
    const label = cardLabel(p.card, p.exact);
    const key = `c${p.id}`;
    if (p.result) {
      const found = p.outcome ? `${label}: ${outcomeText(p.outcome, p.exact)}` : label;
      settled.push({ key, label: found, stake: p.stake, ...netText((p.paid ?? 0) - p.stake, false) });
    } else {
      open.push({ key, label, stake: p.stake, average: '–', pays: `${points(cardLeast(book, p))}+` });
    }
  }
  if (book.house.claimed && !book.house.result) {
    open.push({ key: 'house', label: HOUSE_LABEL, stake: 0, average: '–', pays: points(HOUSE_STAKE) });
  }
  if (book.house.result) {
    settled.push({
      key: 'house',
      label: HOUSE_LABEL,
      stake: 0,
      ...netText(book.house.result === 'won' ? HOUSE_STAKE : 0, false)
    });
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

/** Your wallet, open picks and settled picks. */
export function MyPicks(props: { store: DraftStore }) {
  const book = () => props.store.book();
  const rows = () => rowsOf(props.store);
  return (
    <section class='dr-narrow' aria-labelledby='dr-mine-head'>
      <h2 id='dr-mine-head' class='sr-only'>
        My picks
      </h2>
      <dl class='dr-stats'>
        <div>
          <dt>Points</dt>
          <dd>{points(book().balance)}</dd>
        </div>
        <div>
          <dt>Riding</dt>
          <dd>{points(riding(book()))}</dd>
        </div>
        <div>
          <dt>Settled</dt>
          <dd>{signed(settledNet(book()))}</dd>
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
    </section>
  );
}
