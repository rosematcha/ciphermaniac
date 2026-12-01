/**
 * Made-up season records for the replay's field, in the shape of the players
 * index: events played, match wins and losses, day 2s and top cuts. Each record
 * comes from past events played by the same players under the replay's own
 * rules, so it says as much about a made-up player as a real record says about
 * a real one. Most players have two or three events; a few have a dozen.
 */

import type { Season as Known } from '../../../shared/draft/chances';

/** The index's fields for a made-up player: the house reads events, day 2s and top cuts. */
export interface Season extends Known {
  wins: number;
  losses: number;
}
import { cutPlayers, inCut, newEvent, step } from './event';
import { DAY1_ROUNDS, day2Field, eventRng, type Player, records } from './sim';

const PAST_EVENTS = 15;
/** Events played fall off like the players index: about 40% have two, 4% have fifteen. */
const EVENTS_TAIL = 1.5;

/** One past event on the same field: each player's wins, losses, day 2 and top cut. */
function pastEvent(seed: number, players: readonly Player[]): Season[] {
  let event = newEvent(seed);
  while (!inCut(event)) {
    event = step(event, players);
  }
  const recs = records(players, event.swiss);
  const day2 = new Set(day2Field(players, event.swiss.slice(0, DAY1_ROUNDS)));
  const cut = new Set(cutPlayers(event));
  return players.map(p => ({
    events: 1,
    wins: recs[p.id].wins,
    losses: recs[p.id].losses,
    day2s: day2.has(p.id) ? 1 : 0,
    topCuts: cut.has(p.id) ? 1 : 0
  }));
}

function add(a: Season, b: Season): Season {
  return {
    events: a.events + b.events,
    wins: a.wins + b.wins,
    losses: a.losses + b.losses,
    day2s: a.day2s + b.day2s,
    topCuts: a.topCuts + b.topCuts
  };
}

/** Every player's season before the replayed event. */
export function makeSeasons(seed: number, players: readonly Player[]): Season[] {
  const rng = eventRng(seed, 900);
  const played = players.map(() => Math.min(PAST_EVENTS, Math.floor(2 / (1 - rng()) ** (1 / EVENTS_TAIL))));
  let seasons: Season[] = players.map(() => ({ events: 0, wins: 0, losses: 0, day2s: 0, topCuts: 0 }));
  for (let k = 0; k < Math.max(...played); k += 1) {
    const past = pastEvent(seed * PAST_EVENTS + k + 1_000_003, players);
    seasons = seasons.map((season, id) => (k < played[id] ? add(season, past[id]) : season));
  }
  return seasons;
}
