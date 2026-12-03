import { createEffect, createMemo, createSignal, For, type JSX, on, onCleanup, onMount, Show, untrack } from 'solid-js';
import {
  type About,
  aboutOf,
  CLOSED,
  type Gate,
  type MarketKind,
  MOVE_CAP,
  moveRoom,
  paysAt,
  withFills
} from '../../../shared/draft/book';
import { quote, type Quote } from '../../../shared/draft/lmsr';
import { PHONE_QUERY, returnFocus } from './Sheet';
import type { EventStore } from './store';
import { gateOf, openingStake, pickKey, points, quickStakes, unsavedText } from './view';

export interface Selection {
  market: string;
  outcome: number;
  /** On a weekend board, the event the pick is on, for the picks each event keeps for itself. */
  slug?: string;
}

/** A match's round for its label: `round 9`, or a top cut round by name, `the top 8`. */
function roundLabel(about: About): string {
  return about.stage ? `the ${about.stage.toLowerCase()}` : `round ${about.round ?? ''}`;
}

/** What each finish a player or deck can be picked for is called in a pick's sentence. */
export const FINISHES = { day2: 'day 2', t128: 'the top 128', cut: 'the top cut' } as const;

/** A pick's sentence in two parts: who or what it's on, and what it asks of them. */
interface PickName {
  name: string;
  ask: string;
}

const player =
  (finish: string) =>
  (about: About, outcome: number): PickName => ({
    name: about.names[0],
    ask: `${outcome === 0 ? 'makes' : 'misses'} ${finish}`
  });

const LABELS: Record<MarketKind, (about: About, outcome: number) => PickName> = {
  day2: player(FINISHES.day2),
  t128: player(FINISHES.t128),
  cut: player(FINISHES.cut),
  match: (about, outcome) => ({
    name: about.names[outcome],
    ask: `wins table ${about.table ?? ''}, ${roundLabel(about)}`
  })
};

/** Who or what a pick is on, and its ask. */
export const aboutName = (about: About, outcome: number): PickName => LABELS[about.kind](about, outcome);

/** What a pick is on, as a sentence. */
export function aboutLabel(about: About, outcome: number): string {
  const { name, ask } = aboutName(about, outcome);
  return `${name} ${ask}`;
}

/** What a selected pick is on, from its market on the board. */
export function pickLabel(store: EventStore, sel: Selection): string {
  const market = store.book().markets.find(m => m.id === sel.market);
  return market ? aboutLabel(aboutOf(market), sel.outcome) : '';
}

/** A figure in a pick's form or receipt. */
export function Row(props: { label: string; value: string }) {
  return (
    <div class='dr-slip-row'>
      <span>{props.label}</span>
      <b>{props.value}</b>
    </div>
  );
}

/**
 * On a weekend board, what a card pick pays when right at only one of its
 * events: its share of the full figure, from the least to the most it can pay.
 */
export function OneEvent(props: { events: number; payout: number | null; most?: number }) {
  const value = () => {
    if (props.payout === null) {
      return '–';
    }
    const [least, most] = [props.payout, props.most ?? props.payout].map(n => Math.floor(n / props.events));
    return most > least ? `${points(least)}–${points(most)}` : points(least);
  };
  return (
    <Show when={props.events > 1}>
      <Row label='If right at one event' value={value()} />
    </Show>
  );
}

interface FormProps {
  label: string;
  /** A strip under its row, laid out across; otherwise one column, in a dialog. */
  strip: boolean;
  /** What comes before the stake in a dialog: which finish, and which side. */
  children?: JSX.Element;
  stake: number;
  balance: number;
  /** The most this account can stake on the outcome now (book `moveRoom`). */
  room: number;
  quoted: Quote | null;
  /** A player's finish: the bonus par the quote is paid over (book `paysAt`). */
  par?: number;
  gate: Gate;
  moved: boolean;
  problem: string;
  setStake: (n: number) => void;
  onAccept: () => void;
  onSubmit: () => void;
  onCancel: () => void;
  ref: (el: HTMLInputElement) => void;
}

/** What a quote pays if right: for a player's finish, from the last place inside it to 1st (book `paysAt`). */
function paysText(payout: number, par: number | undefined): string {
  return par ? `${points(paysAt({ payout, par }))}–${points(paysAt({ payout, par }, 2))}` : points(payout);
}

function SlipForm(props: FormProps) {
  const affordable = () => Boolean(props.quoted) && (props.quoted?.charge ?? 0) <= props.balance;
  const canPlace = () => props.gate.open && affordable() && props.stake <= props.room;
  const note = () => {
    if (!props.gate.open) {
      return props.gate.note;
    }
    if (props.balance === 0) {
      return 'You have 0 points.';
    }
    if (props.moved) {
      return 'The price moved. Check the new numbers.';
    }
    if (props.stake > props.balance && !affordable()) {
      return `You have ${points(props.balance)} points.`;
    }
    if (props.room === 0 || props.stake > props.room) {
      return `Your picks can move a price up to ${MOVE_CAP * 100} points. ${points(props.room)} left.`;
    }
    if (props.stake === 0) {
      return 'Enter a stake.';
    }
    return props.stake > 0 && !props.quoted ? 'That stake is too large to price.' : props.problem;
  };
  return (
    <form
      class='dr-slip-form'
      classList={{ 'dr-strip-form': props.strip }}
      aria-label={props.label}
      onSubmit={e => {
        e.preventDefault();
        if (props.gate.open && props.moved && props.balance > 0) {
          props.onAccept();
        } else {
          props.onSubmit();
        }
      }}
    >
      {props.children}
      <div class='dr-strip-stake'>
        <StakeField
          stake={props.stake}
          balance={props.balance}
          cap={props.room}
          setStake={props.setStake}
          ref={props.ref}
        />
      </div>
      <div class='dr-strip-figs'>
        <Row label='Average price' value={props.quoted ? props.quoted.average.toFixed(1) : '–'} />
        <Row label='Pays if right' value={props.quoted ? paysText(props.quoted.payout, props.par) : '–'} />
      </div>
      <p class='dr-slip-note' role='status'>
        {note()}
      </p>
      <div class='dr-slip-actions'>
        <button type='button' class='btn btn-ghost' onClick={() => props.onCancel()}>
          Cancel
        </button>
        <Show
          when={props.gate.open && props.moved && props.balance > 0}
          fallback={
            <button type='submit' class='btn btn-primary dr-slip-place' disabled={!canPlace()}>
              Place pick
            </button>
          }
        >
          <button type='button' class='btn btn-primary dr-slip-place' onClick={() => props.onAccept()}>
            Use the new price
          </button>
        </Show>
      </div>
    </form>
  );
}

/** A placed pick: what it's on and what it pays, in the form's own rows on a weekend board. */
export function SlipDone(props: {
  label: string;
  payout: number;
  /** A card pick's most, for its range at one event and its least's "at least". */
  most?: number;
  events: number;
  /** What it pays in words, for a pick paid other than all or nothing. */
  pays?: string;
  /** Art beside what it's on, for a pick whose dialog has none of its own. */
  art?: JSX.Element;
  onClose: () => void;
}) {
  let done: HTMLButtonElement | undefined;
  const atLeast = () => (props.most ?? props.payout) > props.payout;
  onMount(() => queueMicrotask(() => done?.focus()));
  return (
    <div class='dr-slip-done' role='status'>
      <h2 class='dr-slip-head'>Picked</h2>
      <p class='dr-slip-what' classList={{ 'dr-pick-line': Boolean(props.art) }}>
        {props.art}
        <span>{props.label}</span>
      </p>
      <Show
        when={props.events > 1 && !props.pays}
        fallback={
          <p class='dr-slip-note'>
            {props.pays ?? `Pays ${atLeast() ? 'at least ' : ''}${points(props.payout)} if it happens.`}
          </p>
        }
      >
        <OneEvent events={props.events} payout={props.payout} most={props.most} />
        <Row
          label={atLeast() ? 'Pays at least at both events' : 'If right at both events'}
          value={points(props.payout)}
        />
      </Show>
      <button ref={done} type='button' class='btn btn-secondary dr-slip-full' onClick={() => props.onClose()}>
        Done
      </button>
    </div>
  );
}

/** The stake field and its quick stakes, shared by every pick. */
export function StakeField(props: {
  stake: number;
  balance: number;
  /** The most a quick stake offers, where a limit is lower than the wallet. */
  cap?: number;
  setStake: (n: number) => void;
  ref: (el: HTMLInputElement) => void;
}) {
  return (
    <>
      <label class='dr-slip-stake'>
        <span>Stake</span>
        <input
          ref={props.ref}
          type='number'
          inputmode='numeric'
          min='1'
          step='1'
          value={props.stake || ''}
          onInput={e => props.setStake(Math.max(0, Math.floor(Number(e.currentTarget.value) || 0)))}
        />
      </label>
      <div class='dr-slip-quick' role='group' aria-label='Quick stakes'>
        <For each={quickStakes(props.balance, props.cap)}>
          {n => (
            <button type='button' class='chip' onClick={() => props.setStake(n)}>
              {points(n)}
            </button>
          )}
        </For>
      </div>
    </>
  );
}

/**
 * The pick slip, a strip under the row it picks from, or with `choose` the
 * form in a pick dialog, which then keeps focus and Escape. It quotes the
 * whole pick against the market version it opened on; if someone else picks
 * first, it shows the new quote and asks again rather than filling at a price
 * the player didn't see. Closing a strip hands focus back to the pick button.
 */
export function Slip(props: {
  store: EventStore;
  selection: Selection;
  onClose: () => void;
  /** In a dialog: the controls above the stake, and the stake field for the dialog to focus. */
  choose?: JSX.Element;
  field?: (el: HTMLInputElement) => void;
}) {
  const market = () => props.store.book().markets.find(m => m.id === props.selection.market);
  const room = () => {
    const m = market();
    const { wallet, event } = props.store.book();
    // A local pick moves no price, so only a signed-in one has room to fit.
    const picks = props.store.signedIn() ? wallet.picks : null;
    return m ? moveRoom(m, props.selection.outcome, picks, event?.slug ?? '') : 0;
  };
  const [stake, setStake] = createSignal(untrack(() => openingStake(props.store.book().wallet.balance, room())));
  const [seenVersion, setSeenVersion] = createSignal(untrack(() => market()?.version ?? 0));
  const [problem, setProblem] = createSignal('');
  const [placed, setPlaced] = createSignal<{ label: string; payout: number; most: number } | null>(null);
  let input: HTMLInputElement | undefined;
  let root: HTMLDivElement | undefined;
  // By event too: two events on a board can have the same table.
  const key = untrack(() => pickKey(props.store.book().event, props.selection.market, props.selection.outcome));

  const currentGate = (): Gate => gateOf(props.store, market());
  // A local pick is quoted after the player's own earlier picks on the market, as it is placed (local `localPick`).
  const priced = () => {
    const m = market();
    const { wallet, event } = props.store.book();
    return m && !props.store.signedIn() ? withFills(m, wallet.picks, event?.slug ?? '') : m;
  };
  const quoted = createMemo(() => {
    const m = priced();
    return m && stake() > 0 ? quote(m.q, m.b, props.selection.outcome, stake()) : null;
  });
  const moved = () => (market()?.version ?? 0) !== seenVersion();
  // A dialog can switch the pick to another finish or side: it is quoted from that market as it stands.
  createEffect(
    on(
      () => `${props.selection.market}:${props.selection.outcome}`,
      () => {
        setSeenVersion(market()?.version ?? 0);
        setProblem('');
      },
      { defer: true }
    )
  );
  const action = createMemo(() => {
    if (!currentGate().open) {
      return 'closed';
    }
    return moved() && props.store.book().wallet.balance > 0 ? 'accept' : 'place';
  });
  // An update can close or reprice the pick under the player. If it takes the focused action away, hand
  // focus to the new price or to Cancel, so Escape and Tab still work; never pull it from somewhere else.
  createEffect(
    on(
      action,
      now => {
        const active = document.activeElement;
        const disabled = active instanceof HTMLButtonElement && active.disabled && root?.contains(active);
        if (now !== 'place' && (active === document.body || disabled)) {
          // Without preventScroll, a phone whose taps leave focus on the body would jump down to the strip.
          root
            ?.querySelector<HTMLElement>(now === 'accept' ? '.dr-slip-place' : '.btn-ghost')
            ?.focus({ preventScroll: true });
        }
      },
      { defer: true }
    )
  );

  // Escape closes it from inside the strip or from its row's pick buttons, where focus stays on a phone.
  const onKey = (e: KeyboardEvent) => {
    const active = document.activeElement;
    const row = pickKey(props.store.book().event, props.selection.market);
    const onRow = active instanceof HTMLElement && active.dataset.pick?.startsWith(row);
    if (e.key === 'Escape' && (onRow || root?.contains(active))) {
      props.onClose();
    }
  };
  const strip = () => props.choose === undefined;
  onMount(() => {
    if (!strip()) {
      return;
    }
    document.addEventListener('keydown', onKey);
    root?.scrollIntoView({ block: 'nearest' });
    // On a phone the field would raise the keyboard over the strip, so focus stays on the pick button.
    if (!window.matchMedia(PHONE_QUERY).matches) {
      input?.focus({ preventScroll: true });
    }
  });
  // Hand focus back only if it was in the strip or fell to the page; never pull it from something else.
  onCleanup(() => {
    document.removeEventListener('keydown', onKey);
    const active = document.activeElement;
    if (strip() && (active === document.body || root?.contains(active))) {
      returnFocus(key);
    }
  });

  const submit = async () => {
    const result = await props.store.place({ ...props.selection, stake: stake(), version: seenVersion() });
    if (result.ok) {
      const { pick } = result;
      setPlaced({
        label: pickLabel(props.store, props.selection),
        payout: paysAt(pick),
        most: paysAt(pick, pick.par ? 2 : 1)
      });
      return;
    }
    const problems: Partial<Record<typeof result.reason, string>> = {
      closed: CLOSED.note,
      funds: `You have ${points(props.store.book().wallet.balance)} points.`,
      unsaved: unsavedText(props.store.signedIn())
    };
    setProblem(problems[result.reason] ?? '');
  };

  return (
    <div ref={root}>
      <Show
        when={placed()}
        fallback={
          <SlipForm
            label={pickLabel(props.store, props.selection)}
            strip={strip()}
            stake={stake()}
            balance={props.store.book().wallet.balance}
            room={room()}
            quoted={quoted()}
            par={market()?.par}
            gate={currentGate()}
            moved={moved()}
            problem={problem()}
            setStake={n => {
              setStake(n);
              setProblem('');
            }}
            onAccept={() => {
              setSeenVersion(market()?.version ?? 0);
              // The accept button gives way to Place pick; keep the keyboard on it.
              queueMicrotask(() =>
                (root?.querySelector<HTMLElement>('.dr-slip-place:not([disabled])') ?? input ?? root)?.focus()
              );
            }}
            onSubmit={() => void submit()}
            onCancel={props.onClose}
            ref={el => {
              input = el;
              props.field?.(el);
            }}
          >
            {props.choose}
          </SlipForm>
        }
      >
        {done => (
          <SlipDone label={done().label} payout={done().payout} most={done().most} events={1} onClose={props.onClose} />
        )}
      </Show>
    </div>
  );
}
