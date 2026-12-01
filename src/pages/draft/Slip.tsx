import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, untrack } from 'solid-js';
import { type About, aboutOf, type Gate, type MarketKind } from '../../../shared/draft/book';
import { quote, type Quote } from '../../../shared/draft/lmsr';
import { PHONE_QUERY, returnFocus } from './Sheet';
import type { DraftStore } from './store';
import { gateOf, openingStake, points, quickStakes } from './view';

export interface Selection {
  market: string;
  outcome: number;
}

/** A match's round for its label: `round 9`, or a top cut round by name, `the top 8`. */
function roundLabel(about: About): string {
  return about.stage ? `the ${about.stage.toLowerCase()}` : `round ${about.round ?? ''}`;
}

const LABELS: Record<MarketKind, (about: About, outcome: number) => string> = {
  deck: (about, outcome) => `${about.names[outcome]} wins`,
  day2: (about, outcome) => `${about.names[0]} ${outcome === 0 ? 'makes' : 'misses'} day 2`,
  player: (about, outcome) => `${about.names[0]} ${outcome === 0 ? 'makes' : 'misses'} the top 8`,
  match: (about, outcome) => `${about.names[outcome]} wins table ${about.table ?? ''}, ${roundLabel(about)}`
};

/** What a pick is on, as a sentence. */
export function aboutLabel(about: About, outcome: number): string {
  return LABELS[about.kind](about, outcome);
}

/** What a selected pick is on, from its market on the board. */
export function pickLabel(store: DraftStore, sel: Selection): string {
  const market = store.book().markets.find(m => m.id === sel.market);
  return market ? aboutLabel(aboutOf(market), sel.outcome) : '';
}

interface FormProps {
  label: string;
  stake: number;
  balance: number;
  quoted: Quote | null;
  gate: Gate;
  moved: boolean;
  problem: string;
  setStake: (n: number) => void;
  onAccept: () => void;
  onSubmit: () => void;
  onCancel: () => void;
  ref: (el: HTMLInputElement) => void;
}

function SlipForm(props: FormProps) {
  const affordable = () => Boolean(props.quoted) && (props.quoted?.charge ?? 0) <= props.balance;
  const canPlace = () => props.gate.open && affordable();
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
    if (props.stake === 0) {
      return 'Enter a stake.';
    }
    return props.stake > 0 && !props.quoted ? 'That stake is too large to price.' : props.problem;
  };
  return (
    <form
      class='dr-slip-form dr-strip-form'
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
      <div class='dr-strip-stake'>
        <StakeField stake={props.stake} balance={props.balance} setStake={props.setStake} ref={props.ref} />
      </div>
      <div class='dr-strip-figs'>
        <div class='dr-slip-row'>
          <span>Average price</span>
          <b>{props.quoted ? props.quoted.average.toFixed(1) : '–'}</b>
        </div>
        <div class='dr-slip-row'>
          <span>Pays if right</span>
          <b>{props.quoted ? points(props.quoted.payout) : '–'}</b>
        </div>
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

export function SlipDone(props: { label: string; payout: number; atLeast?: boolean; onClose: () => void }) {
  let done: HTMLButtonElement | undefined;
  onMount(() => queueMicrotask(() => done?.focus()));
  return (
    <div class='dr-slip-done' role='status'>
      <h2 class='dr-slip-head'>Picked</h2>
      <p class='dr-slip-what'>{props.label}</p>
      <p class='dr-slip-note'>
        Pays {props.atLeast ? 'at least ' : ''}
        {points(props.payout)} if it happens.
      </p>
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
 * The pick slip, a strip under the row it picks from. It quotes the whole
 * pick against the market version it opened on; if someone else picks first,
 * it shows the new quote and asks again rather than filling at a price the
 * player didn't see. Closing it hands focus back to the pick button.
 */
export function Slip(props: { store: DraftStore; selection: Selection; onClose: () => void }) {
  const [stake, setStake] = createSignal(untrack(() => openingStake(props.store.book().wallet.balance)));
  const market = () => props.store.book().markets.find(m => m.id === props.selection.market);
  const [seenVersion, setSeenVersion] = createSignal(untrack(() => market()?.version ?? 0));
  const [problem, setProblem] = createSignal('');
  const [placed, setPlaced] = createSignal<{ label: string; payout: number } | null>(null);
  let input: HTMLInputElement | undefined;
  let root: HTMLDivElement | undefined;
  const pickKey = untrack(() => `${props.selection.market}:${props.selection.outcome}`);

  const currentGate = (): Gate => gateOf(props.store, market());
  const quoted = createMemo(() => {
    const m = market();
    return m && stake() > 0 ? quote(m.q, m.b, props.selection.outcome, stake()) : null;
  });
  const moved = () => (market()?.version ?? 0) !== seenVersion();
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
    const onRow = active instanceof HTMLElement && active.dataset.pick?.startsWith(`${props.selection.market}:`);
    if (e.key === 'Escape' && (onRow || root?.contains(active))) {
      props.onClose();
    }
  };
  onMount(() => {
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
    if (active === document.body || root?.contains(active)) {
      returnFocus(pickKey);
    }
  });

  const submit = async () => {
    const result = await props.store.place({ ...props.selection, stake: stake(), version: seenVersion() });
    if (result.ok) {
      setPlaced({ label: pickLabel(props.store, props.selection), payout: result.pick.payout });
      return;
    }
    const problems: Partial<Record<typeof result.reason, string>> = {
      funds: `You have ${points(props.store.book().wallet.balance)} points.`,
      unsaved: "This browser couldn't save the pick, so nothing was charged. Try again."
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
            stake={stake()}
            balance={props.store.book().wallet.balance}
            quoted={quoted()}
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
            ref={el => (input = el)}
          />
        }
      >
        {done => <SlipDone label={done().label} payout={done().payout} onClose={props.onClose} />}
      </Show>
    </div>
  );
}
