/**
 * The prototype's stand-in crowd: when results post, made-up players pick the
 * decks the standings favour, so the deck market moves the way a live crowd
 * would move it. Their points don't come from anyone's wallet. Featured
 * players are the house's to price (see ./chances).
 * @module src/pages/draft/crowd
 */

import { fill, prices, quote } from '../../../shared/draft/lmsr';
import { type EventState, resultsIn } from './event';
import { eventRng, OTHER_DECK, type Player, records, standings } from './sim';

/** What the crowd needs of a market. */
interface Tradable {
  kind: string;
  subject: number;
  b: number;
  q: number[];
  version: number;
}

const DECK_PICKS = 10;
const TOP_SEATS = 64;

function trade<M extends Tradable>(market: M, outcome: number, stake: number): M {
  const filled = quote(market.q, market.b, outcome, stake);
  return filled ? { ...market, q: fill(market.q, filled), version: market.version + 1 } : market;
}

/** Each deck's share of the top seats, smoothed toward its share of the field. */
function deckSignal(players: readonly Player[], order: readonly number[]): number[] {
  const counts = Array.from({ length: OTHER_DECK + 1 }, () => 1);
  for (const id of order.slice(0, TOP_SEATS)) {
    counts[players[id].deck] += 1;
  }
  const total = counts.reduce((a, b) => a + b, 0);
  return counts.map(c => c / total);
}

function crowdDeck<M extends Tradable>(market: M, signal: readonly number[], rng: () => number): M {
  let next = market;
  for (let i = 0; i < DECK_PICKS; i += 1) {
    const now = prices(next.q, next.b);
    const edge = signal.map((s, k) => Math.max(0, s - now[k]));
    const total = edge.reduce((a, b) => a + b, 0);
    if (total === 0) {
      break;
    }
    let roll = rng() * total;
    const outcome = edge.findIndex(e => (roll -= e) <= 0);
    next = trade(next, Math.max(0, outcome), 20 + Math.round(rng() * 60));
  }
  return next;
}

/** The crowd's picks for this step on the deck market, while it takes picks. */
export function crowdTrades<M extends Tradable>(
  event: EventState,
  players: readonly Player[],
  markets: readonly M[],
  isOpen: (market: M) => boolean
): M[] {
  if (resultsIn(event) === 0) {
    return [...markets];
  }
  const rng = eventRng(event.seed, 400 + event.swiss.length * 3 + event.cut.length);
  const order = standings(
    players.map(p => p.id),
    records(players, event.swiss)
  );
  const signal = deckSignal(players, order);
  return markets.map(market => (market.kind === 'deck' && isOpen(market) ? crowdDeck(market, signal, rng) : market));
}
