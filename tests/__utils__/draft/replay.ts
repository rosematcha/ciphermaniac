/**
 * A whole made-up event played out, and what each card did in it, the way the
 * lists would show it: for the pricing tests' many-event checks.
 */

import { type CardOutcome, type CardTier, type Placement, tierOf } from '../../../shared/draft/cards';
import { champion, type EventState, newEvent, step } from './event';
import { CARD_LIST, copiesIn, day2Field, makePlayers, type Player, records, standings } from './sim';

export interface Played {
  event: EventState;
  players: Player[];
}

export function playOut(seed: number): Played {
  const players = makePlayers(seed);
  let event = newEvent(seed);
  while (event.phase !== 'done') {
    event = step(event, players);
  }
  return { event, players };
}

/** How far each top cut player went: the champion won, the other finalist made the final, and so on. */
function cutPlacements(event: EventState): Map<number, Placement> {
  const places = new Map<number, Placement>();
  const steps: Placement[] = ['cut', 'top4', 'finals'];
  event.cut.forEach((round, i) => {
    for (const m of round) {
      const loser = m.winner === m.a ? m.b : m.a;
      if (loser !== null && loser !== undefined) {
        places.set(loser, steps[i] ?? 'cut');
      }
    }
  });
  const champ = champion(event);
  if (champ !== null) {
    places.set(champ, 'win');
  }
  return places;
}

function day2Placement(rank: number, inCut: boolean): Placement {
  if (inCut) {
    return 'topcut';
  }
  return rank < 16 ? 'top16' : rank < 32 ? 'top32' : 'day2';
}

const ORDER: Placement[] = ['win', 'finals', 'top4', 'cut', 'topcut', 'top16', 'top32', 'day2'];

/** Who card picks count over at a played event, by tier; worked out once an event, since every card asks. */
const known = new WeakMap<Played, Record<CardTier, { id: number; place: Placement }[]>>();
function countedIn(played: Played) {
  const held = known.get(played);
  if (held) {
    return held;
  }
  const { event, players } = played;
  const cutPlace = cutPlacements(event);
  const counted = {
    cut: [...cutPlace.entries()].map(([id, place]) => ({ id, place })),
    day2: standings(day2Field(players, event.swiss), records(players, event.swiss)).map((id, rank) => ({
      id,
      place: day2Placement(rank, cutPlace.has(id))
    }))
  };
  known.set(played, counted);
  return counted;
}

/** Which decks in the card's counted set run it, and how far the best of them went. */
export function cardOutcome(played: Played, cardIndex: number): CardOutcome {
  const { event, players } = played;
  const counted = countedIn(played)[tierOf(CARD_LIST[cardIndex])];
  const running = counted
    .map(c => ({ ...c, copies: copiesIn(event.seed, players[c.id], cardIndex) }))
    .filter(c => c.copies > 0)
    .sort((x, y) => ORDER.indexOf(x.place) - ORDER.indexOf(y.place));
  const best = running[0];
  return { decks: running.length, placement: best?.place ?? 'day2', copies: best?.copies ?? 0 };
}
