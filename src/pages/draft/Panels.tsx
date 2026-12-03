import { createEffect, createSignal, For, onCleanup, Show } from 'solid-js';
import { Skeleton } from '@ciphermaniac/design/components/Skeleton';
import { Icon } from '@ciphermaniac/design/components/Icon';
import {
  cardLeast,
  cardMost,
  type CardPick,
  type DeckPick,
  HOUSE_CARD,
  HOUSE_STAKE,
  houseOffered,
  type Pick as MarketPick,
  paysAt,
  perCopy,
  pickPaid,
  riding,
  settledNet,
  type Wallet
} from '../../../shared/draft/book';
import { nextBoard } from '../../../shared/draft/board';
import { type Part, storedSchedule } from './data';
import { CardImage } from '../../components/CardImage';
import { AccountLine, type OpenSignIn } from './Account';
import { cardAsk, outcomeText } from './CardSlip';
import { type Art, PickArt } from './PickArt';
import { aboutName, FINISHES } from './Slip';
import type { EventStore } from './store';
import { shortName } from '../../../shared/live/eventName';
import { boardEvents, copiesText, eventStatus, perCopyText, playRate, points, signed, tenths } from './view';

/** A short message for screen readers when an action takes away the control that was focused. */
const [notice, setNotice] = createSignal('');

const nameOf = (part: Part) => part.event?.name ?? part.upcoming?.name ?? '';

/** Where one event stands; on a board, each line names its event. */
function statusOf(part: Part, now: number, board: boolean): string {
  const status = eventStatus(part.event, part.upcoming?.firstDay, now);
  return board ? `${shortName(nameOf(part))}: ${status}` : status;
}

/** Event name, where it stands, the wallet, and the house offer when it's up; on a board, every event's. */
export function DraftHeader(props: { store: EventStore; quiet: boolean }) {
  onCleanup(() => setNotice(''));
  const book = () => props.store.book();
  const board = () => book().parts.length > 1;
  // Until the season arrives, the schedule names the board, so the head keeps its height when it does.
  const schedule = storedSchedule();
  const planned = () => nextBoard(schedule, props.store.now());
  const names = () => (book().parts.length ? book().parts.map(nameOf) : planned().map(e => e.name));
  return (
    <header class='dr-head dr-narrow'>
      <h1 class='dr-event'>{names().join(' and ') || 'Draft'}</h1>
      <p class='dr-status' aria-live='polite'>
        <Show
          when={book().parts.length}
          fallback={<For each={planned()}>{() => <span class='dr-status-line'>{'\u00a0'}</span>}</For>}
        >
          <For each={book().parts}>
            {part => <span class='dr-status-line'>{statusOf(part, props.store.now(), board())}</span>}
          </For>
        </Show>
      </p>
      <p class='dr-balance'>
        <Show
          when={props.store.loaded()}
          fallback={
            <b>
              <Skeleton inline width='120px' height='1em' />
            </b>
          }
        >
          <b>{points(book().wallet.balance)}</b> points
        </Show>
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
function offered(store: EventStore): boolean {
  const { wallet, events, cards } = store.book();
  return cards.some(c => c.name === HOUSE_CARD) && houseOffered(wallet, events);
}

/** The pity pick: offered only when you're nearly out and deck picks are still open, behind a disclosure. */
function HouseOffer(props: { store: EventStore; quiet: boolean }) {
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
                <Show when={props.store.book().cards.find(c => c.name === HOUSE_CARD)}>
                  {card => (
                    <div>
                      <dt>
                        {boardEvents(props.store.book().event) > 1
                          ? 'Predicted for this weekend'
                          : 'Predicted for this event'}
                      </dt>
                      <dd>{playRate(card().rate)} of lists</dd>
                    </div>
                  )}
                </Show>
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
  /** Who or what the pick is on; a card's set and number go in `uid`. */
  name: string;
  uid?: string;
  /** What the pick asks of it, and once settled, what it found. */
  ask: string;
  art?: Art;
  stake: number;
  /** Open rows: the average price, or a dash for house-priced picks. */
  average?: string;
  /** Open rows: what it pays. */
  pays?: string;
  /** Open rows on a weekend board: what it pays at one event and at both. */
  detail?: string;
  /** Settled rows: the net result, and which way it went. */
  result?: string;
  tone?: 'up' | 'down';
}

const HOUSE_LABEL = "House offer: Boss's Orders in a top cut list";

/** A row's pick as one sentence, as its dialog wrote it, for screen readers. */
const sentence = (r: Row): string => [r.name, r.uid && `(${r.uid})`, r.ask].filter(Boolean).join(' ');

/** A deck's icons, from the card book's decks. */
export type IconsOf = (deck: string) => string[];

function netText(net: number, refunded: boolean): { result: string; tone?: Row['tone'] } {
  if (refunded) {
    return { result: 'Refunded' };
  }
  return { result: signed(net), tone: net > 0 ? 'up' : net < 0 ? 'down' : undefined };
}

/** What a settled card pick found; on a board, at each event, by name. */
function cardFound(p: CardPick): string {
  const each = (p.outcomes ?? (p.outcome ? [p.outcome] : [])).map(o => outcomeText(o, p.exact?.copies));
  const names = p.board ?? [];
  const named = each.length > 1 && names.length === each.length;
  return (named ? each.map((text, i) => `${shortName(names[i])}: ${text}`) : each).join('; ');
}

/** A deck's icons in this store's card book; none for a deck it doesn't track. */
export const iconsIn =
  (store: EventStore): IconsOf =>
  deck =>
    store.book().decks.find(d => d.label === deck)?.icons ?? [];

/** On a weekend board, the event a match or player pick is on, named as card outcomes name it. */
const eventOf = (p: MarketPick): string => (p.board ? `${shortName(p.board[0])}: ` : '');

/**
 * What an open card pick pays; on a weekend board, at one event first,
 * since that is the likelier, then at both in its receipt's words. `more`
 * marks a least.
 */
function boardPays(board: string[] | undefined, both: number, more = ''): Pick<Row, 'pays' | 'detail'> {
  const events = board?.length ?? 1;
  const one = Math.floor(both / events);
  return events > 1
    ? {
        pays: `${points(one)}${more}`,
        detail: `If right at one event: ${points(one)}${more}. If right at both events: ${points(both)}${more}.`
      }
    : { pays: `${points(both)}${more}` };
}

/** An open card pick's least; `+` marks it when a bonus could pay more, as its slip shows one figure when none can. */
function cardPays(p: CardPick): Pick<Row, 'pays' | 'detail'> {
  const least = cardLeast(p);
  return boardPays(p.board, least, cardMost(p) > least ? '+' : '');
}

/** What an open deck pick pays a copy, about; on a board, the range here and each event's in its detail. */
function deckPays(p: DeckPick): Pick<Row, 'pays' | 'detail'> {
  const rates = perCopy(p);
  if (rates.length < 2) {
    return { pays: perCopyText(rates, []) };
  }
  const [low, high] = [Math.min(...rates), Math.max(...rates)].map(tenths);
  const range = low === high ? low : `${low}–${high}`;
  return { pays: `about ${range} a copy`, detail: `Pays ${perCopyText(rates, p.board ?? [])}.` };
}

/** Deck picks as rows: open ones pay about so much a copy, as their dialog says; settled ones show the copies they counted. */
function deckRows(picks: DeckPick[], iconsOf: IconsOf, open: Row[], settled: Row[]) {
  for (const p of picks) {
    const ask = `makes ${FINISHES[p.tier]}`;
    const row = { key: `d${p.id}`, name: p.deck, art: { icons: iconsOf(p.deck) }, stake: p.stake };
    if (p.result) {
      const counted = p.made ? `${ask}: ${copiesText(p.made, p.board ?? [])}` : ask;
      settled.push({ ...row, ask: counted, ...netText((p.paid ?? 0) - p.stake, p.result === 'refunded') });
    } else {
      open.push({ ...row, ask, average: '–', ...deckPays(p) });
    }
  }
}

/** Card picks as rows, led by the card's art; settled ones say what the lists found. */
function cardRows(picks: CardPick[], open: Row[], settled: Row[]) {
  for (const p of picks) {
    const [set = '', number = ''] = p.card.split(' ');
    const ask = cardAsk(p.tier, p.exact?.copies);
    const row = { key: `c${p.id}`, name: p.name, uid: p.card, art: { card: { name: p.name, set, number } } };
    if (p.result) {
      const found = p.outcome ? `${ask}: ${cardFound(p)}` : ask;
      settled.push({
        ...row,
        ask: found,
        stake: p.stake,
        ...netText((p.paid ?? 0) - p.stake, p.result === 'refunded')
      });
    } else {
      open.push({ ...row, ask, stake: p.stake, average: '–', ...cardPays(p) });
    }
  }
}

/** Every pick as a row, market picks, deck picks, card picks and the house offer alike, split into open and settled. */
export function rowsOf(wallet: Wallet, iconsOf: IconsOf): { open: Row[]; settled: Row[] } {
  const open: Row[] = [];
  const settled: Row[] = [];
  for (const p of wallet.picks) {
    const { name, ask } = aboutName(p.about, p.outcome);
    const row = { key: `m${p.id}`, name: eventOf(p) + name, ask, stake: p.charge };
    if (p.result) {
      settled.push({ ...row, ...netText(pickPaid(p) - p.charge, p.result === 'refunded') });
    } else {
      // A player pick's least, `+` marking the finish bonus that can pay more, as card picks show theirs.
      const pays = `${points(paysAt(p))}${p.par ? '+' : ''}`;
      open.push({ ...row, average: p.average.toFixed(1), pays });
    }
  }
  deckRows(wallet.deckPicks, iconsOf, open, settled);
  cardRows(wallet.cardPicks, open, settled);
  for (const h of wallet.house) {
    const row = { key: `h${h.slug}`, name: HOUSE_LABEL, ask: '', stake: 0 };
    if (h.result) {
      const net = h.result === 'won' ? HOUSE_STAKE : 0;
      settled.push({ ...row, ...netText(net, h.result === 'refunded') });
    } else {
      open.push({ ...row, average: '–', pays: points(HOUSE_STAKE) });
    }
  }
  return { open, settled };
}

/**
 * A row's pick: its art, then its name over its ask. Screen readers hear the
 * one sentence its dialog wrote instead of the two lines.
 */
function PickCell(props: { row: Row }) {
  return (
    <span class='dr-pick-line'>
      <PickArt art={props.row.art} />
      <span>
        <span class='sr-only'>{sentence(props.row)}</span>
        <span aria-hidden='true'>
          <b>
            {props.row.name}
            <Show when={props.row.uid}>{uid => <span class='dr-uid'> {uid()}</span>}</Show>
          </b>
          {props.row.ask}
        </span>
        <Show when={props.row.detail}>
          <span class='dr-held'>{props.row.detail}</span>
        </Show>
      </span>
    </span>
  );
}

export function RowsTable(props: { rows: Row[]; settled: boolean }) {
  return (
    <div class='table-wrap dr-table'>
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
                  <th scope='col' class='num col-secondary'>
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
                <td>
                  <PickCell row={r} />
                </td>
                <td class='num'>{points(r.stake)}</td>
                <Show
                  when={props.settled}
                  fallback={
                    <>
                      <td class='num col-secondary'>{r.average}</td>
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
export function MyPicks(props: { store: EventStore; onSignIn: OpenSignIn }) {
  const wallet = () => props.store.book().wallet;
  const rows = () => rowsOf(wallet(), iconsIn(props.store));
  return (
    <section class='dr-narrow' aria-labelledby='dr-mine-head'>
      <h2 id='dr-mine-head' class='sr-only'>
        My picks
      </h2>
      <Show when={props.store.loaded()} fallback={<Skeleton height='160px' />}>
        <dl class='stat-band dr-stat-band'>
          <div class='stat-band-item'>
            <dt>Points</dt>
            <dd>{points(wallet().balance)}</dd>
          </div>
          <div class='stat-band-item'>
            <dt>Riding</dt>
            <dd>{points(riding(wallet()))}</dd>
          </div>
          <div class='stat-band-item'>
            <dt>Settled</dt>
            <dd>{signed(settledNet(wallet()))}</dd>
          </div>
        </dl>
        <Show
          when={rows().open.length > 0 || rows().settled.length > 0}
          fallback={<p class='dr-empty'>No picks yet.</p>}
        >
          <Show when={rows().open.length > 0}>
            <h3 class='dr-h3'>Open</h3>
            <RowsTable rows={rows().open} settled={false} />
          </Show>
          <Show when={rows().settled.length > 0}>
            <h3 class='dr-h3'>Settled</h3>
            <RowsTable rows={rows().settled} settled />
          </Show>
        </Show>
      </Show>
      <AccountLine store={props.store} onSignIn={props.onSignIn} />
    </section>
  );
}
