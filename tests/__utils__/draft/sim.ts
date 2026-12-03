/**
 * A made-up regional for testing Draft's pricing: 512 Masters with invented
 * names, on São Paulo's card book's deck shares, paired Swiss by points. Day 1
 * is eight rounds, day 2 is five more for players on 16 points or better, then
 * a top 8. Everything is seeded, so the same seed replays the same event. It
 * was the prototype's event engine; production plays real events.
 */

import { cardList, reach } from '../../../shared/draft/cards';
import { SKILL_SPREAD, TIE_RATE } from '../../../shared/draft/chances';
import { structureFor } from '../../../shared/draft/event';
import { createRng } from '../../../src/lib/cardWall/scene';
import data from '../../fixtures/draft/sao-paulo-cards.json';

export interface Deck {
  name: string;
  icons: string[];
}

export const DECKS: Deck[] = [
  { name: 'Dragapult', icons: ['dragapult'] },
  { name: "N's Zoroark", icons: ['zoroark'] },
  { name: 'Basic Box', icons: ['ogerpon-wellspring', 'chien-pao'] },
  { name: 'Slowking', icons: ['slowking'] },
  { name: 'Alakazam Dudunsparce', icons: ['alakazam', 'dudunsparce'] },
  { name: 'Dragapult Dudunsparce', icons: ['dragapult', 'dudunsparce'] },
  { name: 'Ogerpon Meganium Hydrapple', icons: ['meganium', 'hydrapple'] },
  { name: 'Mega Rayquaza', icons: ['rayquaza-mega'] },
  { name: 'Dhelmise', icons: ['dhelmise'] },
  { name: 'Crustle', icons: ['crustle'] },
  { name: 'Mega Excadrill', icons: ['excadrill-mega'] }
];

/**
 * Each deck's share of the field, in DECKS order; the rest is other decks.
 * The one deck mix behind the card odds, the deck market's openers and the
 * replay's deal.
 */
export const DECK_SHARES: readonly number[] = data.shares;

/** Every deck outside the list above, as one outcome. */
export const OTHER_DECK = DECKS.length;
export const FIELD_SIZE = 512;
export const DAY1_ROUNDS = 8;
export const SWISS_ROUNDS = 13;
export const DAY2_POINTS = 16;
export const CUT_SIZE = 8;
/** The replay's shape, as the house models a 512-player event. */
export const STRUCTURE = structureFor(FIELD_SIZE);
/** São Paulo's card book, which the replay deals lists from. */
export const BOOK = data;
export const CARD_LIST = cardList(data);

export interface Player {
  id: number;
  name: string;
  /** Index into DECKS, or OTHER_DECK. */
  deck: number;
  /** Hidden skill, around 1: against a player of strength b, a player of strength a wins a / (a + b) of decided games. */
  strength: number;
}

/** A table: two players, or one with a bye. `winner` is a player id, or null for a tie. */
export interface Match {
  table: number;
  a: number;
  b: number | null;
  winner?: number | null;
}

export interface Tally {
  wins: number;
  losses: number;
  ties: number;
}

const FIRST = [
  'Ines',
  'Tobias',
  'Mara',
  'Leo',
  'Sun-hee',
  'Daniel',
  'Hana',
  'Owen',
  'Priya',
  'Felix',
  'Ruth',
  'Oskar',
  'Amara',
  'Jonas',
  'Lucia',
  'Kenji',
  'Nadia',
  'Theo',
  'Zara',
  'Mateo',
  'Elif',
  'Rowan',
  'Yuki',
  'Caleb',
  'Anouk',
  'Bruno',
  'Ivy',
  'Dmitri',
  'Leah',
  'Samir',
  'Greta',
  'Hugo'
];
const LAST = [
  'Varga',
  'Wren',
  'Okafor',
  'Brandt',
  'Park',
  'Ruiz',
  'Mori',
  'Castillo',
  'Natarajan',
  'Amato',
  'Achebe',
  'Lind',
  'Moreau',
  'Halvorsen',
  'Quinn',
  'Tanaka'
];

function pickDeck(roll: number): number {
  let edge = 0;
  for (const [index, share] of DECK_SHARES.entries()) {
    edge += share;
    if (roll < edge) {
      return index;
    }
  }
  return OTHER_DECK;
}

export function makePlayers(seed: number): Player[] {
  const rng = createRng(seed);
  return Array.from({ length: FIELD_SIZE }, (_, id) => ({
    id,
    name: `${FIRST[id % FIRST.length]} ${LAST[Math.floor(id / FIRST.length) % LAST.length]}`,
    deck: pickDeck(rng()),
    strength: Math.exp(SKILL_SPREAD * Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(2 * Math.PI * rng()))
  }));
}

export function points(record: Tally): number {
  return record.wins * 3 + record.ties;
}

/** Every player's record after the given rounds. */
export function records(players: readonly Player[], rounds: readonly Match[][]): Tally[] {
  const out = players.map(() => ({ wins: 0, losses: 0, ties: 0 }));
  for (const match of rounds.flat()) {
    if (match.winner === undefined) {
      continue;
    }
    for (const id of match.b === null ? [match.a] : [match.a, match.b]) {
      const r = out[id];
      if (match.winner === null) {
        r.ties += 1;
      } else if (match.winner === id) {
        r.wins += 1;
      } else {
        r.losses += 1;
      }
    }
  }
  return out;
}

/** Player ids, best first: points, then strength of record order is left to seat order, as RK9 does. */
export function standings(ids: readonly number[], recs: readonly Tally[]): number[] {
  return [...ids].sort((x, y) => points(recs[y]) - points(recs[x]) || x - y);
}

/** Who plays day 2: 16 points or better after day 1. */
export function day2Field(players: readonly Player[], rounds: readonly Match[][]): number[] {
  const recs = records(players, rounds.slice(0, DAY1_ROUNDS));
  return players.filter(p => points(recs[p.id]) >= DAY2_POINTS).map(p => p.id);
}

/** Pairs the given players top-down by standing, shuffling within each points group. */
export function pair(ids: readonly number[], recs: readonly Tally[], rng: () => number): Match[] {
  // A random key per player, drawn once, keeps the comparator consistent while shuffling each points group.
  const key = new Map(ids.map(id => [id, rng()]));
  const order = [...ids].sort((x, y) => points(recs[y]) - points(recs[x]) || (key.get(x) ?? 0) - (key.get(y) ?? 0));
  const matches: Match[] = [];
  for (let i = 0; i < order.length; i += 2) {
    matches.push({ table: matches.length + 1, a: order[i], b: order[i + 1] ?? null });
  }
  return matches;
}

function decide(match: Match, players: readonly Player[], rng: () => number): Match {
  if (match.b === null) {
    return { ...match, winner: match.a };
  }
  const roll = rng();
  if (roll < TIE_RATE) {
    return { ...match, winner: null };
  }
  const a = players[match.a].strength;
  const chanceA = a / (a + players[match.b].strength);
  return { ...match, winner: (roll - TIE_RATE) / (1 - TIE_RATE) < chanceA ? match.a : match.b };
}

/** Plays out every table of a paired round. */
export function play(matches: readonly Match[], players: readonly Player[], rng: () => number): Match[] {
  return matches.map(match => decide(match, players, rng));
}

/** A single-elimination round: no ties, the higher seed is `a`. */
export function playCut(matches: readonly Match[], players: readonly Player[], rng: () => number): Match[] {
  return matches.map(match => {
    const decided = decide(match, players, rng);
    return decided.winner === null ? { ...decided, winner: match.a } : decided;
  });
}

/** Seeds 1–8 meet 8–1, then winners meet in bracket order. */
export function cutPairings(seeded: readonly number[]): Match[] {
  const half = seeded.length / 2;
  return Array.from({ length: half }, (_, i) => ({ table: i + 1, a: seeded[i], b: seeded[seeded.length - 1 - i] }));
}

export function nextCutPairings(previous: readonly Match[]): Match[] {
  const winners = previous.map(match => match.winner ?? match.a);
  const bracket = winners.length === 4 ? [winners[0], winners[3], winners[1], winners[2]] : winners;
  return Array.from({ length: bracket.length / 2 }, (_, i) => ({
    table: i + 1,
    a: bracket[i * 2],
    b: bracket[i * 2 + 1]
  }));
}

/** A seeded roll for anything else the event decides, kept apart from pairings. */
export function eventRng(seed: number, salt: number): () => number {
  return createRng(seed * 7919 + salt);
}

/** A seeded 0–1 roll for one player and one card, so a list is the same every time it's asked for. */
function roll(seed: number, player: number, card: number, salt: number): number {
  let h = (seed * 73856093) ^ (player * 19349663) ^ (card * 83492791) ^ (salt * 2654435761);
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * Copies of a card in a made-up player's list (0 if they don't run it). The
 * replay's players have no real lists, so each card is dealt from its rate in
 * the player's deck (its other-deck rate for "other" decks), at the share of
 * it that reaches the cut or day 2, as real majors show.
 */
export function copiesIn(seed: number, player: { id: number; deck: number }, cardIndex: number): number {
  const card = CARD_LIST[cardIndex];
  const rate = ((card.decks[player.deck] ?? card.other) * reach(card.rate)) / card.rate;
  if (roll(seed, player.id, cardIndex, 1) >= rate) {
    return 0;
  }
  let edge = 0;
  const r = roll(seed, player.id, cardIndex, 2);
  for (const [i, share] of card.copies.entries()) {
    edge += share;
    if (r < edge) {
      return i + 1;
    }
  }
  return card.copies.length;
}
