/**
 * How the house prices a featured player: their chance of day 2 and of the
 * top 8, from their season record before the event and from their points once
 * it starts. Their skill is unknown, so the house weighs a spread of guesses
 * (the field's spread of skill; a real event would fit it from the players
 * index) by how well each explains the record. A short record barely moves the
 * guess off the field, so a player with two events is priced much like anyone.
 * A player's hidden strength is never read.
 *
 * Swiss pairs players on the same points, so a strong player's later rounds
 * are against strong players. The house models the field round by round: for
 * each guess, how its players spread over points, and so who sits on each
 * points total and what a game against them is worth.
 * @module src/pages/draft/chances
 */

import type { Season } from './season';
import { CUT_SIZE, DAY1_ROUNDS, DAY2_POINTS, FIELD_SIZE, SKILL_SPREAD, SWISS_ROUNDS, TIE_RATE } from './sim';

/** Where a player stands in the event: points, and Swiss rounds with results in. */
export interface Standing {
  points: number;
  played: number;
}

export interface Chances {
  day2: number;
  top8: number;
}

const START: Standing = { points: 0, played: 0 };

/** Guesses at a player's skill on the field's normal spread, and how common each is. */
const GUESSES = Array.from({ length: 17 }, (_, i) => (i - 8) * 0.375).map(z => ({ z, weight: Math.exp((-z * z) / 2) }));

/** The chance a player of skill `z` wins a decided game against one of skill `zo`. */
const beats = (z: number, zo: number) => 1 / (1 + Math.exp(-SKILL_SPREAD * (z - zo)));

/** One round on: a points distribution, at each points total's chance of winning a decided game. */
function playRound(dist: readonly number[], winAt: readonly number[]): number[] {
  const next = Array<number>(dist.length + 3).fill(0);
  dist.forEach((p, pts) => {
    const win = winAt[pts] ?? 0.5;
    next[pts] += p * (1 - TIE_RATE) * (1 - win);
    next[pts + 1] += p * TIE_RATE;
    next[pts + 3] += p * (1 - TIE_RATE) * win;
  });
  return next;
}

/** Day 1 over: only players on the day 2 line play on. */
const cutAtDay2 = (dist: readonly number[]) => dist.map((p, pts) => (pts >= DAY2_POINTS ? p : 0));

/** Each guess's chance of winning at every points total, against the field's players on that total. */
function winsAgainst(field: readonly number[][]): number[][] {
  const longest = Math.max(...field.map(d => d.length));
  return GUESSES.map(g =>
    Array.from({ length: longest }, (_, pts) => {
      const on = GUESSES.map((o, j) => o.weight * (field[j][pts] ?? 0));
      const total = on.reduce((sum, n) => sum + n, 0);
      return total > 0 ? GUESSES.reduce((sum, o, j) => sum + on[j] * beats(g.z, o.z), 0) / total : beats(g.z, 0);
    })
  );
}

/**
 * The field round by round: `spread[r][g]` is how guess g's players spread
 * over points after r rounds, `wins[r][g]` their chance at each total in round
 * r + 1.
 */
const FIELD = (() => {
  const spread: number[][][] = [GUESSES.map(() => [1])];
  const wins: number[][][] = [];
  for (let r = 0; r < SWISS_ROUNDS; r += 1) {
    const now = r === DAY1_ROUNDS ? spread[r].map(cutAtDay2) : spread[r];
    wins.push(winsAgainst(now));
    spread.push(now.map((d, g) => playRound(d, wins[r][g])));
  }
  return { spread, wins };
})();

/** The chance a final points total makes the top 8: the seats left after everyone the field puts above it. */
const CUT_CHANCE: number[] = (() => {
  const total = GUESSES.reduce((sum, g) => sum + g.weight, 0);
  const finals = FIELD.spread[SWISS_ROUNDS];
  const field = finals[0].map((_, pts) =>
    GUESSES.reduce((sum, g, j) => sum + (g.weight * FIELD_SIZE * (finals[j][pts] ?? 0)) / total, 0)
  );
  return field.map((at, pts) => {
    const above = field.slice(pts + 1).reduce((sum, n) => sum + n, 0);
    return at > 0 ? Math.min(1, Math.max(0, (CUT_SIZE - above) / at)) : 0;
  });
})();

/** A guess's chances of day 2 and the top 8 from where a player stands. */
function workOut(g: number, now: Standing): Chances {
  let dist: number[] = Array.from({ length: now.points + 1 }, (_, i) => (i === now.points ? 1 : 0));
  let day2 = now.played >= DAY1_ROUNDS ? Number(now.points >= DAY2_POINTS) : 0;
  for (let r = now.played; r < SWISS_ROUNDS; r += 1) {
    if (r === DAY1_ROUNDS) {
      dist = cutAtDay2(dist);
      day2 = dist.reduce((sum, p) => sum + p, 0);
    }
    dist = playRound(dist, FIELD.wins[r][g]);
  }
  return { day2, top8: dist.reduce((sum, p, pts) => sum + p * (CUT_CHANCE[pts] ?? 0), 0) };
}

const worked = new Map<string, Chances>();

/** The same, kept: every player shares the few hundred places a guess can stand. */
function chancesAt(g: number, now: Standing): Chances {
  const key = `${g}:${now.played}:${now.points}`;
  const known = worked.get(key);
  if (known) {
    return known;
  }
  const made = workOut(g, now);
  worked.set(key, made);
  return made;
}

/** Each guess's chance, before the event, of day 2 and of the top 8 once in day 2. */
const OPENING = GUESSES.map((_, g) => {
  const open = chancesAt(g, START);
  return { day2: open.day2, convert: open.top8 / open.day2 };
});

/** A binomial record's log likelihood, without the constant. */
const fit = (chance: number, hits: number, misses: number) => hits * Math.log(chance) + misses * Math.log(1 - chance);

/** How much each guess is worth, given the season and where the player stands now. */
export function weigh(season: Season, now: Standing): number[] {
  const logs = GUESSES.map(
    (g, i) =>
      Math.log(g.weight * (FIELD.spread[now.played][i][now.points] ?? 0)) +
      fit(OPENING[i].day2, season.day2s, season.events - season.day2s) +
      fit(OPENING[i].convert, season.topCuts, season.day2s - season.topCuts)
  );
  const top = Math.max(...logs);
  const raw = logs.map(l => Math.exp(l - top));
  const total = raw.reduce((sum, w) => sum + w, 0);
  return raw.map(w => w / total);
}

/** A player's chances of day 2 and of the top 8, from their season and where they stand now. */
export function chancesOf(season: Season, now: Standing = START): Chances {
  const weights = weigh(season, now);
  return GUESSES.reduce(
    (sum, _, g) => {
      const at = chancesAt(g, now);
      return { day2: sum.day2 + weights[g] * at.day2, top8: sum.top8 + weights[g] * at.top8 };
    },
    { day2: 0, top8: 0 }
  );
}

/** The chance one player wins a decided game against another, from how much each one's guesses are worth. */
export function winChance(a: readonly number[], b: readonly number[]): number {
  return GUESSES.reduce((sum, g, i) => sum + a[i] * GUESSES.reduce((at, o, j) => at + b[j] * beats(g.z, o.z), 0), 0);
}
