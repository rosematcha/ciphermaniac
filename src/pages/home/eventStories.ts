/**
 * The three numbers the home page tells about one event: the deck that made
 * Day 2 most often for its size, the one that made it least often (or, when
 * no deck clearly did badly, the best win rate), and the card whose lists made
 * Day 2 most often.
 *
 * Each pick is the largest z-score against the field's Day 2 rate, so a small
 * deck needs a bigger gap than a popular one to be named.
 * @module src/pages/home/eventStories
 */

import { parseCardUid } from '../../../shared/data/cardIdentity';
import type { TournamentParticipant } from '../../types';

export type StoryKind = 'best' | 'worst' | 'winRate' | 'tech';

export interface EventStory {
  kind: StoryKind;
  /** Deck name, or the card's name for a tech story. */
  subject: string;
  made: number;
  of: number;
  /** made / of, as a percent. */
  value: number;
  /** The field's rate on the same measure, as a percent. */
  field: number;
  /** The card a tech story is about. */
  card?: { set: string; number: string };
}

/** Per-card Day 1 and Day 2 list counts (`conversion.json`). */
export interface ConversionCounts {
  day1Total: number;
  day2Total: number;
  cards: Record<string, { day1: number; day2: number }>;
}

/** Pilots a deck needs before it can be the best Day 2 rate or best win rate. */
export const MIN_BEST_PILOTS = 30;
/** Pilots a deck needs before it can be the worst Day 2 rate. */
export const MIN_WORST_PILOTS = 100;
/** The worst Day 2 rate is named only at or below this z-score. */
export const WORST_Z = -1.5;
/** Lists a card needs before it can be the tech that converted. */
export const MIN_TECH_LISTS = 50;

interface DeckTally {
  deck: string;
  pilots: number;
  day2: number;
  wins: number;
  games: number;
}

function zScore(made: number, of: number, rate: number): number {
  const sd = Math.sqrt(of * rate * (1 - rate));
  return sd > 0 ? (made - of * rate) / sd : 0;
}

const percent = (made: number, of: number) => (of > 0 ? (made / of) * 100 : 0);

function isOther(deck: string): boolean {
  return deck.trim().toLowerCase() === 'other';
}

function tallyDecks(players: readonly TournamentParticipant[], exclude: string | null): DeckTally[] {
  const byDeck = new Map<string, DeckTally>();
  for (const p of players) {
    const deck = p.deckName;
    if (!deck || isOther(deck) || deck === exclude) {
      continue;
    }
    const t = byDeck.get(deck) ?? { deck, pilots: 0, day2: 0, wins: 0, games: 0 };
    t.pilots++;
    t.day2 += p.madePhase2 ? 1 : 0;
    t.wins += p.wins ?? 0;
    t.games += (p.wins ?? 0) + (p.losses ?? 0) + (p.ties ?? 0);
    byDeck.set(deck, t);
  }
  return [...byDeck.values()];
}

function maxBy<T>(items: readonly T[], score: (item: T) => number): T | undefined {
  let best: T | undefined;
  let bestScore = -Infinity;
  for (const item of items) {
    const s = score(item);
    if (s > bestScore) {
      best = item;
      bestScore = s;
    }
  }
  return best;
}

function day2Story(kind: 'best' | 'worst', t: DeckTally, field: number): EventStory {
  return { kind, subject: t.deck, made: t.day2, of: t.pilots, value: percent(t.day2, t.pilots), field };
}

function bestDay2(decks: DeckTally[], rate: number): EventStory | null {
  const pool = decks.filter(t => t.pilots >= MIN_BEST_PILOTS);
  const best = maxBy(pool, t => zScore(t.day2, t.pilots, rate));
  return best && zScore(best.day2, best.pilots, rate) > 0 ? day2Story('best', best, rate * 100) : null;
}

function worstDay2(decks: DeckTally[], rate: number): EventStory | null {
  const pool = decks.filter(t => t.pilots >= MIN_WORST_PILOTS);
  const worst = maxBy(pool, t => -zScore(t.day2, t.pilots, rate));
  return worst && zScore(worst.day2, worst.pilots, rate) <= WORST_Z ? day2Story('worst', worst, rate * 100) : null;
}

/** Wins over games across every player, the field's win rate. */
function fieldWinRate(players: readonly TournamentParticipant[]): number {
  let wins = 0;
  let games = 0;
  for (const p of players) {
    wins += p.wins ?? 0;
    games += (p.wins ?? 0) + (p.losses ?? 0) + (p.ties ?? 0);
  }
  return percent(wins, games);
}

function bestWinRate(decks: DeckTally[], skip: string | undefined, field: number): EventStory | null {
  const pool = decks.filter(t => t.pilots >= MIN_BEST_PILOTS && t.games > 0 && t.deck !== skip);
  const best = maxBy(pool, t => t.wins / t.games);
  if (!best) {
    return null;
  }
  return {
    kind: 'winRate',
    subject: best.deck,
    made: best.wins,
    of: best.games,
    value: percent(best.wins, best.games),
    field
  };
}

function techStory(conversion: ConversionCounts | null): EventStory | null {
  if (!conversion || conversion.day1Total === 0 || conversion.day2Total === 0) {
    return null;
  }
  const rate = conversion.day2Total / conversion.day1Total;
  const pool = Object.entries(conversion.cards).filter(([, c]) => c.day1 >= MIN_TECH_LISTS);
  const top = maxBy(pool, ([, c]) => zScore(c.day2, c.day1, rate));
  const card = top ? parseCardUid(top[0]) : null;
  if (!top || !card || zScore(top[1].day2, top[1].day1, rate) <= 0) {
    return null;
  }
  return {
    kind: 'tech',
    subject: card.name,
    made: top[1].day2,
    of: top[1].day1,
    value: percent(top[1].day2, top[1].day1),
    field: rate * 100,
    card: { set: card.set, number: card.number }
  };
}

/**
 * Up to three stories for an event. The winner's deck is left out of the deck
 * stories, since the champion already stands for it.
 */
export function buildEventStories(
  players: readonly TournamentParticipant[],
  conversion: ConversionCounts | null,
  winnerDeck: string | null
): EventStory[] {
  const day2 = players.filter(p => p.madePhase2).length;
  const decks = tallyDecks(players, winnerDeck);
  const stories: Array<EventStory | null> = [];
  if (day2 > 0) {
    const rate = day2 / players.length;
    const best = bestDay2(decks, rate);
    stories.push(
      best,
      worstDay2(decks, rate) ?? bestWinRate(decks, best?.subject, fieldWinRate(players)),
      techStory(conversion)
    );
  } else {
    stories.push(bestWinRate(decks, undefined, fieldWinRate(players)));
  }
  return stories.filter(s => s !== null);
}
