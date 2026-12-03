import { createSignal, For, type JSX, Show, untrack } from 'solid-js';
import { Segmented } from '@ciphermaniac/design/components/Segmented';
import { ArchetypeIcons } from '../../components/ArchetypeIcon';
import {
  CLOSED,
  type DeckInfo,
  type DeckPick,
  perCopy,
  predictedCopies,
  tierOffered
} from '../../../shared/draft/book';
import { LIST_TIERS, type ListTier } from '../../../shared/draft/event';
import { PickArt } from './PickArt';
import { openFinishes } from './PlayersBoard';
import { returnFocus, Sheet } from './Sheet';
import { FINISHES, Row, type Selection, Slip, SlipDone, StakeField } from './Slip';
import type { EventStore } from './store';
import { shortName } from '../../../shared/live/eventName';
import { deckGateOf, openingStake, perCopyText, pickKey, points, tenths, unsavedText } from './view';

/** Each finish's name on the dialog's switch. */
const TIER_LABELS: Record<ListTier, string> = { day2: 'Day 2', t128: 'Top 128', cut: 'Top cut' };

/** The switch between the finishes a pick can be on, inside its dialog. */
function Finishes(props: { tiers: ListTier[]; selected: ListTier; onSelect: (tier: ListTier) => void }) {
  return (
    <Segmented
      class='dr-pick-tiers'
      options={props.tiers.map(value => ({ value, label: TIER_LABELS[value] }))}
      selected={props.selected}
      onSelect={props.onSelect}
      ariaLabel='Which pick'
    />
  );
}

/** The dialog's heading and what the pick is on. */
function Heading(props: { children: JSX.Element }) {
  return (
    <>
      <h2 class='dr-slip-head'>Your pick</h2>
      <p class='dr-slip-what dr-pick-what'>{props.children}</p>
    </>
  );
}

/** A deck pick's ask, as a sentence. */
export const deckLabel = (pick: Pick<DeckPick, 'deck' | 'tier'>): string => `${pick.deck} makes ${FINISHES[pick.tier]}`;

/**
 * A deck pick, in the card dialog: which finish, the stake, the copies the
 * book expects there and what each one pays. It pays the stake times the
 * copies that make it over those expected, so it has no fixed payout.
 */
export function DeckSheet(props: { store: EventStore; deck: DeckInfo; onClose: () => void }) {
  const deck = () => props.store.book().decks.find(d => d.label === props.deck.label) ?? props.deck;
  const events = () => props.store.book().events;
  const wallet = () => props.store.book().wallet;
  const tiers = () => LIST_TIERS.filter(tier => tierOffered(events(), tier));
  const [tier, setTier] = createSignal<ListTier>('day2');
  const [stake, setStake] = createSignal(untrack(() => openingStake(wallet().balance)));
  const [problem, setProblem] = createSignal('');
  const [placing, setPlacing] = createSignal(false);
  const [placed, setPlaced] = createSignal<DeckPick | null>(null);
  let input: HTMLInputElement | undefined;
  const gate = () => deckGateOf(props.store);
  const copies = () => predictedCopies(events(), tier(), deck().tiers[tier()]);
  const rates = () => perCopy({ stake: stake(), copies: copies() });
  // On a board, each event's figures by name: a copy is worth more at the smaller event.
  const at = (i: number) => (events().length > 1 ? ` at ${shortName(events()[i]?.name ?? '')}` : '');
  const note = () => {
    if (!gate().open) {
      return gate().note;
    }
    if (wallet().balance === 0 || stake() > wallet().balance) {
      return `You have ${points(wallet().balance)} points.`;
    }
    return stake() === 0 ? 'Enter a stake.' : problem();
  };
  const canPlace = () => gate().open && !placing() && stake() > 0 && stake() <= wallet().balance;

  const submit = async () => {
    // A double-click would otherwise queue a second pick behind the first and charge twice.
    if (placing()) {
      return;
    }
    setPlacing(true);
    const order = { deck: deck().label, tier: tier(), stake: stake() };
    const result = await props.store.placeDeck(order).finally(() => setPlacing(false));
    if (result.ok) {
      setPlaced(result.pick);
      return;
    }
    const problems: Partial<Record<typeof result.reason, string>> = {
      closed: CLOSED.note,
      moved: 'The price moved. Check the new numbers.',
      unsaved: unsavedText(props.store.signedIn())
    };
    setProblem(problems[result.reason] ?? '');
  };

  return (
    <Sheet
      label='Your pick'
      class='dr-signin dr-pick-sheet'
      back={() => returnFocus(pickKey(props.store.book().event, `deck:${props.deck.label}`, 0))}
      onClose={props.onClose}
      field={() => input}
    >
      <Show
        when={placed()}
        fallback={
          <form
            class='dr-slip-form'
            onSubmit={e => {
              e.preventDefault();
              void submit();
            }}
          >
            <Heading>
              <ArchetypeIcons slugs={deck().icons} />
              <span>{deckLabel({ deck: deck().label, tier: tier() })}</span>
            </Heading>
            <Finishes tiers={tiers()} selected={tier()} onSelect={setTier} />
            <StakeField
              stake={stake()}
              balance={wallet().balance}
              setStake={n => {
                setStake(n);
                setProblem('');
              }}
              ref={el => (input = el)}
            />
            <For each={copies()}>
              {(n, i) => (
                <>
                  <Row label={`Expected copies${at(i())}`} value={tenths(n)} />
                  <Row
                    label={`Pays per copy${at(i())}, estimated`}
                    value={stake() > 0 && n > 0 ? tenths(rates()[i()]) : '–'}
                  />
                </>
              )}
            </For>
            <p class='dr-slip-note' role='status'>
              {note()}
            </p>
            <div class='dr-slip-actions'>
              <button type='button' class='btn btn-ghost' onClick={() => props.onClose()}>
                Cancel
              </button>
              <button type='submit' class='btn btn-primary dr-slip-place' disabled={!canPlace()}>
                Place pick
              </button>
            </div>
          </form>
        }
      >
        {done => (
          <SlipDone
            label={deckLabel(done())}
            art={<PickArt art={{ icons: deck().icons }} />}
            payout={done().stake}
            events={1}
            pays={`Pays ${perCopyText(perCopy(done()), done().board ?? [])}.`}
            onClose={props.onClose}
          />
        )}
      </Show>
    </Sheet>
  );
}

/**
 * A featured player's pick, in the card dialog: which finish they make, then
 * the market slip's stake and quote, which pays more the higher they finish.
 * It opens on the first finish still taking picks.
 */
export function PlayerSheet(props: { store: EventStore; selection: Selection; onClose: () => void }) {
  // Keyed on its selection (DraftPage), so the player never changes under it.
  const key = untrack(() => props.selection.market.slice('player:'.length));
  const tiers = () => openFinishes(props.store, key);
  const [tier, setTier] = createSignal<ListTier>(untrack(() => tiers()[0] ?? 'day2'));
  const market = () => props.store.book().markets.find(m => m.id === `${tier()}:${key}`);
  let input: HTMLInputElement | undefined;
  return (
    <Sheet
      label='Your pick'
      class='dr-signin dr-pick-sheet'
      back={() => returnFocus(pickKey(props.store.book().event, props.selection.market, 0))}
      onClose={props.onClose}
      field={() => input}
    >
      <Slip
        store={props.store}
        selection={{ market: `${tier()}:${key}`, outcome: 0, slug: props.selection.slug }}
        onClose={props.onClose}
        field={el => (input = el)}
        choose={
          <>
            <Heading>
              <span>
                {market()?.names[0]} makes {FINISHES[tier()]}
              </span>
            </Heading>
            <Show when={tiers().length > 0}>
              <Finishes tiers={tiers()} selected={tier()} onSelect={setTier} />
            </Show>
          </>
        }
      />
    </Sheet>
  );
}
