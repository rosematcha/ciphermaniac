import { createSignal, For, Show, untrack } from 'solid-js';
import { CardImage } from '../../components/CardImage';
import { cardLeast, cardMost, type CardPick, cardRoom, cardSizes, CLOSED } from '../../../shared/draft/book';
import {
  type CardInfo,
  cardOdds,
  type CardOutcome,
  type CardTier,
  exactMultiplier,
  isSafe,
  maxMultiplier,
  MULTIPLIER_CAP,
  type Placement,
  SAFE_STAKE,
  tierOf
} from '../../../shared/draft/cards';
import { returnFocus, Sheet } from './Sheet';
import { OneEvent, SlipDone, StakeField } from './Slip';
import type { EventStore } from './store';
import { boardEvents, cardGateOf, cardOpeningStake, gains, leastGaining, points, unsavedText } from './view';

/** A multiplier as the slip shows it: two decimals under 2, one under 10, whole above. */
export function times(x: number): string {
  if (x >= 10) {
    return `×${Math.round(x)}`;
  }
  return `×${x.toFixed(x < 2 ? 2 : 1)}`;
}

/** What a card pick asks of its card: its tier, and the exact count if one was picked. */
export function cardAsk(tier: CardTier, exact?: number): string {
  const ask = tier === 'cut' ? 'makes the top cut' : 'makes day 2';
  return exact === undefined ? ask : `${ask} with exactly ${exact} ${exact === 1 ? 'copy' : 'copies'}`;
}

/** The card pick's ask, as a sentence: the card's name, set and number, and its tier. */
export function cardLabel(card: { name: string; uid: string; tier: CardTier }, exact?: number): string {
  return `${card.name} (${card.uid}) ${cardAsk(card.tier, exact)}`;
}

/** A card pick's ask, from what the pick kept. */
const pickedCard = (pick: CardPick) =>
  cardLabel({ name: pick.name, uid: pick.card, tier: pick.tier }, pick.exact?.copies);

const REACHED: Record<Placement, string> = {
  win: 'one won',
  finals: 'best made the final',
  top4: 'best made top 4',
  cut: 'best made top 8',
  topcut: 'best made the top cut',
  top16: 'best made top 16',
  top32: 'best made top 32',
  day2: 'none past day 2'
};

/** What a settled card pick found: how many decks ran it, how far the best went, its copies if a count was picked. */
export function outcomeText(outcome: CardOutcome, exact?: number): string {
  if (outcome.decks === 0) {
    return 'no deck ran it';
  }
  const found = `${outcome.decks} ${outcome.decks === 1 ? 'deck' : 'decks'}, ${REACHED[outcome.placement]}`;
  return exact === undefined ? found : `${found}, ${outcome.copies} ${outcome.copies === 1 ? 'copy' : 'copies'}`;
}

/**
 * The card pick, in a dialog beside the card's art: the stake, what it pays at
 * the least and the most, and for a top cut pick the optional exact-count
 * parlay. The bonuses for more decks and a better finish pay at settlement.
 */
export function CardSlip(props: { store: EventStore; card: CardInfo; onClose: () => void }) {
  // From the book, so a book read again after a refused pick shows its terms here.
  const card = () => props.store.book().cards.find(c => c.uid === props.card.uid) ?? props.card;
  const wallet = () => props.store.book().wallet;
  const event = () => props.store.book().event;
  const sizes = () => {
    const e = event();
    return e ? cardSizes(e) : { cut: 16, day2: 450 };
  };
  const [exact, setExact] = createSignal<number | undefined>(undefined);
  // A wrong count loses a parlay, so it's never safe.
  const safe = () => exact() === undefined && isSafe(card(), sizes());
  const room = () => cardRoom(wallet(), event()?.slug ?? '', safe());
  const events = () => boardEvents(event());
  // On a weekend board the full figures need a hit at both events.
  const both = () => (events() > 1 ? ' at both events' : '');
  const [problem, setProblem] = createSignal('');
  const [placing, setPlacing] = createSignal(false);
  const [placed, setPlaced] = createSignal<{ label: string; payout: number; most: number } | null>(null);
  let input: HTMLInputElement | undefined;

  const tier = () => tierOf(card());
  const posted = () => cardOdds(card(), sizes());
  const least = () =>
    Math.min(MULTIPLIER_CAP, posted().hit * (exact() === undefined ? 1 : exactMultiplier(card(), exact() ?? 0)));
  const [stake, setStake] = createSignal(untrack(() => cardOpeningStake(wallet().balance, room(), least())));
  const open = () => cardGateOf(props.store);
  const most = () => maxMultiplier(card(), sizes(), exact());
  // What a hit pays at the least and the most, at every event on a board; null without a stake.
  const pays = () =>
    stake() > 0 ? { least: Math.floor(stake() * least()), most: Math.floor(stake() * most()) } : null;
  const figure = (n: number | undefined) => (n === undefined ? '–' : points(n));
  // A count that pays no more than the plain pick isn't worth offering as a parlay.
  const counts = () => [1, 2, 3, 4].filter(c => exactMultiplier(card(), c) > 1);
  const note = () => {
    if (!open().open) {
      return open().note;
    }
    if (wallet().balance === 0 || stake() > wallet().balance) {
      return `You have ${points(wallet().balance)} points.`;
    }
    if (room() === 0 || stake() > room()) {
      return `Safe picks take up to ${SAFE_STAKE} points an event. ${points(room())} left.`;
    }
    if (stake() === 0) {
      return 'Enter a stake.';
    }
    return gains(stake(), least())
      ? problem()
      : `Under ${points(leastGaining(least()))} points, a hit pays back only the stake.`;
  };
  const canPlace = () =>
    open().open && !placing() && gains(stake(), least()) && stake() <= Math.min(wallet().balance, room());

  const submit = async () => {
    // A double-click would otherwise queue a second pick behind the first and charge twice.
    if (placing()) {
      return;
    }
    setPlacing(true);
    const result = await props.store
      .placeCard({ card: card().uid, stake: stake(), exact: exact() })
      .finally(() => setPlacing(false));
    if (result.ok) {
      // From the saved pick, not the form, which can change while the save waits.
      setPlaced({ label: pickedCard(result.pick), payout: cardLeast(result.pick), most: cardMost(result.pick) });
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
      back={() => returnFocus(`card:${card().uid}:0`)}
      onClose={props.onClose}
      field={() => input}
    >
      <CardImage
        set={card().set}
        number={card().number}
        size='lg'
        sizes='(max-width: 640px) 64px, 230px'
        alt={card().name}
        class='dr-dialog-art'
        lazy={false}
      />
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
            <h2 class='dr-slip-head'>Your pick</h2>
            <p class='dr-slip-what'>{cardLabel({ ...card(), tier: tier() })}</p>
            <Show when={safe()}>
              <div class='dr-slip-row'>
                <span>Safe pick</span>
                <b>{points(room())} left</b>
              </div>
            </Show>
            <StakeField
              stake={stake()}
              balance={wallet().balance}
              cap={room()}
              setStake={n => {
                setStake(n);
                setProblem('');
              }}
              ref={el => (input = el)}
            />
            <Show when={tier() === 'cut' && counts().length > 0}>
              <div class='dr-slip-exact' role='group' aria-label='Exact copies in the best deck, as a parlay'>
                <span>Exact copies in the best deck</span>
                <div class='dr-slip-quick'>
                  <button
                    type='button'
                    class='chip'
                    aria-pressed={exact() === undefined}
                    onClick={() => setExact(undefined)}
                  >
                    Skip
                  </button>
                  <For each={counts()}>
                    {c => (
                      <button type='button' class='chip' aria-pressed={exact() === c} onClick={() => setExact(c)}>
                        {`${c} ${times(Math.min(MULTIPLIER_CAP, exactMultiplier(card(), c)))}`}
                      </button>
                    )}
                  </For>
                </div>
                <Show when={exact() !== undefined}>
                  <span>A wrong count loses the pick.</span>
                </Show>
              </div>
            </Show>
            <OneEvent events={events()} payout={pays()?.least ?? null} most={pays()?.most} />
            {/* A pick with no bonus to land, or one already at the cap, pays one figure, as a deck pick does. */}
            <Show
              when={most() > least()}
              fallback={
                <div class='dr-slip-row'>
                  <span>{events() > 1 ? 'If right at both events' : 'Pays if right'}</span>
                  <b>{figure(pays()?.least)}</b>
                </div>
              }
            >
              <div class='dr-slip-row'>
                <span>Pays at least{both()}</span>
                <b>{figure(pays()?.least)}</b>
              </div>
              <div class='dr-slip-row'>
                <span>Pays at most{both()}</span>
                <b>{figure(pays()?.most)}</b>
              </div>
            </Show>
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
            label={done().label}
            payout={done().payout}
            most={done().most}
            events={events()}
            onClose={props.onClose}
          />
        )}
      </Show>
    </Sheet>
  );
}
