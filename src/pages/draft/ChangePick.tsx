import { createEffect, createMemo, createSignal, on, onCleanup, Show, untrack } from 'solid-js';
import { Icon } from '@ciphermaniac/design/components/Icon';
import {
  cardLeast,
  cardMost,
  type CardPick,
  changeCardPick,
  changeDeckPick,
  changeMarketPick,
  CLOSED,
  type DeckPick,
  type Gate,
  type Pick as MarketPick,
  MOVE_CAP,
  openCardPick,
  openDeckPick,
  openMarketPick,
  perCopy,
  type PickRefusal,
  withFills
} from '../../../shared/draft/book';
import { CardImage } from '../../components/CardImage';
import { dismissOn, Sheet } from './Sheet';
import { paysText, Row, StakeField } from './Slip';
import type { DraftStore, EventStore } from './store';
import { cardGateOf, deckGateOf, gateOf, perCopyText, points, unsavedText } from './view';

/** An open pick of the account's, by kind, for changing or cancelling it. */
export type Held =
  { kind: 'market'; pick: MarketPick } | { kind: 'deck'; pick: DeckPick } | { kind: 'card'; pick: CardPick };

/** The store a held pick changes on: a market pick's own event's, on a weekend board; the board's first event's for the rest. */
export const storeFor = (store: DraftStore, held: Held): EventStore =>
  held.kind === 'market' ? store.scope(held.pick.slug) : store;

const marketOf = (store: EventStore, pick: MarketPick) => store.book().markets.find(m => m.id === pick.market);

/** The open pick on a held pick's outcome, which a change there goes to. */
function openFor(store: EventStore, held: Held) {
  const { wallet } = store.book();
  if (held.kind === 'market') {
    const market = marketOf(store, held.pick);
    return market && openMarketPick(wallet, held.pick.slug, market, held.pick.outcome);
  }
  const { pick } = held;
  return held.kind === 'deck'
    ? openDeckPick(wallet, pick.slug, held.pick.deck, held.pick.tier)
    : openCardPick(wallet, pick.slug, held.pick.card, held.pick.exact?.copies);
}

/**
 * Whether a held pick can change now: while its kind still takes picks, on the
 * event it was placed on, and while it's the pick a change on its outcome goes
 * to (`openMarketPick`), which a market pick from before the house last priced
 * its market, or any match pick, never is.
 */
export function changeGate(store: EventStore, held: Held): Gate {
  if (openFor(store, held)?.id !== held.pick.id) {
    return CLOSED;
  }
  if (held.kind === 'market') {
    return gateOf(store, marketOf(store, held.pick));
  }
  if (held.pick.slug !== store.book().event?.slug) {
    return CLOSED;
  }
  return held.kind === 'deck' ? deckGateOf(store) : cardGateOf(store);
}

/** The pick's stake as the table shows it. */
const stakeOf = (held: Held): number => (held.kind === 'market' ? held.pick.charge : held.pick.stake);

/** Changes a held pick to a new total stake; 0 cancels it. */
export function changeHeld(store: EventStore, held: Held, stake: number) {
  const order = { stake, total: true };
  if (held.kind === 'market') {
    const { market, outcome } = held.pick;
    return store.place({ market, outcome, version: marketOf(store, held.pick)?.version ?? -1, ...order });
  }
  if (held.kind === 'deck') {
    return store.placeDeck({ deck: held.pick.deck, tier: held.pick.tier, ...order });
  }
  return store.placeCard({ card: held.pick.card, exact: held.pick.exact?.copies, ...order });
}

/** Cancels a held pick; a market pick whose price moved meanwhile goes again, since a cancel sells back at the price as it stands. */
export async function cancelHeld(store: EventStore, held: Held) {
  const first = await changeHeld(store, held, 0);
  return !first.ok && first.reason === 'moved' && held.kind === 'market' ? changeHeld(store, held, 0) : first;
}

const CLOSED_QUOTE = { ok: false, reason: 'closed' } as const;

/** What a change to `stake` would pay, by the rules the server prices it on, and why it can't be placed if it can't. */
interface Quoted {
  label: string;
  pays: string | null;
  refusal: PickRefusal | null;
}

function quoteMarket(store: EventStore, pick: MarketPick, stake: number): Quoted {
  const { wallet, event } = store.book();
  const market = marketOf(store, pick);
  const signedIn = store.signedIn();
  // A local season prices after its own picks, as it places them (local `localPick`).
  const priced = market && !signedIn ? withFills(market, wallet.picks, pick.slug) : market;
  const order = { outcome: pick.outcome, version: market?.version ?? -1, stake, total: true };
  const holding = { balance: wallet.balance, picks: signedIn ? wallet.picks : null, open: pick };
  const changed = event ? changeMarketPick({ event, now: store.now() }, priced, order, holding) : CLOSED_QUOTE;
  const filled = changed.ok ? changed.filled : null;
  return {
    label: 'Pays if right',
    pays: filled ? paysText(filled.payout, filled.par) : null,
    refusal: changed.ok ? null : changed.reason
  };
}

function quoteDeck(store: EventStore, pick: DeckPick, stake: number): Quoted {
  const { wallet, event, events, decks } = store.book();
  const deck = decks.find(d => d.label === pick.deck);
  const order = { tier: pick.tier, stake, total: true };
  const holding = { balance: wallet.balance, open: pick };
  const changed = event
    ? changeDeckPick({ event, now: store.now(), board: events }, deck, order, holding)
    : CLOSED_QUOTE;
  const next = changed.ok ? changed.pick : null;
  return {
    label: 'Pays',
    pays: next ? perCopyText(perCopy(next), next.board ?? []) : null,
    refusal: changed.ok ? null : changed.reason
  };
}

function quoteCard(store: EventStore, pick: CardPick, stake: number): Quoted {
  const { wallet, event, events, cards } = store.book();
  const card = cards.find(c => c.uid === pick.card);
  const order = { exact: pick.exact?.copies, stake, total: true };
  const holding = { balance: wallet.balance, open: pick };
  const changed = event
    ? changeCardPick({ event, now: store.now(), board: events }, card, order, holding)
    : CLOSED_QUOTE;
  const next = changed.ok && changed.pick ? { ...changed.pick, id: pick.id } : null;
  return {
    label: events.length > 1 ? 'If right at both events' : 'Pays if right',
    pays: next ? rangeText(cardLeast(next), cardMost(next)) : null,
    refusal: changed.ok ? null : changed.reason
  };
}

const rangeText = (least: number, most: number) => (most > least ? `${points(least)}–${points(most)}` : points(least));

/** A held pick quoted at a new total. */
function quoteHeld(store: EventStore, held: Held, stake: number): Quoted {
  if (held.kind === 'market') {
    return quoteMarket(store, held.pick, stake);
  }
  return held.kind === 'deck' ? quoteDeck(store, held.pick, stake) : quoteCard(store, held.pick, stake);
}

const REFUSED: Partial<Record<PickRefusal, string>> = {
  closed: CLOSED.note,
  moved: 'The price moved. Check the new numbers.'
};

/** Why a change didn't land, when it's no fault of the stake. */
export const failedText = (store: EventStore, reason: PickRefusal | 'unsaved'): string =>
  reason === 'unsaved' ? unsavedText(store.signedIn()) : (REFUSED[reason] ?? '');

/** Why a stake can't be placed: a card pick that can't gain, a market pick past the account's room. */
function refusalText(held: Held, refusal: PickRefusal, balance: number): string {
  if (refusal === 'funds') {
    return `You have ${points(balance + stakeOf(held))} points.`;
  }
  if (refusal === 'stake') {
    return held.kind === 'market'
      ? `Your picks can move a price up to ${MOVE_CAP * 100} points.`
      : 'A hit on that stake pays back only the stake.';
  }
  return REFUSED[refusal] ?? '';
}

/**
 * Changing an open pick's stake, from My picks: the stake at its total, what
 * the whole pick pays at that stake as it's priced now, Close and Save.
 */
export function ChangeSheet(props: {
  store: EventStore;
  held: Held;
  label: string;
  back: () => void;
  onClose: () => void;
}) {
  const [stake, setStake] = createSignal(untrack(() => stakeOf(props.held)));
  const [problem, setProblem] = createSignal('');
  const [saving, setSaving] = createSignal(false);
  let input: HTMLInputElement | undefined;
  const gate = () => changeGate(props.store, props.held);
  const quoted = () => (stake() > 0 ? quoteHeld(props.store, props.held, stake()) : null);
  const note = () => {
    const refusal = quoted()?.refusal;
    if (!gate().open) {
      return gate().note;
    }
    if (stake() === 0) {
      return 'Enter a stake.';
    }
    return refusal ? refusalText(props.held, refusal, props.store.book().wallet.balance) : problem();
  };
  const canSave = () => gate().open && !saving() && Boolean(quoted()?.pays) && stake() !== stakeOf(props.held);
  const submit = async () => {
    if (!canSave()) {
      return;
    }
    setSaving(true);
    const result = await changeHeld(props.store, props.held, stake()).finally(() => setSaving(false));
    if (result.ok) {
      props.onClose();
      return;
    }
    setProblem(failedText(props.store, result.reason));
  };
  const card = () => (props.held.kind === 'card' ? props.held.pick : null);
  return (
    <Sheet
      label='Your pick'
      class={card() ? '' : 'dr-signin dr-pick-sheet'}
      back={props.back}
      onClose={props.onClose}
      field={() => input}
    >
      <Show when={card()}>
        {c => {
          const [set = '', number = ''] = c().card.split(' ');
          return <CardImage set={set} number={number} size='lg' alt={c().name} class='dr-dialog-art' lazy={false} />;
        }}
      </Show>
      <form
        class='dr-slip-form'
        onSubmit={e => {
          e.preventDefault();
          void submit();
        }}
      >
        <h2 class='dr-slip-head'>Your pick</h2>
        <p class='dr-slip-what'>{props.label}</p>
        <StakeField
          stake={stake()}
          setStake={n => {
            setStake(n);
            setProblem('');
          }}
          ref={el => (input = el)}
        />
        <Row label={quoted()?.label ?? 'Pays if right'} value={quoted()?.pays ?? '–'} />
        <p class='dr-slip-note' role='status'>
          {note()}
        </p>
        <div class='dr-slip-actions'>
          <button type='button' class='btn btn-ghost' onClick={() => props.onClose()}>
            Close
          </button>
          <button type='submit' class='btn btn-primary dr-slip-place' disabled={!canSave()}>
            Save
          </button>
        </div>
      </form>
    </Sheet>
  );
}

type Placed = { top?: string; bottom?: string; right: string };

/** Where the menu floats: under its button, flush with its right edge, or over it in the screen's lower half. */
function placeBy(toggle: HTMLElement | undefined): Placed | null {
  const rect = toggle?.getBoundingClientRect();
  if (!rect) {
    return null;
  }
  const right = `${window.innerWidth - rect.right}px`;
  return rect.bottom > window.innerHeight / 2
    ? { bottom: `${window.innerHeight - rect.top + 4}px`, right }
    : { top: `${rect.bottom + 4}px`, right };
}

/**
 * A row's more menu in My picks: Change stake and Cancel pick. It floats over
 * the page from its button, so the table's scroll box can't clip it, and
 * closes on Escape or a press outside.
 */
export function PickMenu(props: { label: string; focusKey: string; onChange: () => void; onCancel: () => void }) {
  const [at, setAt] = createSignal<Placed | null>(null);
  const shown = createMemo(() => at() !== null);
  let root: HTMLSpanElement | undefined;
  let toggle: HTMLButtonElement | undefined;
  const close = () => {
    const inside = root?.contains(document.activeElement);
    setAt(null);
    if (inside) {
      toggle?.focus();
    }
  };
  const items = () => [...(root?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
  createEffect(
    on(shown, open => {
      if (!open) {
        return;
      }
      dismissOn(() => root, close);
      // Fixed to the page, it follows its button as anything under it scrolls.
      const follow = () => setAt(placeBy(toggle));
      window.addEventListener('scroll', follow, { capture: true, passive: true });
      onCleanup(() => window.removeEventListener('scroll', follow, { capture: true }));
      queueMicrotask(() => items()[0]?.focus({ preventScroll: true }));
    })
  );
  const onKey = (e: KeyboardEvent) => {
    const list = items();
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (step !== 0) {
      e.preventDefault();
      const i = list.indexOf(document.activeElement as HTMLElement);
      list[(i + step + list.length) % list.length]?.focus();
    }
  };
  const openMenu = () => setAt(at() ? null : placeBy(toggle));
  const choose = (then: () => void) => () => {
    setAt(null);
    then();
  };
  return (
    <span ref={root} class='dr-more'>
      <button
        ref={toggle}
        type='button'
        class='btn btn-ghost dr-more-btn'
        aria-haspopup='menu'
        aria-expanded={shown()}
        aria-label={`Change or cancel: ${props.label}`}
        data-pick={props.focusKey}
        onClick={openMenu}
      >
        <Icon name='more' />
      </button>
      <Show when={at()}>
        {pos => (
          <span class='menu dr-menu' role='menu' style={pos()} onKeyDown={onKey}>
            <button type='button' role='menuitem' class='menu-item' onClick={choose(props.onChange)}>
              Change stake
            </button>
            <button type='button' role='menuitem' class='menu-item dr-menu-cancel' onClick={choose(props.onCancel)}>
              Cancel pick
            </button>
          </span>
        )}
      </Show>
    </span>
  );
}
